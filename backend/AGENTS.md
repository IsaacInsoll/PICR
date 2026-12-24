# Backend Development Guide

The backend is a Node.js/Express server providing a GraphQL API, media processing, and file system watching.

## Architecture Overview

```mermaid
flowchart TB
    subgraph Client
        FE[Frontend/App]
    end

    subgraph Express["Express Server"]
        GQL["/graphql"]
        IMG["/image/:id/:size"]
        ZIP["/zip/:folderId"]
        STATIC["Static Files"]
    end

    subgraph GraphQL["GraphQL Layer"]
        CTX[Context Creation]
        AUTH[Auth Check]
        RES[Resolvers]
    end

    subgraph Services
        MEDIA[Media Processing]
        NOTIFY[Notifications]
        WATCH[File Watcher]
    end

    subgraph Data
        DB[(PostgreSQL)]
        FS[(File System)]
        CACHE[(Cache)]
    end

    FE --> GQL
    FE --> IMG
    FE --> ZIP

    GQL --> CTX --> AUTH --> RES
    RES --> DB
    RES --> MEDIA
    RES --> NOTIFY

    IMG --> MEDIA --> CACHE
    IMG --> FS

    WATCH --> FS
    WATCH --> DB
    WATCH --> MEDIA

    NOTIFY --> NTFY[Ntfy.sh]
    NOTIFY --> EXPO[Expo Push]
```

## Directory Structure

```
backend/
├── auth/               # JWT, permissions, user lookup
├── boot/               # Startup migrations and initialization
├── config/             # Environment config with Zod validation
├── db/
│   ├── models/         # Drizzle schema definitions
│   ├── drizzle/        # Generated migrations
│   ├── picrDb.ts       # Database instance + helper queries
│   └── column.helpers.ts
├── express/            # HTTP routing and middleware
├── filesystem/         # File watcher and queue processing
│   └── events/         # File/folder event handlers
├── graphql/
│   ├── types/          # GraphQL object types
│   ├── queries/        # Query resolvers
│   ├── mutations/      # Mutation resolvers
│   ├── interfaces/     # Shared interfaces (fileInterface)
│   └── helpers/        # Auth helpers, enum conversion
├── helpers/            # Shared utilities
├── media/              # Image/video processing, thumbnails
├── notifications/      # Ntfy and Expo push notifications
├── types/              # TypeScript interfaces
└── logger.ts           # Winston logging setup
```

## Database (Drizzle ORM)

### Schema Location

All models in `db/models/`. See `database-erd.md` for the full entity relationship diagram.

### Models & Relationships

| Model             | Table         | Purpose                       |
| ----------------- | ------------- | ----------------------------- |
| `dbUser`          | Users         | Admin accounts & public links |
| `dbFolder`        | Folders       | Directory hierarchy           |
| `dbFile`          | Files         | Media files with metadata     |
| `dbComment`       | Comments      | User comments on files        |
| `dbAccessLog`     | AccessLogs    | View/download tracking        |
| `dbBranding`      | Brandings     | Custom folder theming         |
| `dbUserDevice`    | UserDevice    | Push notification devices     |
| `dbServerOptions` | ServerOptions | Global server config          |

`Folders.folderLastModified` is the folder filesystem mtime captured by folder
add/rename/rescan paths. File ingestion (`addFile`) does not currently update
the parent folder's `folderLastModified`, so UI sorting by folder "Modified"
does not necessarily mean "newest child media inside this folder".

Access log writes are awaited by folder view and ZIP download resolvers. Treat
request-derived metadata such as User-Agent, session IDs, and forwarded IP
headers as untrusted/variable length; database length errors here can block
gallery access, not just analytics.

`createAccessLog()` is short-circuited at the top when `DISABLE_ACCESS_LOGS=true`,
which suppresses view/download access-log rows. Existing rows are not deleted by
the flag — set it only via env, not via any UI mutation. Public-link view
notifications are sent from `recordFolderVisit`, and download notifications are
sent from `generateZip` after a download row is written and ZIP generation is
queued. Notifications run independently with a catch/log handler for the entire
notification path; a slow service or failed metadata lookup must not delay or
fail the mutation response.

Active `Image` rows are expected to have positive oriented `imageWidth` and
`imageHeight` values. The columns are nullable because non-image rows do not use
them and because Drizzle SQL migrations run before PICR's boot backfill, but
missing image dimensions are not normal runtime state. Populate dimensions in
the same decode/metadata path that classifies an image. Post-boot dimension
backfill is repair work: if an existing image cannot be decoded there, log/count
the failure and leave the row unchanged so a flaky mount or transient decoder
failure does not rewrite user-visible media state. Let normal file scanning
handle durable type changes. Do not spread nullable-dimension handling into
gallery code or thumbnail selection.
GraphQL publishes these columns as nullable `imageWidth`/`imageHeight` on both
`Image` and `Video`. Videos store their displayed frame size there too,
following the existing `imageRatio` convention where `image*` describes the
visual frame of any media type, so responsive selection never branches on file
type. They are the authoritative responsive dimensions: legacy metadata JSON can
contain pre-orientation width/height values until the post-boot backfill
rewrites it. Clients must use only positive pairs and keep a defined fallback
while maintenance is still running or repair failed.

`backfillImageDimensions` selects rows by _missing dimensions_, never by a
version stamp, and never touches thumbnail cache entries. That is what keeps
upgrades incremental: an install that already backfilled its images re-probes
only its videos, and a partial run resumes where it stopped. Preserve that
property — do not gate the backfill on a booted-version comparison. Videos use
`getVideoMetadata` (ffprobe, no decode) rather than the image decode path, and
rewriting their summary also repairs videos scanned before rotated stream
dimensions were corrected in 1.3.0.

Folder rows can be `exists=false` while `existsRescan=true` after a watcher
delete, because `removeFolder()` archives the row without clearing
`existsRescan`. `addFolder()` must reactivate rows when either flag is false;
otherwise a scan can return that archived folder id and immediately fail through
`dbFolderForId()`, which filters to active folders. `addFile()` folder lookup
should also ignore archived folder rows so it falls through to `addFolder()` for
reactivation.

The dashboard "Recent Clients" card is backed by `Users.lastAccess`, while the
full access-log view reads `AccessLogs`. Public-link view notifications and
`lastAccess` are driven by `recordFolderVisit`, which uses a 30-minute real-visit
clock; `Query.folder` only writes foreground-gated per-folder access-log rows.
Downloads remain real actions and update logs, notifications, and `lastAccess`.
`Query.me` must not update `lastAccess` for Link users, because that would let a
cached/client bootstrap query change the dashboard timestamp without the matching
visit notification.

### Enums (in `db/models/enums.ts`)

```typescript
// Pattern: options array + pgEnum
export const userTypeOptions = ['Admin', 'All', 'Link', 'User'] as const;
export const userTypeEnum = pgEnum('user_type', userTypeOptions);

// TypeScript type from options
type UserType = (typeof userTypeOptions)[number]; // 'Admin' | 'All' | 'Link' | 'User'
```

### Key Patterns

```typescript
// All tables use baseColumns (id, createdAt, updatedAt)
import { baseColumns } from '../column.helpers.js';

export const dbExample = pgTable('Examples', {
  ...baseColumns,
  name: varchar('name', { length: 255 }).notNull(),
});

// Type inference
type Example = typeof dbExample.$inferSelect;
type NewExample = typeof dbExample.$inferInsert;

// Convenience functions in picrDb.ts
const folder = await dbFolderForId(folderId); // throws if not found
const file = await dbFileForId(fileId); // throws if not found
const user = await dbUserForId(userId); // throws if not found
```

### Folder Subtree Path Matching

Match descendants of a folder with `descendantPathPattern(relativePath)` from
`backend/helpers/descendantPathPattern.ts`, never `relativePath + '/%'`.
PostgreSQL `LIKE` treats `_` and `%` as wildcards, and both are common in folder
names: an unescaped `Smith_Wedding/%` also matches `Smith-Wedding/...`. Because
`allSubfolders()` expands an already-authorized root into its subtree, an
unescaped pattern widened public-link scope to sibling folders. The permission
check itself (`folderIsUnderFolder`) compares paths with `startsWith` and is not
affected. `tests/api/13-folder-subtree-scope.test.ts` covers the link boundary.

