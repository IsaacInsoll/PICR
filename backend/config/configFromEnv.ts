import { configureMfaEncryption } from '../auth/mfaCrypto.js';
import { config } from 'dotenv';
import { existsSync, readFileSync } from 'node:fs';
import { addDevLogger, log } from '../logger.js';
import { picrConfig } from './picrConfig.js';
import type {
  FileWatcherMode,
  IPicrConfiguration,
} from './IPicrConfiguration.js';
import path from 'path';
import { envSchema } from './envSchema.js';
import { buildCanWriteWarning, probeWriteAccess } from './mediaWriteAccess.js';
import { availableCpuCount, availableMemoryBytes } from './containerLimits.js';

const thumbnailWorkerMemoryBudgetBytes = 512 * 1024 * 1024;
const maxDefaultThumbnailWorkers = 8;

export const configFromEnv = () => {
  config(); // read .ENV
  const env = envSchema.safeParse(process.env);
  if (!env.success) {
    process.stderr.write('\n⚠️ Environment (ENV) Misconfiguration\n\n');
    env.error.issues.forEach(({ message }) =>
      process.stderr.write(`\t${message}\n\n`),
    );
    process.stderr.write(
      'Update your environment configuration and try again 😐\n\n',
    );
    process.exit();
  }

  const mediaPath = path.join(process.cwd(), 'media');
  const cachePath = path.join(process.cwd(), 'cache');

  const d = env.data;
  const writeProbe = d.CAN_WRITE
    ? probeWriteAccess(mediaPath)
    : { canWrite: false };
  const baseUrl = new URL(d.BASE_URL);
  const baseUrlPathname =
    baseUrl.pathname === '/'
      ? '/'
      : baseUrl.pathname.endsWith('/')
        ? baseUrl.pathname
        : `${baseUrl.pathname}/`;
  const fileWatcherMode = resolveFileWatcherMode(d.FILE_WATCHER, d.USE_POLLING);
  const pollingSeconds = resolvePollingSeconds(
    d.POLLING_SECONDS,
    d.POLLING_INTERVAL,
  );
  const c: IPicrConfiguration = {
    updateMetadata: false, //re-read metadata, set by dbMigrate
    version: getVersion(),
    buildChannel: d.PICR_BUILD_CHANNEL,
    developmentBuildSha: d.PICR_DEVELOPMENT_BUILD_SHA,
    gitSha: d.PICR_GIT_SHA,

    databaseUrl: d.DATABASE_URL,
    port: d.PORT,
    baseUrl: d.BASE_URL,
    baseUrlOrigin: baseUrl.origin,
    baseUrlPathname,
    ffmpegPath: d.FFMPEG_PATH,
    ffprobePath: d.FFPROBE_PATH,
    exiftoolPath: d.EXIFTOOL_PATH,
    magickPath: d.MAGICK_PATH,
    mediaCaps: {
      raw: false,
      psd: false,
      psb: false,
      heic: false,
      jxl: false,
    },
    videoAcceleration: d.VIDEO_ACCELERATION,
    videoAccelerationDevice: d.VIDEO_ACCELERATION_DEVICE,
    // Resolved at boot by detectVideoAcceleration(); CPU until then.
    videoAccelerationMode: 'cpu',
    videoAccelerationReason: 'Video acceleration not yet detected',
    inodeSupport: 'unknown',
    inodeSupportReason: 'Inode support not yet detected',
    fileWatcherMode,
    onViewScanMode: d.ON_VIEW_SCAN ?? 'off',
    pollingSeconds,
    scheduledScanHours: d.SCHEDULED_SCAN_HOURS ?? 0,
    thumbnailWorkerCount: d.THUMBNAIL_WORKERS ?? defaultThumbnailWorkerCount(),
    tokenSecretEnv: d.TOKEN_SECRET,
    pingToken: d.PICR_PING_TOKEN,
    adminUsername: d.ADMIN_USERNAME,
    adminPassword: d.ADMIN_PASSWORD,
    loginRateLimitEnabled: d.LOGIN_RATE_LIMIT_ENABLED,
    loginRateLimitWindowMinutes: d.LOGIN_RATE_LIMIT_WINDOW_MINUTES,
    loginRateLimitIpMaxAttempts: d.LOGIN_RATE_LIMIT_IP_MAX_ATTEMPTS,
    loginRateLimitUserIpMaxAttempts: d.LOGIN_RATE_LIMIT_USER_IP_MAX_ATTEMPTS,
    loginRateLimitBlockMinutes: d.LOGIN_RATE_LIMIT_BLOCK_MINUTES,
    loginRateLimitMaxBlockMinutes: d.LOGIN_RATE_LIMIT_MAX_BLOCK_MINUTES,
    disableAccessLogs: d.DISABLE_ACCESS_LOGS,

    dev: d.NODE_ENV === 'development',
    debugSql: d.DEBUG_SQL,
    consoleLogging: d.CONSOLE_LOGGING,

    mediaPath,
    cachePath,
    canWrite: d.CAN_WRITE && writeProbe.canWrite,
  };

  if (c.developmentBuildSha) {
    log(
      'warn',
      `👷️ Running development build ${c.developmentBuildSha}. Use this for testing only and move to an official release when available.`,
      true,
    );
  }
  // if (c.dev) {
  //   console.log('SERVER CONFIGURATION ONLY DISPLAYED IN DEV MODE');
  //   console.log(c);
  // }

  if (c.consoleLogging) {
    addDevLogger();
  }
  Object.assign(picrConfig, c);
  configureMfaEncryption(d.MFA_ENCRYPTION_KEY, d.MFA_ENCRYPTION_KEY_FILE);

  if (d.CAN_WRITE && !writeProbe.canWrite) {
    log('warn', buildCanWriteWarning(mediaPath, writeProbe), true);
  }

  const legacyAdvisory = legacyConfigAdvisory(process.env);
  if (legacyAdvisory) log('warn', legacyAdvisory, true);
};

