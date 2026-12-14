import type { IncomingHttpHeaders } from 'node:http2';

export type IncomingCustomHeaders = IncomingHttpHeaders & {
  uuid?: string;
  galleryPasscode?: string;
  host?: string;
  sessionId?: string;
  ipAddress?: string;
  userAgent?: string;
  visibility?: string;
};