### Adding/Modifying Tables

1. Create or edit model in `db/models/`
2. Export from `db/models/index.ts` if new
3. **Generate the migration** by running:

   ```bash
   cd backend && MIGRATION_NAME=<descriptive-name> npm run dk:generate
   ```

   drizzle-kit diffs the schema against existing migrations and writes the SQL file to `db/drizzle/`. **Never hand-write migration SQL files** — the generated output includes statement-breakpoint annotations and journal metadata that manual files will be missing.

   If the command fails (e.g. DB not reachable), tell the user to run it themselves rather than creating the file manually.

4. Server auto-migrates on startup (dev and production)

---

### Boot Migration Phases

`schemaMigration()` and `dbMigrate()` run before Express listens. Keep only
work there that must finish before serving traffic: schema changes, compatibility
guards, token-secret setup, and structural data repairs where users could
otherwise interact with rows that are about to be merged or reclassified. The
Docker healthcheck hits `/readyz`, which is only reachable after Express starts;
slow pre-listen work can make an otherwise healthy container look failed.

Use `postBootMaintenance()` for resumable derived-data repair where serving
before completion means stale data, not wrong behavior. Run it after
`express.listen()` and shutdown-handler registration, but before `fileWatcher()`
and scheduled scans unless a task has a proven reason to run concurrently with
that boot/watch/scheduled scanner work. Express is already accepting traffic at
this point, so request-triggered work such as on-view scans may still overlap.
Deferred maintenance must catch/log its own top-level failures and continue
startup so stale derived data does not take the server down after it is already
listening. Maintenance tasks that actually do work should leave a concise
info-level stdout trail for production operators: start, completion with elapsed
time and affected row/file counts where applicable, and failure summaries that
explain what was left stale. Keep no-op maintenance quiet so routine boots do
not accumulate noise in long-lived server logs.

`lastBootedVersion` is stamped at the end of `dbMigrate()`, before
post-boot maintenance runs. Post-boot tasks may read the previous booted version
for logging or fresh-install shortcuts, but required completion must be gated by
durable data state or by a task-specific durable marker. If a task can only be
made safe with the global version gate, keep it pre-listen.

---

## GraphQL Server

Uses `graphql-http` (not Apollo). Schema defined programmatically with `graphql` library.

`graphql-http` parses the GraphQL document before invoking its `context`
callback. Authentication that must reject a request before document parsing
belongs in earlier middleware or an appropriate earlier handler hook; a context
check alone only guarantees rejection before execution. Test the ordering with
a parser spy as well as a resolver spy.

GraphQL enum fields do not always imply Postgres enum columns. For user-facing
layout settings that may gain options later, keep the DB column as `varchar`
when flexibility matters, expose a `GraphQLEnumType` at the API boundary, and
normalize legacy/invalid stored strings in the object field resolver so enum
serialization cannot fail.

### Request Flow

```mermaid
sequenceDiagram
    participant C as Client
    participant E as Express
    participant G as gqlServer
    participant R as Resolver
    participant D as Database

    C->>E: POST /graphql
    E->>G: Forward request
    G->>G: Create context (parse headers, lookup user)
    G->>R: Execute resolver
    R->>R: Check permissions (contextPermissions)
    R->>D: Query/mutate data
    D-->>R: Return data
    R-->>G: Return result
    G-->>E: GraphQL response
    E-->>C: JSON response
```

### Release Update Lookup

`backend/helpers/latestBuild.ts` checks GitHub releases for the newest PICR
version. GitHub/API failures return an empty string when there is no stale cache;
that means "unknown", not "update available". Keep release tags normalized to
semver before caching/comparing them so values like `v1.2.2` and `1.2.2` are
treated as the same release, and skip prerelease tags (e.g. `1.3.0-beta.1`) when
selecting the latest release so a prerelease is never surfaced as an update. The
Settings page polls `serverInfo` regularly, so
that resolver should use the normal cached lookup instead of force-refreshing
GitHub on every request.

### User Avatars

User JSON keeps the nullable `gravatar` field for GraphQL/client compatibility,
and `backend/graphql/helpers/userToJSON.ts` builds Gravatar URLs in-house from
email-like usernames. Keep this dependency-free and follow Gravatar's current
identifier rules: trim the email, lowercase it, then SHA256 hash it. Do not
reintroduce the `gravatar` npm package or MD5-based Gravatar URLs; the package
pulls stale transitive dependencies and MD5 email hashes are easier to reverse.

### Server Folder Size

`serverInfo.cacheSize` and `serverInfo.mediaSize` use
`backend/helpers/folderSize.ts`, which shells out to `du` on Linux/macOS and
falls back to a local filesystem walk if unavailable. Keep this in-house rather
than reintroducing `fast-folder-size`: that package pulls archive-download and
extraction dependencies that are unrelated to calculating folder sizes.

### ZIP Extraction

ZIP creation uses Archiver 8's named `ZipArchive` export with
`new ZipArchive(options)`. The old default `archiver('zip', options)` factory is
not available in v8. Preserve the atomic publication and failure cleanup in
`helpers/writeZip.ts`; its unit tests cover STORE/ZIP64 output, missing sources,
destination failures, and publication timing.

The benchmark asset setup uses `backend/helpers/extractZip.ts`, a small ZIP-only
extractor around `yauzl`, instead of broad archive extraction packages. Keep it
policy-controlled: validate paths after any strip-components handling, stream
file entries, and reject symlinks/special entries. Do not reuse it for user
uploads without adding explicit upload limits and a fresh threat model.

### Benchmark Timing

`backend/benchmark/runBenchmark.ts` reports step timings intended for production
performance decisions. Keep setup, output directory cleanup, recursive output
size scans, and other bookkeeping outside each step's measured `ms`; otherwise
steps that write more files are penalized by measurement overhead rather than
media-processing work. Local asset overrides must stay under
`picrConfig.mediaPath`, and real-media benchmark steps should count per-file
failures instead of aborting the whole run on the first corrupt file. When a
benchmark row is labelled as current image production, keep its Sharp pipeline
aligned by calling `backend/media/encodeImageThumbnails.ts`; label old
comparison rows as historical/pre-R0. Current video thumbnail rows should share
`backend/media/videoThumbnailPipeline.ts` with production generation. Keep the
default admin benchmark production-focused enough to complete under common
reverse-proxy timeouts on typical self-hosted hardware. Quality sweeps, worker
sweeps, historical pipeline comparisons, and other experiments belong in an
explicit diagnostic mode or `.scratch` scripts/notes, not the normal modal.

Video thumbnail candidate extraction has two CPU shapes: one ffmpeg process with
`split` and one process per timestamp with input seeking. The split path is
faster for short clips but O(video duration), so never use it unconditionally for
production. Keep it duration-guarded, give it an explicit timeout, and fall back
to the seek loop if it fails; benchmark details should report which extractor
was actually used.

### FFmpeg/FFprobe Configuration

- Use `backend/media/ffmpeg.ts` for ffmpeg/ffprobe calls. It runs the configured
  binaries from `picrConfig.ffmpegPath ?? 'ffmpeg'` and
  `picrConfig.ffprobePath ?? 'ffprobe'`, accepts explicit argument arrays, and
  applies timeouts. Some self-hosted installs set `FFPROBE_PATH` because
  `ffprobe` is not on `PATH`; do not shell out to raw `ffprobe` without the
  wrapper.

### Hardware Video Acceleration (VAAPI)

- The resolved acceleration status lives on `picrConfig`
  (`videoAccelerationMode` = `'cpu' | 'vaapi'`, plus `videoAccelerationReason`,
  `videoAccelerationDriver`, `videoAccelerationCodecs`). It is set once at boot
  by `backend/boot/detectVideoAcceleration.ts`. The authority is a tiny ffmpeg
  VAAPI smoke pipeline (proves ffmpeg can run `scale_vaapi` on the device);
  `vainfo` only enriches the driver/codec display. Never re-probe per request;
  read the config instead.