export const resolveFileWatcherMode = (
  fileWatcher: FileWatcherMode | undefined,
  usePolling: boolean,
): FileWatcherMode => fileWatcher ?? (usePolling ? 'polling' : 'native');

export const resolvePollingSeconds = (
  pollingSeconds: number | undefined,
  pollingInterval: number | undefined,
): number => pollingSeconds ?? (pollingInterval ? pollingInterval / 10 : 20);

export const thumbnailWorkerCountFor = (
  cpuCount: number,
  memoryBytes: number,
): number =>
  Math.max(
    1,
    Math.min(
      maxDefaultThumbnailWorkers,
      cpuCount,
      Math.floor(memoryBytes / thumbnailWorkerMemoryBudgetBytes),
    ),
  );

// Sized from the cgroup where one exists: a 1GB container on a 64GB host would
// otherwise budget for the host's RAM and run eight workers into an OOM kill.
export const defaultThumbnailWorkerCount = (): number =>
  thumbnailWorkerCountFor(availableCpuCount(), availableMemoryBytes());

export const legacyConfigAdvisory = (
  rawEnv: NodeJS.ProcessEnv,
): string | null => {
  const lines: string[] = [];
  const usePolling = rawEnv['USE_POLLING'];
  const pollingInterval = rawEnv['POLLING_INTERVAL'];

  if (hasEnvValue(rawEnv, 'USE_POLLING')) {
    if (hasEnvValue(rawEnv, 'FILE_WATCHER')) {
      lines.push('      USE_POLLING is ignored because FILE_WATCHER is set');
    } else {
      lines.push(
        `      USE_POLLING=${usePolling}        ->  FILE_WATCHER=${legacyUsePollingMode(usePolling)}`,
      );
    }
  }

  if (hasEnvValue(rawEnv, 'POLLING_INTERVAL')) {
    if (hasEnvValue(rawEnv, 'POLLING_SECONDS')) {
      lines.push(
        '      POLLING_INTERVAL is ignored because POLLING_SECONDS is set',
      );
    } else {
      lines.push(
        `      POLLING_INTERVAL=${pollingInterval}    ->  POLLING_SECONDS=${legacyPollingIntervalSeconds(pollingInterval)}`,
      );
    }
  }

  if (!lines.length) return null;
  return [
    '⚙️  Deprecated config detected (still works in 1.x, will be removed in 2.0):',
    ...lines,
    '    Update your docker-compose to the new vars when convenient.',
    '    Polling seconds are real seconds for all files; media no longer has the old hidden 3x binary delay.',
  ].join('\n');
};

const hasEnvValue = (rawEnv: NodeJS.ProcessEnv, key: string): boolean =>
  typeof rawEnv[key] === 'string' && rawEnv[key].trim() !== '';

// Mirror castStringToBool (envSchema.ts): only '0'/'false' are falsy; every other
// non-empty value coerces truthy (e.g. 'yes'/'no'/'off' all enable polling). Keeping
// this in sync means the advisory never prints a mode that contradicts the resolved one.
const legacyUsePollingMode = (value: string | undefined): FileWatcherMode => {
  const normalized = value?.toLowerCase();
  return normalized === '0' || normalized === 'false' ? 'native' : 'polling';
};

const legacyPollingIntervalSeconds = (value: string | undefined): string => {
  const seconds = Number(value) / 10;
  return Number.isFinite(seconds) ? seconds.toString() : '<invalid>';
};

const getVersion = () => {
  // Production/Docker builds generate ./version.txt from package.json at build time.
  const p = './version.txt';
  if (existsSync(p)) {
    return readFileSync(p, 'utf8').trim();
  }
  // Dev fallback: version.txt is not generated, so read the canonical version
  // from package.json (CWD is the repo root when running `npm start`).
  const pkg = './package.json';
  if (existsSync(pkg)) {
    try {
      const { version } = JSON.parse(readFileSync(pkg, 'utf8'));
      if (version) return version;
    } catch {
      // fall through to 'DEV'
    }
  }
  return 'DEV';
};
