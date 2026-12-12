import type { Request, Response } from 'express';
import type { AllSize, ThumbnailSize } from '@shared/thumbnailSize.js';
import { allSizes } from '@shared/thumbnailSize.js';
import { extname } from 'path';
import {
  fullPathFor,
  generateThumbnailVariant,
} from '../media/generateImageThumbnail.js';
import { existsSync } from 'node:fs';
import {
  generateVideoThumbnail,
  generateVideoThumbnailVariant,
} from '../media/generateVideoThumbnail.js';
import { db, type FileFields } from '../db/picrDb.js';
import { dbFile } from '../db/models/index.js';
import { and, eq } from 'drizzle-orm';
import { thumbnailPath, thumbnailVariantPath } from '../media/thumbnailPath.js';
import {
  videoPosterVariantPath,
  videoScrubPath,
} from '../media/videoThumbnailPaths.js';
import { log } from '../logger.js';
import {
  thumbnailVariantFormats,
  thumbnailVariantQualityForSettings,
  thumbnailVariantForToken,
  thumbnailVariantForWidth,
  type ThumbnailVariant,
  type ThumbnailVariantWidth,
} from '@shared/thumbnailVariants.js';
import { getServerMediaSettings } from '../media/serverMediaSettings.js';
import { setMediaSecurityHeaders } from './securityHeaders.js';

type ResolvedImageRouteSize =
  | { kind: 'raw'; size: 'raw' }
  | { kind: 'scrub'; size: 'scrub' }
  | { kind: 'legacy'; size: ThumbnailSize }
  | { kind: 'variant'; variant: ThumbnailVariant };

const warnedLegacyThumbnailSizes = new Set<ThumbnailSize>();

export const imageRequest = async (
  req: Request<{
    id: number;
    size: string;
    hash: string;
    filename: string;
  }>,
  res: Response,
) => {
  const { id, size, hash, filename } = req.params;
  const file = await db.query.dbFile.findFirst({
    where: and(
      eq(dbFile.id, id),
      eq(dbFile.fileHash, hash),
      eq(dbFile.exists, true),
    ),
  });
  if (!file) {
    res.sendStatus(404);
    return;
  }
  // A RAW without a usable preview still has an original to deliver.
  if (file.type === 'File' && size !== 'raw') {
    res.sendStatus(404);
    return;
  }
  const routeSize = resolveImageRouteSize(size);
  if (!routeSize) {
    res.sendStatus(400);
    return;
  }
  const extension = extname(filename).toLowerCase(); //extension ignored for original file, only used for thumbs
  if (routeSize.kind === 'legacy' && extension === '.avif') {
    res.sendStatus(404);
    return;
  }
  if (routeSize.kind === 'scrub') {
    if (file.type !== 'Video') {
      res.sendStatus(404);
      return;
    }
    const fp = videoScrubPath(file);
    const videoStatus = await ensureVideoArtifact(file, 'md', fp, 'scrub');
    if (respondToArtifactStatus(res, videoStatus, 404)) return;
    sendCachedFile(res, fp, routeSize.kind);
    return;
  }

  if (routeSize.kind === 'variant') {
    const fp =
      file.type === 'Video'
        ? videoPosterVariantPath(file, routeSize.variant)
        : thumbnailVariantPath(file, routeSize.variant);
    if (!existsSync(fp)) {
      const settings = await getServerMediaSettings();
      const currentQuality =
        thumbnailVariantQualityForSettings(
          thumbnailVariantFormats[routeSize.variant.format],
          settings,
        ) === routeSize.variant.quality;
      if (!currentQuality) {
        res.sendStatus(404);
        return;
      }

      if (file.type === 'Video') {
        const videoStatus = await ensureVideoVariantArtifact(
          file,
          routeSize.variant,
          fp,
        );
        if (respondToArtifactStatus(res, videoStatus, 404)) return;
      } else {
        const status = await ensureImageVariantArtifact(
          file,
          routeSize.variant,
          fp,
        );
        if (respondToArtifactStatus(res, status, 500)) return;
      }
    }

    sendCachedFile(res, fp, routeSize.kind);
    return;
  }

  if (routeSize.kind === 'legacy') {
    warnLegacyThumbnailRoute(routeSize.size);
    const legacyPath =
      file.type === 'Video'
        ? fullPathFor(file, routeSize.size)
        : thumbnailPath(file, routeSize.size);
    if (existsSync(legacyPath)) {
      sendCachedFile(res, legacyPath, routeSize.kind);
      return;
    }

    const variant = await currentVariantForLegacySize(routeSize.size);
    const variantPath =
      file.type === 'Video'
        ? videoPosterVariantPath(file, variant)
        : thumbnailVariantPath(file, variant);
    if (file.type === 'Video') {
      const videoStatus = await ensureVideoVariantArtifact(
        file,
        variant,
        variantPath,
      );
      if (respondToArtifactStatus(res, videoStatus, 404)) return;
    } else if (!existsSync(variantPath)) {
      const status = await ensureImageVariantArtifact(
        file,
        variant,
        variantPath,
      );
      if (respondToArtifactStatus(res, status, 500)) return;
    }
    sendCachedFile(res, variantPath, routeSize.kind);
    return;
  }

  // Generic files (documents, RAW without a preview, anything unrecognised) are
  // only ever downloaded by PICR's clients, so never let a browser render one
  // inline: an .html or .xhtml original would otherwise open as a page.
  sendCachedFile(res, fullPathFor(file, routeSize.size), 'raw', {
    downloadName: file.type === 'File' ? file.name : undefined,
  });
};

