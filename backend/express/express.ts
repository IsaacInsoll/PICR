import express from 'express';
import { registerAdminAuthRoutes } from './adminAuth.js';
import compression from 'compression';
import {
  adminGqlServer,
  adminGraphqlGate,
  gqlServer,
  noStore,
  publicGraphqlGate,
} from '../graphql/gqlServer.js';
import { imageRequest } from './imageRequest.js';
import { zipRequest } from './zipRequest.js';
import { picrTemplate } from './picrTemplate.js';
import { getBasePrefix } from './basePath.js';
import { resolvePublicDir } from './resolvePublicDir.js';
import { drainOnViewScanRequests } from '../filesystem/onViewScan.js';
import { createReadyz, healthz } from './health.js';
import { registerMediaChangedRoute } from './mediaChanged.js';
import { securityHeaders } from './securityHeaders.js';

export const expressServer = () => {
  const exp = express();
  exp.set('trust proxy', 1);
  // #150: only the exact lowercase `/admin` is the admin area, so a proxy rule
  // for `/admin` covers everything that reaches admin code.
  exp.set('case sensitive routing', true);
  exp.use(securityHeaders);
  exp.use(compression());
  const router = express.Router({ caseSensitive: true });
  const basePrefix = getBasePrefix();
  const readyz = createReadyz();

  const publicDir = resolvePublicDir();
  // Registered on both `exp` (unprefixed) and `router` (under BASE_URL's prefix)
  // on purpose: the Docker HEALTHCHECK hits bare /readyz, so it must stay
  // reachable even when a base path is configured. Don't "dedupe" these.
  exp.get('/healthz', healthz);
  exp.get('/readyz', readyz);
  router.get('/healthz', healthz);
  router.get('/readyz', readyz);
  registerMediaChangedRoute(router);
  // A real redirect, so a reverse proxy sees the request for `/admin`.
  router.get('/', (_req, res) => res.redirect(302, `${basePrefix}/admin`));
  registerAdminAuthRoutes(router);
  router.all('/admin/graphql', noStore, adminGraphqlGate, (req, res, next) => {
    res.on('finish', () => drainOnViewScanRequests(req));
    return adminGqlServer(req, res, next);
  });
  router.all('/graphql', noStore, publicGraphqlGate, (req, res, next) => {
    res.on('finish', () => drainOnViewScanRequests(req));
    return gqlServer(req, res, next);
  });
  // Unknown API paths, including the pre-1.8.2 `/api/auth/*`, are JSON 404s.
  router.use(['/admin/api', '/api'], noStore, (_req, res) =>
    res.status(404).json({ error: 'Not found' }),
  );
  router.use(express.static(publicDir, { index: false }));
  router.get('/image/:id/:size/:hash/:filename', imageRequest); //filename is ignored but nice for users to see a 'nice' name
  router.get('/zip/:folderId/:hash/:filename', zipRequest); //filename is ignored but nice for users to see a 'nice' name
  //catch all other URLS and return the front end template
  router.use(picrTemplate);

  if (basePrefix) {
    exp.use(basePrefix, router);
  } else {
    exp.use(router);
  }

  return exp;
};
