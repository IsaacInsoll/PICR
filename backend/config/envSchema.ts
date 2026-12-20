import { z } from 'zod';
import {
  minAdminPasswordLength,
  maxAdminPasswordLength,
} from '@shared/auth/adminAuth.js';

//from https://github.com/colinhacks/zod/issues/2985
const castStringToBool = z
  .preprocess((val) => {
    if (typeof val === 'string') {
      if (['1', 'true'].includes(val.toLowerCase())) return true;
      if (['0', 'false'].includes(val.toLowerCase())) return false;
    }
    return val;
  }, z.coerce.boolean())
  .default(false);

const optionalNonEmptyString = z.preprocess((val) => {
  if (typeof val === 'string' && val.trim() === '') {
    return undefined;
  }
  return val;
}, z.string().min(1).optional());

const optionalPositiveNumber = z.preprocess((val) => {
  if (typeof val === 'string' && val.trim() === '') {
    return undefined;
  }
  return val;
}, z.coerce.number().positive().optional());

const optionalNonNegativeInteger = z.preprocess((val) => {
  if (typeof val === 'string' && val.trim() === '') {
    return undefined;
  }
  return val;
}, z.coerce.number().int().min(0).optional());

const optionalPositiveInteger = z.preprocess((val) => {
  if (typeof val === 'string' && val.trim() === '') {
    return undefined;
  }
  return val;
}, z.coerce.number().int().positive().optional());

const optionalFileWatcherMode = z.preprocess(
  (val) => {
    if (typeof val === 'string' && val.trim() === '') {
      return undefined;
    }
    return val;
  },
  z.enum(['off', 'native', 'polling']).optional(),
);

const optionalOnViewScanMode = z.preprocess(
  (val) => {
    if (typeof val === 'string' && val.trim() === '') {
      return undefined;
    }
    return val;
  },
  z.enum(['off', 'direct', 'direct_and_new', 'one_level']).optional(),
);

export const envSchema = z.object({
  DATABASE_URL: z
    .string({
      error: (issue) =>
        issue.input === undefined ? 'DATABASE_URL is required' : undefined,
    })
    .url({ message: 'DATABASE_URL is not a URL' })
    .min(3),

  NODE_ENV: z.enum(['development', 'test', 'production']).default('production'),

  PORT: z.coerce
    .number()
    .positive()
    .max(65536, `options.port should be >= 0 and < 65536`)
    .default(6900),

  BASE_URL: z
    .string({
      error: (issue) =>
        issue.input === undefined
          ? 'BASE_URL is required (EG: https://picr.mysite.com)'
          : undefined,
    })
    .url()
    .endsWith('/', { message: 'BASE_URL must end with trailing /' })
    .min(10),

  FFMPEG_PATH: z.string().min(1).optional(),
  FFPROBE_PATH: z.string().min(1).optional(),
  EXIFTOOL_PATH: z.string().min(1).optional(),
  MAGICK_PATH: z.string().min(1).optional(),

  // Initial admin account created on first boot (when no users exist).
  // If ADMIN_PASSWORD is unset a strong random password is generated and
  // printed to the logs. When set it must be at least 8 characters, matching the
  // in-app password rule (see graphql/mutations/editAdminUser.ts).
  ADMIN_USERNAME: optionalNonEmptyString,
  ADMIN_PASSWORD: z.preprocess(
    (val) => (typeof val === 'string' && val.trim() === '' ? undefined : val),
    z
      .string()
      .min(
        minAdminPasswordLength,
        `ADMIN_PASSWORD must be at least ${minAdminPasswordLength} characters`,
      )
      .max(
        maxAdminPasswordLength,
        `ADMIN_PASSWORD must be at most ${maxAdminPasswordLength} characters`,
      )
      .optional(),
  ),

  // Hardware video acceleration. Defaults give "free" VAAPI when a render
  // device is passed into the container; neither var is required.
  VIDEO_ACCELERATION: z.enum(['auto', 'off']).default('auto'),
  VIDEO_ACCELERATION_DEVICE: z.string().min(1).default('/dev/dri/renderD128'),

  FILE_WATCHER: optionalFileWatcherMode,
  ON_VIEW_SCAN: optionalOnViewScanMode,
  SCHEDULED_SCAN_HOURS: optionalNonNegativeInteger,
  THUMBNAIL_WORKERS: optionalPositiveInteger,

  POLLING_SECONDS: optionalPositiveNumber,
  POLLING_INTERVAL: optionalPositiveNumber,

  MFA_ENCRYPTION_KEY: optionalNonEmptyString,
  MFA_ENCRYPTION_KEY_FILE: optionalNonEmptyString,
  // Ignored since 1.8: the access-token key is generated per process. Accepted
  // without validation so existing deployments keep booting; see dbMigrate.ts.
  TOKEN_SECRET: optionalNonEmptyString,
  PICR_PING_TOKEN: z.preprocess(
    (val) => (typeof val === 'string' && val.trim() === '' ? undefined : val),
    z
      .string()
      .min(64, 'PICR_PING_TOKEN must be at least 64 characters')
      .optional(),
  ),
  PICR_BUILD_CHANNEL: optionalNonEmptyString,
  PICR_DEVELOPMENT_BUILD_SHA: optionalNonEmptyString,
  PICR_GIT_SHA: optionalNonEmptyString,

  DEBUG_SQL: castStringToBool,
  CONSOLE_LOGGING: castStringToBool,
  USE_POLLING: castStringToBool,
  CAN_WRITE: castStringToBool,
  LOGIN_RATE_LIMIT_ENABLED: castStringToBool.default(true),
  LOGIN_RATE_LIMIT_WINDOW_MINUTES: z.coerce.number().positive().default(15),
  LOGIN_RATE_LIMIT_IP_MAX_ATTEMPTS: z.coerce
    .number()
    .int()
    .positive()
    .default(30),
  LOGIN_RATE_LIMIT_USER_IP_MAX_ATTEMPTS: z.coerce
    .number()
    .int()
    .positive()
    .default(5),
  LOGIN_RATE_LIMIT_BLOCK_MINUTES: z.coerce.number().positive().default(15),
  LOGIN_RATE_LIMIT_MAX_BLOCK_MINUTES: z.coerce.number().positive().default(60),
  DISABLE_ACCESS_LOGS: castStringToBool,
});
