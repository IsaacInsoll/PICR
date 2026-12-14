import { getBaseHrefPathname } from './baseHref';
import { getUUID } from './getUUID';

export type PageSide =
  { kind: 'admin' } | { kind: 'link'; uuid: string } | { kind: 'none' };

/**
 * Which part of PICR the current page belongs to (#150). Only the exact
 * lowercase `/admin` namespace is the admin side, matching the server's routes
 * and a reverse proxy's rule; only it may restore the session, refresh tokens
 * or send admin requests. Share links are `/s/<uuid>/...`. Anything else (the
 * not-found page) belongs to neither and makes no GraphQL or auth requests.
 */
export const pageSide = (): PageSide => {
  const uuid = getUUID();
  const pathname = window.location.pathname;
  if (uuid) return { kind: 'link', uuid };
  const base = getBaseHrefPathname();
  const path =
    base && (pathname === base || pathname.startsWith(`${base}/`))
      ? pathname.slice(base.length) || '/'
      : pathname;
  if (path === '/admin' || path.startsWith('/admin/')) return { kind: 'admin' };
  return { kind: 'none' };
};

export const onAdminPage = () => pageSide().kind === 'admin';
