import { randomBytes } from 'node:crypto';

export const generateAdminPassword = (): string =>
  randomBytes(18).toString('base64url');