- Detection and every accelerated media operation must be **non-fatal**: VAAPI
  failure falls back to CPU, never `process.exit`. Gate VAAPI ffmpeg paths on
  `picrConfig.videoAccelerationMode === 'vaapi'` and retry the file on CPU if
  the hardware path throws (see the benchmark for the pattern).
- VAAPI drivers ship in the `amd64` Docker image only; `arm64` has no drivers
  and always resolves to CPU. Anything that runs ffmpeg VAAPI filters must
  therefore tolerate the drivers being absent.
- Production video thumbnails are currently CPU-only. The VAAPI thumbnail helper
  (`media/vaapiVideo.ts`, `extractVaapiThumbnailFrames`) is
  benchmark/reference-only so CPU vs VAAPI can be compared on real hardware
  before changing production behavior. VAAPI remains important for whole-video
  transcode groundwork, where it has benchmarked substantially faster on
  supported hardware. Don't wire VAAPI into the thumbnail path without
  re-benchmarking the full production-shaped thumbnail pipeline.

### Media Write Access

- Treat effective file operations as the source of truth for media write access.
  NAS setups, especially Synology over NFS, can expose POSIX mode bits or
  `fs.access` results that do not match DSM ACL behavior. Use the hidden-file
  write probe in `backend/config/mediaWriteAccess.ts` instead of adding new
  ownership/mode-bit or `fs.accessSync(W_OK)` gates.
- `CAN_WRITE=false` must remain a pure opt-out: do not create probe files or
  perform any other media write attempts when it is disabled.

### Filesystem Stat Precision

- `scanFolder` reads inodes with `stat(path, { bigint: true })`, but PICR's
  content hashes intentionally match normal `fs.Stats` `Date#getTime()`
  semantics. If you derive runtime stats from `BigIntStats`, round
  `mtimeNs`/`birthtimeNs` to milliseconds the same way `fileStatsFromBigIntStats`
  does before calling `contentHashForStats`; raw nanosecond or truncated
  millisecond values can break move detection against existing database rows.
- `Files.fileCreated` is sourced from filesystem birth time (`stats.birthtime` /
  `birthtimeNs`), not EXIF/photo metadata. Some mounted or virtual filesystems
  do not expose creation time to Node and may report Unix epoch instead. Treat
  `1970-01-01T00:00:00.000Z` as "birth time unavailable" rather than a real
  media creation date.

### Context Structure (`PicrRequestContext`)

```typescript
interface PicrRequestContext {
  headers: {
    auth: string; // JWT token
    uuid: string; // Public link UUID
    sessionId: string; // Browser session
    userAgent: string;
    ipAddress: string;
  };
  user?: User; // Authenticated user (JWT or UUID)
  userHomeFolder?: Folder;
  scanFolderIds?: Set<number>; // Viewed folders to scan after the GraphQL response finishes
}
```

### Adding a New Query

```typescript
// backend/graphql/queries/myNewQuery.ts
import {
  GraphQLFieldResolver,
  GraphQLNonNull,
  GraphQLString,
  GraphQLID,
} from 'graphql';
import { PicrRequestContext } from '../../types/PicrRequestContext.js';
import { contextPermissions } from '../helpers/contextPermissions.js';

const resolver: GraphQLFieldResolver<any, PicrRequestContext> = async (
  _,
  params,
  context,
) => {
  // Check permissions (throws if denied)
  const { folder, user } = await contextPermissions(
    context,
    params.folderId,
    'View',
  );

  // Your logic here
  return { result: 'data' };
};

export const myNewQuery = {
  type: new GraphQLNonNull(GraphQLString),
  resolve: resolver,
  args: {
    folderId: { type: new GraphQLNonNull(GraphQLID) },
  },
};
```

Then add to `schema.ts`:

```typescript
import { myNewQuery } from './queries/myNewQuery.js';

const queries = {
  // ... existing queries
  myNewQuery,
};
```

### Adding a New Mutation

Same pattern, but add to `mutations` object in `schema.ts`.

### Mutation Resolver Args Types

Resolvers use `Mutation*Args` from `@shared/gql/graphql.js` for their args type:

```typescript
import type { MutationEditFolderArgs } from '@shared/gql/graphql.js';
type EditFolderArgs = MutationEditFolderArgs;
```

After adding new args to a mutation, run `npm run gql` to regenerate the types before continuing. If the server is not running, ask the user to start it and run `npm run gql`. Never use local type extensions or any other workaround to avoid this step.

### Permission Checking

```typescript
import { contextPermissions } from '../helpers/contextPermissions.js';

// Require Admin permission (throws AUTH error if denied)
const { folder, user } = await contextPermissions(context, folderId, 'Admin');

// Require View permission (Link users can access)
const { folder, user } = await contextPermissions(context, folderId, 'View');

// Optional check (returns permissions level, doesn't throw)
const { permissions } = await contextPermissions(context, folderId);
if (permissions === 'Admin') {
  /* admin-only logic */
}
```

### Auth Error Contract

When denying access from GraphQL resolvers, use `doAuthError(...)` so clients can reliably classify errors.

- `extensions.code` must be one of:
  - `UNAUTHENTICATED` for login/session problems
  - `FORBIDDEN` for permission/scope problems
  - `BAD_USER_INPUT` for auth-related invalid input
- `extensions.reason` must carry the specific machine-readable reason (for example `NOT_LOGGED_IN`, `ACCESS_DENIED`, `INVALID_LINK`)
- Avoid adding new ad-hoc auth message parsing on the client. Clients should branch on `code` + `reason`, not `message`.
- Source of truth for reason strings, default messages, and code mapping: `shared/auth/authErrorContract.ts`

### Codegen

AI agents CAN run `npm run gql` freely - it regenerates:

- `shared/gql/*` - TypeScript GraphQL types/documents
- `./schema.graphql` - SDL schema
- `shared/urql/graphql.schema.json` - Schema for caching

Run after any schema changes. A short-lived backend process imports and
validates the executable schema, writes a temporary introspection snapshot under
`.scratch/`, and exits before codegen consumes the snapshot. It does not require
the backend server or database to be running.

The GraphQL Codegen configuration and dependencies belong in `backend/` so the
schema exporter and codegen plugins use this package's direct `graphql`
dependency. Root `npm run gql` delegates to the internal `gql:generate` script
and then formats the generated artifacts; do not invoke `gql:generate` as the
normal developer workflow. Keep the JSON snapshot between the exporter and
codegen processes: it preserves offline generation without passing live
`GraphQLSchema` objects across module realms or keeping schema import side
effects alive during codegen.

Codegen is offline but not yet bootstrappable from scratch. Around 36 backend
files import `@shared/gql/graphql`, and several import runtime _values_ rather
than types (`FileType`, `FoldersSortType`, `UserType`, `AccessType`,
`LinkMode`). Because that module is generated client output, schema
construction depends on the previous codegen result, so `npm run gql` cannot
recover from an empty `shared/gql/`. Those files are tracked, so this is not a
problem in practice.

Prefer not to add new backend imports from `@shared/gql/graphql`; define
canonical domain types and values in backend or non-generated shared modules
instead. This is currently a convention rather than a lint rule - enforcing it
means encoding the existing 36-file exception list, which is deferred until the
values are migrated.

---

## Authentication

Admin web authentication uses `/admin/api/auth/*` JSON POST endpoints (custom
`x-picr-auth: 1` header, no CORS) for refresh cookies and TOTP enrollment. These
routes are separate from public-link UUID/passcode authentication. The GraphQL
`auth` mutation has been removed. All administrator clients use HTTP sign-in
with 15-minute access tokens and rotating refresh tokens. JWT verification also
rejects previously issued long-lived compatibility tokens, so upgrading the
server requires upgrading older mobile apps.