type ArtifactStatus = 'ok' | 'failed' | 'missing';

// Every generation branch routes its status through here so a new status can
// never be added to `ArtifactStatus` and silently fall through to
// `sendCachedFile` with a path that was never produced. Returns true when the
// request has been answered and the caller must stop.
//
// `missingStatus` differs by media type and is deliberately preserved: a video
// artifact that generation legitimately cannot produce is a 404, while a missing
// image thumbnail after a successful generate means something went wrong.
export const respondToArtifactStatus = (
  res: Response,
  status: ArtifactStatus,
  missingStatus: 404 | 500,
): boolean => {
  if (status === 'ok') return false;
  res.sendStatus(status === 'missing' ? missingStatus : 500);
  return true;
};

const ensureImageVariantArtifact = async (
  file: FileFields,
  variant: ThumbnailVariant,
  path: string,
): Promise<ArtifactStatus> => {
  try {
    await generateThumbnailVariant(file, variant, 'interactive');
  } catch (error) {
    log(
      'error',
      `Failed generating thumbnail variant ${variant.token} for ${file.name}: ${String(error)}`,
    );
    return 'failed';
  }

  return existsSync(path) ? 'ok' : 'missing';
};

export const ensureVideoArtifact = async (
  file: FileFields,
  size: ThumbnailSize,
  path: string,
  artifact: 'poster' | 'scrub',
): Promise<ArtifactStatus> => {
  // Video artifacts are written atomically, so a file that exists is complete.
  // Waiting on generation from here would block a warm cache hit behind an
  // unrelated background job for the same video, and fail the request outright
  // if that job errored - for a file that was ready the whole time.
  if (existsSync(path)) return 'ok';

  try {
    await generateVideoThumbnail(file, size, 'interactive');
  } catch (error) {
    log(
      'error',
      `Failed generating video ${artifact} for ${file.name}: ${String(error)}`,
    );
    return 'failed';
  }

  if (existsSync(path)) return 'ok';
  log(
    'error',
    `Video ${artifact} generation completed but cache file is missing for ${file.name}: ${path}`,
  );
  return 'missing';
};

const ensureVideoVariantArtifact = async (
  file: FileFields,
  variant: ThumbnailVariant,
  path: string,
): Promise<ArtifactStatus> => {
  try {
    if (!existsSync(path))
      await generateVideoThumbnailVariant(file, variant, 'interactive');
  } catch (error) {
    log(
      'error',
      `Failed generating video poster variant ${variant.token} for ${file.name}: ${String(error)}`,
    );
    return 'failed';
  }

  if (existsSync(path)) return 'ok';
  log(
    'error',
    `Video poster variant generation completed but cache file is missing for ${file.name}: ${path}`,
  );
  return 'missing';
};

const resolveImageRouteSize = (size: string): ResolvedImageRouteSize | null => {
  if (size === 'scrub') return { kind: 'scrub', size };
  if (allSizes.includes(size as AllSize)) {
    if (size === 'raw') return { kind: 'raw', size };
    return { kind: 'legacy', size: size as ThumbnailSize };
  }

  const variant = thumbnailVariantForToken(size);
  if (variant) return { kind: 'variant', variant };
  return null;
};

const legacyVariantWidths = {
  sm: 250,
  md: 500,
  lg: 2560,
} as const satisfies Record<ThumbnailSize, ThumbnailVariantWidth>;

const currentVariantForLegacySize = async (
  size: ThumbnailSize,
): Promise<ThumbnailVariant> => {
  const settings = await getServerMediaSettings();
  return thumbnailVariantForWidth(
    legacyVariantWidths[size],
    settings.thumbnailJpegQuality,
  );
};

const warnLegacyThumbnailRoute = (size: ThumbnailSize): void => {
  if (warnedLegacyThumbnailSizes.has(size)) return;
  warnedLegacyThumbnailSizes.add(size);
  log(
    'warn',
    `Legacy thumbnail route /image/:id/${size}/... was used. PICR 1.x serves it for compatibility, but clients should request thumbnail variant tokens before 2.0 removes legacy thumbnail routes.`,
  );
};

export const sendCachedFile = (
  res: Response,
  path: string,
  kind: ResolvedImageRouteSize['kind'],
  options: { downloadName?: string } = {},
): void => {
  setMediaSecurityHeaders(res);
  // Set cache headers only on successful file responses. Error branches must not
  // become sticky in browser/proxy caches, especially for token thumbnails where
  // the success path intentionally has a longer TTL.
  res.set('Cache-Control', cacheControlFor(kind));
  if (options.downloadName) res.attachment(options.downloadName);
  // Express types the callback as always receiving an Error, but it is invoked
  // with nothing on success, so the parameter is widened to match runtime.
  res.sendFile(path, (error?: Error) => {
    // Without a callback Express forwards the error to the default handler,
    // which answers 500 while the success Cache-Control header set above is
    // still attached — caching a failure for as long as a day.
    if (!error || res.headersSent) return;
    res.removeHeader('Cache-Control');
    // Otherwise the browser would save the 404 body under the file's name.
    res.removeHeader('Content-Disposition');
    res.sendStatus(404);
  });
};

const cacheControlFor = (kind: ResolvedImageRouteSize['kind']): string => {
  if (kind === 'raw') return 'public, max-age=31536000, immutable';
  if (kind === 'variant') return 'public, max-age=86400';
  return 'public, max-age=3600, must-revalidate';
};
