import type { RequestHandler, Response } from 'express';

// Baseline headers for every response. PICR is never meant to be framed: the
// admin UI must not be clickjackable, and no supported workflow embeds a
// gallery in another site. Media endpoints tighten this further below.
export const securityHeaders: RequestHandler = (_req, res, next) => {
  res.set('X-Content-Type-Options', 'nosniff');
  res.set('X-Frame-Options', 'DENY');
  res.set('Content-Security-Policy', "frame-ancestors 'none'");
  res.set('Referrer-Policy', 'strict-origin-when-cross-origin');
  next();
};

// Everything under /image is media served from PICR's origin, and originals
// come straight from the library, which PICR does not author. An SVG or HTML
// file opened as a top-level document would otherwise run script as PICR and
// could use the admin refresh cookie. `sandbox` gives such a document an opaque
// origin with scripts disabled; <img>/<video> embedding ignores this policy, so
// gallery display is unaffected.
export const mediaContentSecurityPolicy = "sandbox; frame-ancestors 'none'";

export const setMediaSecurityHeaders = (res: Response): void => {
  res.set('Content-Security-Policy', mediaContentSecurityPolicy);
};