Since 1.8.2 (#150), everything an administrator uses lives under `/admin`, so a
reverse proxy rule for `/admin` and `/admin/*` protects all of it:

| Route                | Serves                                                    |
| -------------------- | --------------------------------------------------------- |
| `/admin`, `/admin/*` | The admin web app (login form when signed out)            |
| `/admin/api/auth/*`  | Sign-in, refresh, MFA, password, app handoff              |
| `/admin/graphql`     | GraphQL for a verified admin session only                 |
| `/admin/app-sign-in` | Browser-to-app sign-in page (`no-store`, `no-referrer`)   |
| `/graphql`           | GraphQL for share links only (`uuid` + passcode headers)  |
| `/s/*`               | Share-link galleries                                      |
| `/`                  | Server 302 to `/admin`, so a proxy sees the admin request |
| anything else        | The app's not-found page with a real 404                  |

The admin token travels in `PICR-Authorization` (`adminCredentialHeader` in
`shared/auth/adminAuth.ts`), never `Authorization`, so a proxy's Basic
credentials pass through untouched and are ignored. Rules that are easy to
break:

- **Gates run before graphql-http.** `adminGraphqlGate` verifies the session
  and `publicGraphqlGate` refuses any `PICR-Authorization` header (even empty)
  as Express middleware, so a refused request is never parsed or executed. The
  admin context reuses the gate's verified user and ignores `uuid` and the
  passcode; the public context never reads an admin credential.
- **Routing is case-sensitive** on the app and every router. Only the exact
  lowercase `/admin` reaches admin code; `/ADMIN/graphql`, `/%61dmin`, `//admin`
  and similar variants do not. `tests/api/adminRouting.unit.test.ts` covers
  this with and without a base path.
- **`Cache-Control: no-store`** on every response from both GraphQL endpoints
  and the API 404s: responses vary by a custom header that shared caches do not
  treat like `Authorization`, and urql sends queries as GET requests.
- **The `/` redirect is a real HTTP redirect.** A client-side redirect never
  reaches a proxy.
- **Never log request headers.** Generic tooling redacts `Authorization` but
  does not know `PICR-Authorization`.

Admin namespace isolation must also account for routing case sensitivity:
Express and its routers default to case-insensitive matching. An admin handler
must not accept `/ADMIN/...` outside a proxy's protected canonical `/admin`
namespace. Proxy examples must cover both the bare `/admin` path and its
descendants; Cloudflare Access's `/admin/*` wildcard excludes bare `/admin`.

Proxy-isolation tests must distinguish proxy authentication from PICR
authentication. Probe path variants with a valid PICR admin token but no proxy
credentials (or from a denied address): PICR's own token check must not mask a
bypass of the outer protection. Direct noncanonical paths must not resolve to
admin handlers even when a valid PICR token is supplied.

Native browser authorization uses `/admin/app-sign-in` plus
`/admin/api/auth/native/*`; `/admin/api/auth/native/config` reports version 2
for this layout.
Codes are hashed, expire after 60 seconds, bind S256 PKCE and an exact callback,
and are consumed transactionally under the source account lock. Exchange must
recheck source-session revocation, auth version and current MFA policy before
creating an independent app session. Native responses never set refresh cookies.
See `docs/development/admin-authentication.md` for callback and storage contracts.

Auth mutations lock the admin's `Users` row before modifying factors or sessions.
Create challenge rows through that same transaction: inserting a child row via
another connection while holding `FOR UPDATE` on its referenced user can block
on PostgreSQL's foreign-key lock. Failed challenge attempts are reserved outside
the verification transaction so rolling back an invalid code retains the count.

`initDb()` returns its underlying pool for short-lived CLI tools to close. The
server owns its long-lived pool. MFA secrets use a separate environment/file key.

Local recovery commands run in a separate process from the HTTP server.
`auth/loginRateLimit.ts` keeps login blocks in an in-memory map, so changing
credentials from a CLI cannot clear a block in the running server. Recovery
instructions must tell operators who remain rate-limited to wait for the block
to expire or restart the PICR application container; a database reset does not
clear that map.

Local administrator recovery is `picr-admin recover` in the image, implemented
by `scripts/admin.ts` (`auth:recover` for source checkouts). It deliberately loads
only dotenv and DATABASE_URL, not `configFromEnv`: recovery must work with a
missing or unreadable MFA key file. The wizard can reset a password, 2FA, or both;
all paths use `auth/adminRecovery.ts`. The old `auth:reset`/`resetAdminMfa.js`
entry points were removed from 1.8.3 by explicit project-owner decision.
Session revocation centrally deletes pending native authorizations as well as
login challenges. Interactive password entry uses readline with a muted output
stream and history disabled; generated passwords are displayed only after a
successful commit, never through the audit logger.
Visible questions must pass their label to `readline.question()` itself:
writing a label separately and asking an empty question lets readline's redraw
erase it. Only hidden questions write their label directly while muting redraws.

Drizzle's `DrizzleQueryError.message` includes SQL and bound parameters, which
can include password hashes. Operator-facing recovery errors should expose
useful underlying database cause messages/codes without dumping the query,
parameters, or connection credentials. Do not assume an arbitrary ORM error's
`message` is safe just because the underlying driver is `pg`.

### Password Storage and Signing Key

Admin passwords are Argon2id through Node's built-in `crypto.argon2`
(`auth/passwordHash.ts`): m = 64 MiB, t = 3, p = 1, a 16-byte salt per password
and a 32-byte tag, stored as a PHC string. The parser accepts exactly three
formats, each with one fixed cost profile, so a stored value can never request
arbitrary memory or CPU:

- direct: `$argon2id$v=19$m=65536,t=3,p=1$…`;
- wrapped: `$picr-pbkdf2-argon2id$…`, Argon2id over the pre-1.8 PBKDF2 hex digest;
- raw legacy: 128 lowercase hex characters (PBKDF2-HMAC-SHA512, 1,000
  iterations), present only until the boot step wraps it.

Rules that are easy to break:

- **Every hash operation goes through `runPasswordTask`** (`auth/passwordLimiter.ts`):
  concurrency 1, at most 8 waiting, a 10 s maximum wait. Overflow throws
  `PasswordBusyError`; REST maps it to `503 {"error":"busy"}` with
  `Retry-After`, GraphQL to `PASSWORD_HASH_BUSY`. Busy is never counted as a
  failed login. Pass the request's disconnect signal so a disconnected client's
  queued work is dropped: REST handlers receive it from the route wrapper and
  GraphQL resolvers read `context.signal` (both from
  `helpers/disconnectSignal.ts`).
  Register disconnect tracking before asynchronous context/authentication
  lookups, and handle an already-destroyed response: a `close` event that fired
  before listener registration will not fire again.
- **Never hash inside a transaction or while holding `lockAdmin`.** Verify
  against a snapshot first, then recheck `credentialsUnchanged()` (hash and
  `authVersion`) on the locked row and fail with `invalid_credentials` if it
  moved.
- **Unknown and ineligible accounts still pay the cost:** `verifyPassword()`
  checks missing, malformed and unverifiable records against a dummy record.
- **Writes to `Users` name their columns.** Never `.set(previouslyReadRow)` or
  `.set({ ...previouslyReadRow })`: a stale `hashedPassword` or `authVersion`
  would undo a concurrent password change, rehash or session revocation.
  `editUser` edits public links only and refuses admin rows.
- **Rehashing** (`scheduleRehash`) runs after the password step succeeds, even
  when the response is `second_factor_required` or `enrollment_required`,
  because `completeSecondFactor()` never receives the password. It is a
  compare-and-set on the verified hash, so a concurrent change always wins. The
  plaintext lives only in that pending job, never in an MFA challenge.
- Passwords are hashed exactly as received (UTF-8): no trimming, normalization
  or truncation, and at most 1,024 characters (`maxPasswordLength`), checked
  before queueing.
- The default-password warning (`boot/envPassword.ts`) verifies each eligible
  account in turn after the server is listening; salted hashes cannot be
  matched in SQL.

`ServerOptions.tokenSecret` is now **only** the salt for legacy and wrapped
hashes (`picrConfig.legacyPasswordSalt`) and signs nothing. Keep it, the
wrapped verifier and raw-legacy wrapping until a separately designed migration
or an explicit account-reset policy makes removal safe: accounts that never sign
in keep wrapped hashes indefinitely, and a major version alone does not convert
them. Installs before 0.7.11 never stored it, so boot adopts the `TOKEN_SECRET`
env value as that salt when legacy hashes exist and none is stored. Otherwise
`TOKEN_SECRET` is ignored with a warning on every start.

Decision (December 2026): the migration must not force administrators to reset
their passwords. Signing every administrator out once is acceptable.

The access-token signing key (`auth/accessTokenKey.ts`) is random per process
and never persisted, so a database dump cannot mint sessions. A restart makes
every access token invalid and clients refresh. This, like the in-memory
limiters, assumes PICR runs as a single process.

`boot/migratePasswordStorage.ts` runs inside `dbMigrate`, before the server
listens: it raises `minimumPicrVersion` to `PASSWORD_FORMAT_VERSION` (1.8.0),
then wraps raw legacy hashes, hashing outside any transaction and committing all
rows in one transaction with a compare-and-set per row. The floor is raised only
when the running version is at least that constant. Development, CI and
`commit-*` builds report the previous release until `npm run release` bumps
`package.json`, and a floor above the running version would stop them booting.
They skip it, which leaves a downgrade hazard on testing builds only.

### JWT Flow

Access JWTs expire after 15 minutes and identify a database session plus an
account authentication version. They never contain the password hash. The web
refreshes through a rotating HttpOnly cookie, with 28-day inactivity expiry;
password and factor changes invalidate previous sessions. Pre-upgrade JWTs require
fresh login after upgrade. Older mobile apps must be updated because GraphQL
password login and long-lived compatibility tokens are no longer accepted. See `docs/development/admin-authentication.md`.

### Auth Methods

1. **JWT** (Admin users): `PICR-Authorization: Bearer <token>` on
   `/admin/graphql` only
2. **UUID** (Link users): `uuid: <uuid>` header on `/graphql` only

Each endpoint has exactly one kind of principal (#150): the admin context never
resolves a UUID, and the public context never reads a JWT. GraphQL context
records the effective principal and, on `/graphql`, any structured public-link
attempt. Rejected
UUID attempts retain their internal reason so permissions do not infer auth
provenance from raw header presence. `publicLinkInfo` must consume this
request-level result rather than querying the link user independently.

Keep the required `publicLinkInfo(uuid:)` argument while URQL/Graphcache keys
the root query by its arguments. The web client sends the same UUID in the
header and argument: the header drives authentication, while the argument gives
the cached root field per-link identity and makes route changes reexecute. The
resolver may use the consolidated lookup service for argument-only 1.x callers,
but must not duplicate the normal header lookup.

Only public-safe link states cross the GraphQL boundary. Missing, disabled,
deleted, and wrong-user-type rows all map to `UNAVAILABLE`; `EXPIRED` is
deliberately distinct so a link holder gets an actionable message.
`COMING_SOON` is a preview outcome after any passcode check, but it must not
create a public-link principal. The preview query may return the gallery name,
safe branding, estimate, and message; folder, file, search, review, and download
resolvers must continue to require an authenticated principal. An unset legacy
publication state behaves as published, and the migration backfills existing
links to `published`.
Do not expose `heroImageForFolder` through the Coming Soon preview as an
implicit teaser image. That helper automatically chooses and persists a hero
from the folder or its subfolders when none is selected, so its result is not
evidence that the photographer approved that photo for pre-publication display.
Keep the status classifier in `auth/publicLinkAuth.ts` pure; database and folder
lookup belong in `auth/publicLinkAttempt.ts`. This makes rejection precedence
directly testable without mocking Drizzle or database modules.

---

## Media Processing Pipeline

```mermaid
flowchart LR
    subgraph Detection
        CHOK[Chokidar Watcher]
        QUEUE[File Queue]
    end

    subgraph Processing
        META[Metadata Extraction]
        THUMB[Thumbnail Generation]
        HASH[Hash Generation]
    end

    subgraph Output
        DB[(Database)]
        CACHE[(Cache/Thumbnails)]
    end

    CHOK -->|file event| QUEUE
    QUEUE --> META
    META --> HASH
    META --> THUMB
    HASH --> DB
    THUMB --> CACHE
```

### File Watcher

See `docs/development/media-scanning.md` for the full scanning model and the
contracts between watcher, on-view, scheduled, and manual scans.

- Uses `chokidar` for cross-platform file watching
- Supports `FILE_WATCHER=native|polling|off`; legacy `USE_POLLING=true`
  still maps to polling mode for existing installs
- `ON_VIEW_SCAN` is stale-while-revalidate: the `folder` query records viewed
  folder IDs on `PicrRequestContext.scanFolderIds`, and the Express GraphQL
  wrapper drains them from `res.on('finish')`. Do not run filesystem scans
  inline in resolvers; gallery responses must return from the DB/cache first.
- `scanFolder()` serializes by actual `folderId`. Keep this below the caller
  layer: parent-folder on-view scans can recurse into pending child folders, and
  frontend polling can request a direct scan of that same child at the same time.
- `addFolder()` serializes creation/reactivation per relative folder path.
  `addFile()` can call it while resolving a missing parent folder, so do not rely
  only on scan-folder or file-queue serialization to prevent duplicate folder
  rows.
- `addFile()` queues thumbnail generation only after the `Files` row has been
  persisted with `exists=true` and the current `fileHash`. Do not move that
  enqueue earlier: thumbnail workers resolve rows through `dbFileForId()`, which
  filters to active rows and uses the persisted hash for cache paths.
  Thumbnail-generation failures must stay isolated from row persistence; they
  should not downgrade an image to a generic file or prevent a video row from
  receiving its latest hash/existence flags.
- Image thumbnail generation is single-flight by `file.id`, `fileHash`, and
  size. Keep request-time cache-miss generation and queue-worker generation
  joined on the same promise; duplicate writes waste the thumbnail worker pool
  even though `atomicWrite()` prevents partial-file corruption.
- `fileQueue` runs only adjacent `generateThumbnails` items concurrently, using
  `picrConfig.thumbnailWorkerCount`. Filesystem mutation actions (`add`,
  `unlink`, `renameDir`, etc.) remain serial and must not be batched across.
- `UV_THREADPOOL_SIZE` must be set before Node starts. The Docker image sets it
  with `ENV`; assigning `process.env.UV_THREADPOOL_SIZE` inside app code is too
  late once any import has touched libuv/Sharp.
- Recursive scanner calls carry a visited-folder set. If corrupt `parentId`
  data creates a folder cycle, skip the repeated folder and log a warning;
  waiting on the per-folder lock from the same scan stack would deadlock.
- `SCHEDULED_SCAN_HOURS` runs an in-process whole-library reconcile backstop.
  It skips overlapping ticks and queues thumbnail generation only when the
  scheduled run's new-file count is within `SCHEDULED_SCAN_THUMB_LIMIT`.
- Ignores: `.` files, `@eaDir`, `desktop.ini`, `Thumbs.db`
- Detects renames via `renameTracker`

PICR Ping registers authenticated inbound integration routes under `/api` only
when their env-backed credential is configured. Keep the JSON `/api` 404 guard
before the frontend catch-all: otherwise an unsupported integration request is
answered with the SPA HTML and looks successful to the caller. Authentication
for Ping must run before its route-local JSON parser, so an unauthenticated
client cannot make PICR parse a large request body.

Ping hints go through `pingScanCoordinator.ts`, not through watcher events. The
coordinator discovery-scans with removals disabled until the whole active batch
settles, then runs one cleanup pass. Thumbnail selection is scoped by the actual
scan-root path rather than the hinted path because an ancestor scan can discover
multiple new siblings. Recursive reconcile jobs retain their requested scope so
resolution through a missing ancestor cannot expand into unrelated siblings.
Unavailable scan roots are incomplete coverage: retry and degrade them rather
than recording a successful reconcile that could suppress a later startup
repair. A skipped individual entry is different: `unreadableNames` already
protects its row from cleanup, so keep `skippedEntries` diagnostic and let the
rest of the tree complete. Ping retry backoff is request-local; fresh hints must
run immediately rather than joining or waiting behind a degraded retry cycle.

On-view scans are metadata-first and enqueue touched thumbnails as priority
work after each pass. They perform at most one delayed settle retry. Keep the
per-folder in-flight lock around both passes and the delay so concurrent views
cannot start a duplicate operation. Large on-view priority batches make the
queue's accepted linear priority insertion and normal-work delay easier to
reach; change the queue structure only with profiling evidence.

Logical scan orchestrators must wrap their complete lifecycle in
`withMediaScanActivity()`, including resolution, settle delays, and cleanup. The
current boundaries are `scanFolderTree()`, the full Ping coordinator cycle, and
the complete on-view operation. New orchestrators must opt in at the same level;
do not expose individual low-level `scanFolder()` calls as UI tasks. Keep the
wrapper API `try`/`finally`-owned rather than adding manually paired
start/finish calls. Activity age is tracked per operation so overlapping fast
probes cannot collectively trip the UI threshold.

### Thumbnail Sizes

New image/video poster thumbnails use immutable variant tokens from
`shared/thumbnailVariants.ts`, for example `v1-1000j80`. The token encodes cache
version, long-edge width, JPEG format, and JPEG quality, so it is safe for
long-lived HTTP caching and settings/history confusion does not leak into the
filename. Keep generation allowlisted to the current published ladder; do not
turn route tokens into arbitrary width/quality generation.
`THUMBNAIL_VARIANT_CACHE_VERSION` is part of that contract. Bump it whenever an
image thumbnail encoder change can make the same source hash, width, format, and
quality produce different thumbnail bytes: resize options, orientation handling,
colour/ICC policy, JPEG/WebP encoder options, sharpening, or any other pixel or
encoding transform. Do not bump it for queue/concurrency changes, frontend
`srcset` selection, or adding a new width; those do not change the bytes for an
existing token.
The final `:filename` segment of `/image/:id/:size/:hash/:filename` is
decorative for token routes just like legacy routes; use the token's format
letter/registry entry, not the decorative filename extension, to choose the
cache file, MIME type, and encoder path. Explicit `.avif` legacy thumbnail
requests still return 404 while AVIF is not generated. New thumbnail formats
must be added through the shared format registry and benchmarked before they are
enabled.
Every producer of an image route must encode that final filename with
`encodeURIComponent`. Raw spaces and URL delimiters are unsafe in clients, and
backend-produced URLs can be interpolated into HTML metadata or notifications.
Rich-link template fields must go through `renderEscapedHtmlTemplate`; never
interpolate folder names, summaries, request URLs, or media URLs directly into
`index.html`. The renderer escapes text/attribute delimiters and performs one
placeholder pass so field values cannot introduce another substitution.

The legacy `sm`/`md`/`lg` routes remain as compatibility aliases. They may serve
old cache files when present, but missing legacy entries should resolve to the
current token ladder rather than creating new tier-named files. `raw` remains the
original file and `scrub` remains the video scrub sprite; neither belongs in the
shared thumbnail variant ladder.
Do not add new frontend, app, notification, or metadata producers of legacy
thumbnail URLs; new callers should choose a thumbnail variant token by required
pixel width. Keep the legacy route warning low-noise so production logs can
prove whether old external links or cached clients still hit it before the 2.0
route removal.

Changing `thumbnailJpegQuality` creates a new reachable token set. Old
same-width variants at the previous quality are intentionally not generated on
demand for request-surface safety, so thumbnail cleanup must sweep stale-quality
token variants as well as legacy `sm`/`md`/`lg` files.

Folder thumbnail completion must use the directory index from
`createThumbnailVariantIndex()`. Do not check each expected artifact with
`existsSync()` or `stat()` in a resolver path; root-level admin folders can mean
hundreds of thousands of cache artifacts, and synchronous per-artifact probes
block the server event loop.

Legacy thumbnail dimension columns remain on `ServerOptions` for upgrade
compatibility, but they are no longer published through GraphQL and application
thumbnail sizing is controlled by the shared variant registry. JPEG quality
remains configurable and is encoded into the token. Do not reintroduce
per-install ladder tuning without also revisiting URL/cache invalidation and
frontend `srcset` selection.

### Image Processing

```typescript
// Uses sharp library
// Generates JPEG with the ServerOptions quality setting
// Creates blurhash for placeholder
```

- RAW, PSD/PSB, HEIC/HEIF, and JPEG XL support is capability-gated at boot by
  `checkOptionalMediaTools()`. Unsupported decoded formats must remain
  `FileType.File` so they stay downloadable without broken image previews.
- Keep shared format groups and predicates consistent when adding a decoder.
  `fileTypeFor()` classifies ingestion. Never use its expected type alone to
  invalidate the scanner's matching-hash shortcut: failed images are stored as
  generic files, and that would retry them on every scan. `mediaDecodeState`
  persists a generation per optional decoder in ServerOptions, advancing only
  when availability changes from false to true. `Files.imageDecodeAttempt`
  records the last attempted capability/generation alongside the classification
  and hash, including failures. `needsImagePromotion()` permits one attempt per
  generation, resumes unfinished work after restart, and never downgrades an
  existing image just because a decoder disappeared. Apply the same gate in
  watcher ingestion and scanning. Normal source changes still trigger processing.
  The ingestion unit suite partially mocks `@shared/imageFormats.js` so real
  extension classifiers remain exercised; overriding the whole module made new
  format imports break unrelated ingestion tests. Regenerate GraphQL outputs
  when the capability schema changes, and include new fields in the web server
  query and capability badges.
- `ensureDecodedImage()` is the only backend path that shells out to optional
  image decoders. It returns the original path for sharp-readable formats and a
  validated cached intermediate in `cache/thumbs/<relativePath>/` for decoded
  formats. JPEG XL writes an uncompressed, full-precision temporary PNG with
  ImageMagick, reads it with Sharp, explicitly converts its ICC profile to sRGB,
  then caches an 8-bit PNG with fast compression (`decoded-jxl-v2`). Do not force `-depth 8`
  before ICC conversion or rely on `toColorspace` alone for 16-bit P3 inputs.
  Other decoders retain their existing JPEG cache keys. Temporary filenames must
  preserve the target extension because ImageMagick chooses its output encoder
  from that extension. File-backed input avoids Sharp buffering an entire
  encoded PNG stream in Node; it still needs native processing memory and
  transient disk space. Remove both temporary PNGs on failure and publish only
  the validated output. Test the cached PNG's depth directly: final JPEG depth
  cannot prove that the intermediate is 8-bit.
  ImageMagick stores PNG XMP in hex-encoded text profiles rather than the field
  Sharp exposes as `metadata.xmp`. libvips can shorten their keyword to `Raw`
  when re-encoding. `imageXmp()` validates the profile name, declared byte count,
  and hex data before recovering it. Ratings may be RDF attributes or child
  elements, and packets can contain several descriptions; `imageRating()`
  handles both representations. Verify ratings through PICR's reader, not only
  ExifTool; the latter recognizes profiles that Sharp does not.
  External decoder calls must use argument arrays, timeouts, temp files, and
  sharp metadata validation before rename.
- Existing decoded cache hits are trusted by existence, like generated
  thumbnails. New decoded intermediates must be validated before the atomic
  rename into the cache.
- Decoder failures are memoized in `ensureDecodedImage.ts` by file ID, content
  hash, and decoder for the lifetime of the process. Fixing a source file's
  permissions can make a fresh ExifTool invocation succeed while PICR still
  rejects the same decode key. Restart PICR to clear that in-memory cache.
  Generic-file promotion attempts are also remembered in the database: restarting
  and rescanning with unchanged capabilities does not retry an unchanged failed
  file. After repairing a source or its permissions, updating that file's mtime
  and rescanning permits another attempt without changing its bytes. A persisted
  decoder availability loss/recovery also permits one new attempt. Do not diagnose this persistence
  as proof that the permission repair failed. For NAS source-read problems,
  compare effective reads as the container's normal user before/after a targeted
  NAS permission/ACL repair; mode bits alone do not establish effective ACL access.
- RAW embedded previews may omit the source file's EXIF Orientation tag. Copy
  only that tag from the RAW into the temporary JPEG, validate the preview, then
  promote it without modifying the original RAW. Preview extraction tries
  `JpgFromRaw`, `PreviewImage`, and `ThumbnailImage` in that order. RAW decoded
  intermediates use the `decoded-raw-v2` cache variant so upgrades do not trust
  unversioned previews created before orientation propagation was added.
- `addFile()` uses a `typeChanged` gate so existing files reclassify during the
  normal boot scan when optional decoder capabilities appear. Do not bulk-clear
  `fileHash` to force this.
- Image thumbnail generation decodes each source once, auto-orients pixels with
  Sharp `.rotate()`, converts to sRGB, strips EXIF/XMP, and writes a web-friendly
  sRGB ICC profile. Do not reintroduce per-size source opens or metadata-carried
  orientation without re-benchmarking and revisiting stored source dimensions.
- Image blurhash generation first tries an embedded EXIF IFD1 JPEG preview and
  falls back to the full image when the preview is absent, corrupt, non-JPEG,
  has a mismatched aspect ratio, or comes from a source with a rotating EXIF
  orientation. EXIF thumbnail offsets are relative to the TIFF header inside
  Sharp's `Exif\0\0` buffer, so production parsing adds the 6-byte EXIF prefix
  before slicing preview bytes. Any preview optimization must keep a
  full-decode fallback because Lightroom/camera previews can be missing or stale.
- Blurhashes auto-orient so the placeholder matches the pre-rotated thumbnail and
  the oriented `imageRatio` it is drawn into. An extracted IFD1 preview is a bare
  JPEG stream carrying no EXIF of its own, so `.rotate()` cannot orient it — that
  is why rotated sources are refused a preview rather than rotated after
  extraction. Adding `.rotate()` without that refusal makes the stored hash
  depend on whether a preview happened to exist, which is worse than not
  rotating at all. Committed fixtures are all orientation 1, so a rotated
  fixture is needed to cover this end to end.
- Legacy pre-v2 video montage cache directories can contain non-PICR metadata
  directories from NAS filesystems (for example Synology `@eaDir`). New video
  thumbnails are versioned files, but cleanup/rename code still sees old
  directories during transition and must handle nested directories rather than
  assuming flat image files.
- Image thumbnail writes must retain unique same-directory temporary files and
  atomic rename promotion. Metadata-first scans let the HTTP request path and
  background queue encode the same cache artifact concurrently; duplicate CPU
  work is acceptable, but a partially written JPEG/AVIF must never be visible.

### Video Processing

```typescript
// Uses backend/media/ffmpeg.ts with explicit ffmpeg/ffprobe argument arrays
// Extracts 10 candidate frames away from the exact start/end
// Picks a poster frame, writes versioned sm/md/lg poster files, and writes a scrub sprite
// Stores video imageRatio + blurHash for poster placeholders and folder heroes
// Uses a single-flight queue to prevent duplicate concurrent generation per video
// Writes poster/scrub cache artifacts atomically via temp-file rename promotion
```

- Video poster files are named
  `<name>-v${VIDEO_THUMBNAIL_CACHE_VERSION}-<size>-<hash>.jpg`. The scrub sprite is JPEG-only:
  `<name>-v${VIDEO_THUMBNAIL_CACHE_VERSION}-scrub-<hash>.jpg`.
- Client poster URLs use the normal `/image/:id/:size/:hash/poster.jpg` path
  for `sm`/`md`/`lg`. The scrub sprite is served by the backend-local
  `/image/:id/scrub/:hash/scrub.jpg` token; do not add `scrub` to shared
  `ThumbnailSize`/`allSizes`.
- New video thumbnail generation does not write legacy
  `<name>-md-<hash>.<ext>/joined.jpg` montage directories. Rename/delete cleanup
  still includes those pre-v2 directories as transitional variants, and they can
  be manually deleted from the cache; posters regenerate lazily on first
  request.
- `Files.blurHash` is nullable in the database and GraphQL schema. Existing rows
  can lack placeholders, and videos receive blur hashes lazily from generated
  poster frames.

---

## Notifications

```mermaid
flowchart TB
    TRIGGER[Mutation Trigger]
    FIND[Find Affected Users]

    subgraph Delivery
        NTFY[Ntfy.sh]
        EXPO[Expo Push]
    end

    TRIGGER --> FIND
    FIND --> NTFY
    FIND --> EXPO
```

### Notification Types

- `viewed` - Gallery opened
- `downloaded` - File downloaded
- `rated` - File rated
- `flagged` - File flagged
- `commented` - Comment added

### Ntfy Integration

```typescript
// User has ntfy field with topic URL
// HTTP POST with headers: Title, Tags, Click, Email
```

- Node's Fetch implementation only accepts ByteString HTTP header values. Encode
  non-ASCII ntfy header values as RFC 2047 UTF-8 encoded words; keep UTF-8
  notification messages in the request body.
- Ntfy delivery is best-effort. Log request and non-success response failures
  without including the topic URL, and do not fail the originating gallery
  action.

### Expo Push

The backend uses `expo-server-sdk` 8 with Node's native `fetch`. It requires
Node 22.12+ and ESM; PICR's pinned Node 24 runtime and NodeNext backend satisfy
both. Do not restore the removed `useFcmV1` option or pass a Node HTTP Agent as
`httpAgent` (the SDK now expects a fetch dispatcher). Push access tokens remain
optional unless push security is enabled for the Expo project.

Transport compatibility tests should exercise the real SDK with a mocked global
`fetch`, so they cover message serialization, tickets, receipts, and request
errors without contacting Expo or sending real notifications. Keep receipt
requests inside their error handler: the delayed callback must log transport
failures rather than create an unhandled rejection.

```typescript
// User devices have notificationToken
// Deep links: https:// → picr:// for app routing
// Auto-disables invalid tokens
```

---

## Express Routes

| Route                                  | Handler          | Purpose                 |
| -------------------------------------- | ---------------- | ----------------------- |
| `GET, POST /admin/graphql`             | `adminGqlServer` | Admin GraphQL API       |
| `GET, POST /graphql`                   | `gqlServer`      | Share-link GraphQL API  |
| `GET /image/:id/:size/:hash/:filename` | `imageRequest`   | Serve images/thumbnails |
| `GET /zip/:folderId/:hash/:filename`   | `zipRequest`     | Serve ZIP downloads     |
| `GET /*`                               | `picrTemplate`   | SPA with OpenGraph meta |

Authenticated inbound integrations use the `/api` namespace and return JSON
errors. When an integration is disabled, do not register its route. Keep a
`router.use('/api', ...)` JSON `404` guard before the unconditional
`picrTemplate` SPA fallback; without it, an unknown `POST /api/*` can return the
frontend HTML with status `200` and look like a successful integration call.

The global `compression` middleware is registered before every route so
compressible frontend assets, HTML, and API responses negotiate Brotli/gzip
without special handling in each route. It uses MIME-based filtering, so JPEG,
AVIF, video, and ZIP responses are not recompressed. Keep compression ahead of
`express.static` and `picrTemplate`; moving it below either silently restores
uncompressed frontend payloads.

### Image Request Flow

1. Validate file exists and hash matches
2. Check if thumbnail exists
3. Generate on-demand if missing
4. Return JPEG thumbnail/poster

Legacy thumbnail/poster responses use a one-hour `Cache-Control` TTL with
revalidation because old cache files can change bytes without changing the URL.
Token thumbnail/poster responses use a 24-hour TTL; their URL encodes width and
quality, but keeping the TTL finite avoids sticky client failures if server-side
generation policy changes. Raw originals remain content-addressed by `fileHash`
and can keep long immutable caching.

Treat library files as untrusted content even though they are served from
PICR's origin. `securityHeaders` sets `nosniff`, `X-Frame-Options: DENY`, and
`frame-ancestors 'none'` on every response, and `sendCachedFile` replaces the CSP
on every `/image` response with `sandbox; frame-ancestors 'none'`. Without the
sandbox, an `.svg` or `.html` original opened as a top-level page would run
script as PICR and could call `/admin/api/auth/refresh` with the admin cookie. Raw
`File` rows are also sent with `Content-Disposition: attachment`; displayable
originals (images including SVG, and video) stay inline because the lightbox and
players embed them, and embedding ignores the response CSP. Do not route media
around `sendCachedFile` without keeping these headers.

### ZIP Generation

1. GraphQL mutation triggers `addToZipQueue`
2. Archives folder contents (STORE, no compression, ZIP64), one job at a time
3. Writes a unique `.partial` file, closes the output, then atomically renames
   it to `cache/zip/v2/[folderId]/[hash].zip`
4. The requesting client polls `tasks(folderId, downloadId)`, then downloads
   `/zip/:folderId/:hash/:filename`

The download ID in that URL is the only thing needed to fetch a ZIP, the same
model as `/image/:id/raw/:hash`. The general `tasks` list therefore never
contains ZIPs: proof-only visitors can read it. The route supports range
requests so large galleries resume after a dropped connection; keep it a plain,
repeatable GET. Requiring sign-in for media URLs would have to cover `/image`
and `/zip` together to have any effect.

`generateZip(fileIds)` archives chosen files from one folder and rejects the
whole request if any file is missing or in another folder. Its ID (`s-` + HMAC of
requester, folder and files) is unguessable but stable, so repeated requests
reuse one archive. These live in `cache/zip/selections` and are deleted after 30
minutes without use; see `helpers/selectedZips.ts`. The file's modification time
is the last-use record, so cleanup also covers files left by a restart.
The accepted tradeoff is that an interrupted selection may restart from the
beginning, because clients that send `If-Range` see a newer file.
Whole-folder ZIPs in `v2` are a long-lived cache and are not cleaned up.

Finished ZIPs are removed from the queue; the archive's existence is what marks
them complete.

Gallery ZIPs deliberately use `store: true`: PICR primarily delivers already
compressed photo/video media, so ZIP assembly should not spend CPU on deflate.
Keep originals byte-for-byte intact. Existing completed ZIPs remain reusable;
changing compression does not require invalidating otherwise valid archives.
Archiver 7 also processes entries within an archive sequentially (its entry
queue concurrency is one). Allowing more CPU cores does not enable parallel
deflate for a single gallery; keep CPU-affinity benchmark results distinct from
tests of multiple concurrent archives or filesystem throughput.
The real-CR3 compression/core benchmark and its full results are documented in
[`docs/development/testing.md`](../docs/development/testing.md#zip-compression-benchmark).

ZIP warnings (including a missing source file) fail delivery rather than silently
omitting files. The queue catches background failures, logs the folder/hash and
underlying error, exposes a safe `Task.errorCode`, and allows retrying the same
gallery. Never mark a ZIP complete on Archiver's `finalize()` alone: its promise
does not guarantee that the destination stream has finished writing. The v2 cache
namespace deliberately avoids reusing legacy archives that may be truncated.
The folder-content hash includes the ZIP cache version so browser/proxy caches
also receive a new download URL after this change.
Legacy archives and crash-left whole-folder `.partial` files are not
automatically removed.

Original `/image/:id/raw/...` downloads also support generic `File` rows. RAW
preview decode failures can downgrade an item to `File`; this must not prevent
delivery of the original. Preview requests still reject generic files.

---

## Configuration

All env vars validated with Zod. See `.env.example` for full documentation.

When changing `backend/config/*`, Docker `ARG`/`ENV` wiring, or startup code that reads env vars:

- Validate both shapes of "optional" env vars: truly unset and present-but-empty (`''`).
- Remember that Docker can turn missing build args into empty env strings when they are forwarded through `ENV`.
- Do not stop at lint/typecheck. Rebuild the compiled backend and run `npm run test:api` so the Dockerized runtime path is exercised.

### Required Variables

| Variable       | Description                  |
| -------------- | ---------------------------- |
| `DATABASE_URL` | PostgreSQL connection string |
| `BASE_URL`     | Server URL ending with `/`   |

### Optional Variables

| Variable               | Default      | Description                                     |
| ---------------------- | ------------ | ----------------------------------------------- |
| `NODE_ENV`             | `production` | Environment mode                                |
| `PORT`                 | `6900`       | Server port                                     |
| `FILE_WATCHER`         | `native`     | `native`, `polling`, or `off` media detection   |
| `USE_POLLING`          | `false`      | File watcher polling mode                       |
| `POLLING_SECONDS`      | `20`         | Polling interval in real seconds                |
| `POLLING_INTERVAL`     | unset        | Legacy 100ms polling units, converted `/10`     |
| `ON_VIEW_SCAN`         | `off`        | Demand-driven scan mode for viewed folders      |
| `SCHEDULED_SCAN_HOURS` | `0`          | Whole-library reconcile interval, `0` disables  |
| `DEBUG_SQL`            | `false`      | Log Drizzle queries                             |
| `CONSOLE_LOGGING`      | `false`      | Winston console output                          |
| `DISABLE_ACCESS_LOGS`  | `false`      | Skip AccessLog rows + folder-view notifications |

---

## Logging

Uses Winston with file destinations:

- `cache/error.log` - Errors only
- `cache/info.log` - All info+ messages

```typescript
import { logger, log } from './logger.js';

logger.info('Processing file', { filename, folderId });
logger.error('Failed to process', { error: err.message });

// Use this for startup/boot messages that must appear in Docker/container logs
log('info', 'Server started', true);
```

### Logging Policy

- Do not add new `console.*` calls in backend runtime code.
- Use `logger.*` for normal operational and error logging.
- Use `log(level, message, true)` for boot/startup/migration messages that must be visible in terminal output (`docker logs`).
- For temporary developer traces while debugging, prefer commented-out logs or `log('debug', ...)` and remove before merging.

---

## Validation Commands

Before changing backend dependencies, check `node --version` and `npm --version`
in the same shell that will run the install. A fresh subsystem shell can select
a different Node version from an earlier repository-root shell; explicitly
select the root `.nvmrc` version before installing or regenerating a lockfile.

Run these after backend changes:

```bash
cd backend && npm run lint
cd backend && npx tsc --noEmit
cd backend && npm run build
```

If the change affects config/env parsing, Docker runtime behavior, boot/startup, or compiled `dist` behavior, also run:

```bash
npm run test:api
```

Also run repo-wide formatting checks:

```bash
npm run format:check
```

For test validation, ask the user to run:

```bash
npm run workflow
```

---

## Troubleshooting

### `npm run gql` fails while loading the schema

Codegen does not use the live server. Read the exporter error from the first
`gql:schema` phase: it imports and validates `backend/graphql/schema.ts` using
the backend package's tsconfig and dependencies. Fix that schema/import error,
then rerun the root `npm run gql` wrapper. Do not start a server to work around
it or run `graphql-codegen` directly against a possibly stale `.scratch`
snapshot.

### File watcher not detecting changes

1. Check `FILE_WATCHER=polling` is set for Docker/NAS setups where native
   watching is unreliable (`USE_POLLING=true` is still accepted as a legacy
   alias)
2. Increase `POLLING_SECONDS` if system is slow (`POLLING_INTERVAL` is still
   accepted as a legacy alias and converted from old 100ms units)
3. Check file permissions on media directory

### Thumbnails not generating

1. Check FFmpeg is installed (`ffmpeg -version`)
2. Check cache directory is writable
3. Check logs in `cache/error.log`

### Database migration issues

PICR runs committed migrations automatically when backend boots (`schemaMigration.ts`).

When debugging migration issues manually:

```bash
cd backend
npm run dk -- migrate   # Same migration chain with verbose CLI output
```

### Auth errors in GraphQL

1. Check the 15-minute JWT and 28-day refresh session have not expired
2. Check the account authentication version, session revocation, and 2FA policy
3. For Link users, check UUID header is being sent
4. Check user is enabled (`enabled: true`)

For auth SQL queries that may return no rows, use `rows.at(0)` rather than array
destructuring. This repo does not enable `noUncheckedIndexedAccess`, so `[row]`
is inferred as always present and the type-aware linter incorrectly rejects the
necessary missing-row guard. Keep the guard and fix the inferred type.

Admin auth policy reads inside a transaction must use its executor: pass `tx`
to `getServerOptions` and `sessionAllowed`. Acquiring another pooled connection
while every concurrent transaction holds one can exhaust the pool. Used refresh
hashes are retained for 28 days, independent of rolling session expiry.
