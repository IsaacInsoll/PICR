import { randomBytes } from 'node:crypto';

/**
 * Signs admin access JWTs. Generated per process and never persisted: a
 * database dump must not yield a key that can mint sessions. A restart makes
 * every outstanding access token invalid; clients refresh with their refresh
 * token, which is a random value whose hash is stored in the database. This
 * assumes PICR runs as a single process.
 */
export const accessTokenKey = randomBytes(64);
