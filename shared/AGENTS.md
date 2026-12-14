# Shared Module Development Guide

GraphQL Codegen's client preset emits `/* eslint-disable */` in generated files,
including the barrel in `gql/index.ts`. The generated-directory ESLint override
allows unused disable comments; keep that exception scoped to `gql/**/*.ts`
and regenerate with `npm run gql` instead of stripping generated headers.

Code shared between `frontend` (React web) and `app` (React Native). Contains GraphQL operations, utilities, and types.

Originally everything was in `frontend`. Now that we have an `app` that is very similar (IE: client for the backend) we move stuff that is shared between both to `/shared`

EG: actual UI is different (web uses Mantine UI, app uses React Native components), but the business logic, queries etc are shared.

## What This Module Does

```mermaid
flowchart LR
    subgraph shared["shared/"]
        Q[GraphQL Queries]
        M[GraphQL Mutations]
        T[Generated Types]
        U[Utilities]
        A[Jotai Atoms]
    end

    subgraph consumers["Consumers"]
        FE[Frontend]
        APP[App]
    end

    shared --> FE
    shared --> APP
```

## Directory Structure

```
shared/
├── gql/                    # Generated GraphQL types (DO NOT EDIT)
│   ├── graphql.ts          # All generated types
│   └── gql.ts              # TypedDocumentNode helpers
├── urql/
│   ├── queries/            # GraphQL query definitions
│   ├── mutations/          # GraphQL mutation definitions
│   ├── fragments/          # Reusable fragments
│   ├── urqlClient.tsx      # URQL client factory
│   ├── urqlCacheExchange.ts # Cache configuration
│   └── graphql.schema.json # Schema for cache validation
├── branding/               # Branding system constants and types
│   ├── galleryPresets.ts   # Thumbnail size/spacing/radius/font-size presets + defaults
│   ├── socialLinkTypes.ts  # SocialLink type, SOCIAL_LINK_TYPES list, detectSocialLinkType()
│   └── fontRegistry.ts     # HeadingFontKey enum mapping and normalization helpers
├── files/                  # File/folder utilities
│   ├── sortFiles.ts        # ViewFolder types, sortFolderContents, isBannerImage/isHeroImage flags
│   └── folderContentsViewModel.ts  # FolderContentsItem, folderContentsItems()
├── search/                 # Search utilities
├── i18n/                   # Locale resolution, catalogs, and Intl helpers
├── validation/             # Input validation
├── hooks/                  # Shared React hooks
├── helpers/                # General utilities
├── prettyBytes.ts          # File size formatting
├── prettyDate.ts           # Date formatting
└── package.json
```

## What CAN and CANNOT Be Shared

### Safe to Share

| Type               | Examples                      | Why Safe              |
| ------------------ | ----------------------------- | --------------------- |
| GraphQL operations | Queries, mutations, fragments | Plain strings + types |
| Generated types    | `File`, `Folder`, `User`      | Pure TypeScript       |
| Pure functions     | `prettyBytes`, `sortFiles`    | No React dependencies |
| Jotai atoms        | `filterOptions`               | Framework-agnostic    |
| Constants          | `thumbnailDimensions`         | Plain values          |
| Format helpers     | `imageFormats`                | Pure extension checks |
| Validation         | `validateFolderName`          | Pure functions        |

### NOT Safe to Share

| Type                   | Why Not                     | Workaround            |
| ---------------------- | --------------------------- | --------------------- |
| URQL hooks             | Different instances per app | Use hooks in consumer |
| React components       | Web vs Native components    | Duplicate or abstract |
| Platform-specific code | iOS/Android/Web differences | Keep in consumer      |

### The Core Constraint

```
Frontend: React 19.1 + URQL 4.2
App:      React 19.1 + URQL 4.2
Shared:   React 19.0 (exact) + URQL peer dependency
```

Different URQL instances cause hook errors. The solution: define operations in shared, use hooks in consumers.

`shared/urql/urqlClient.tsx` also imports GraphQL runtime values. Keep `graphql`
declared as both a peer dependency (the consumer provides the runtime instance)
and a dev dependency (standalone shared lint/typecheck/install). Every runtime
consumer that can reach that client, including `app`, must declare `graphql`
directly; do not rely on npm auto-installing it for
`@graphql-typed-document-node/core` under `shared/node_modules`.

## Image Format Helpers

`shared/imageFormats.ts` owns pure extension-based media format groups used by
backend, frontend, and app. Keep runtime capability checks out of shared; the
backend combines these lists with `picrConfig.mediaCaps` because ImageMagick and
ExifTool availability depends on the server environment. Browser-displayable
originals are a narrower set than sharp-readable inputs: TIFF is sharp-readable
but should not be handed to a browser lightbox as a raw `<img>` source.

Responsive thumbnail `w` descriptors describe the encoded pixel width, not the
variant's nominal long-edge target. Use `renderedThumbnailVariants` with the
oriented source dimensions; it mirrors Sharp's `fit: 'inside'` and
`withoutEnlargement: true` behavior and retains the lowest variant when several
rungs clamp to the same width. Keep `thumbnailVariantForWidth` nominal because
the app also consumes that shared selector; web-specific dimension-aware
selection belongs in the frontend wrapper. Images and videos both publish
`imageWidth`/`imageHeight`, so a caller supplies source dimensions the same way
for either type.

## Intl Formatting Helpers

Shared formatters run in browsers, Node and React Native's Hermes runtime.
Hermes can provide `Intl.NumberFormat` without `formatToParts`, including on iOS,
so formatting helpers must feature-detect optional Intl methods and retain a
non-crashing fallback. Keep the resulting display string locale-aware through
the base `format()` API.

## Auth Error Contract

Auth error metadata is shared across backend, frontend, and app:

- Registry file: `shared/auth/authErrorContract.ts`
- Contains canonical auth reason values, default messages, GraphQL `extensions.code` mapping, and global action hints
- Backend should throw auth errors using this registry (via `doAuthError`)
- Frontend/app classifiers should consume these shared constants instead of hardcoded strings
- Public-link authentication may use precise internal rejection reasons, but
  shared client-facing contracts must collapse missing, disabled, deleted, and
  wrong-type links to a generic unavailable state. Expiry is the deliberate
  exception because it supports actionable client messaging.

Admin session/TOTP endpoints use the separate HTTP contract in
`shared/auth/adminAuth.ts`. Their typed error codes are local form feedback,
not GraphQL global-overlay reasons. Keep browser refresh cookies and native
SecureStore handling in their owning clients; public galleries do not consume
these endpoints.

## PICR Ping Protocol Contract

`shared/ping/protocol.ts` owns the stable wire limits and path primitives used
by both the backend endpoint and the Ping container. Keep protocol-version
changes explicit: a newer Ping protocol must not ship before the matching PICR
backend accepts it. Ping's Docker build context must copy any shared source it
imports and include that source in both Ping TypeScript configs.

## Media Task Contract

`urql/queries/taskQuery.ts` keeps the app's legacy `taskQuery` separate from the
web-only `taskQueryWithErrors`. The web/backend ship together, but an app update
can connect to an older server whose schema does not have `Task.errorCode`.
Adding that field to the app's existing operation would fail its whole query.

`shared/tasks/mediaTaskIds.ts` owns the stable media-maintenance task IDs used
by backend producers and UI consumers. Do not duplicate these IDs as string
literals across subsystems: an unnoticed mismatch makes the frontend silently
fall back to the backend's untranslated task name.

## GraphQL Operations

### Query Pattern

```typescript
// shared/urql/queries/viewFolderQuery.ts
import { gql } from '../gql.js';

export const viewFolderQuery = gql(`
  query ViewFolder($folderId: ID!) {
    folder(id: $folderId) {
      ...FolderFragment
      files {
        ...FileFragment
      }
    }
  }
`);
```

### Mutation Pattern

```typescript
// shared/urql/mutations/addCommentMutation.ts
import { gql } from '../gql.js';

export const addCommentMutation = gql(`
  mutation AddComment($fileId: ID!, $comment: String, $rating: Int, $flag: FileFlag) {
    addComment(id: $fileId, comment: $comment, rating: $rating, flag: $flag) {
      id
      rating
      flag
      totalComments
    }
  }
`);
```

### Fragment Pattern

```typescript
// shared/urql/fragments/fileFragment.ts
import { gql } from '../gql.js';

export const fileFragment = gql(`
  fragment FileFragment on FileInterface {
    id
    name
    type
    fileHash
    rating
    flag
    ... on Image {
      imageRatio
      blurHash
      metadata { camera lens aperture }
    }
    ... on Video {
      duration
      metadata { bitrate videoCodec }
    }
  }
`);
```

## URQL Client Configuration

### Client Factory

```typescript
// shared/urql/urqlClient.tsx
export const picrUrqlClient = (url: string, headers: HeadersInit) => {
  return new Client({
    url: url + 'admin/graphql',
    preferGetMethod: false,
    suspense: true,
    exchanges: [urqlCacheExchange, retry, fetchExchange],
    fetchOptions: () => ({ headers }),
  });
};
```

Only the app uses `picrUrqlClient`; the web frontend builds its own clients in
`frontend/src/urqlClient.ts`. It is an admin client: since #150 it targets
`admin/graphql` and always POSTs (an auth gateway in front of `/admin` copies
the URL into a size-limited header), and the app's auth exchange sends the token
as `PICR-Authorization`.

The native client supplies app-owned `authExchanges` to `picrUrqlClient`.
Keep those between the global error exchange and retry/fetch, so the global
handler sees only the final auth result. The default remains unchanged for
callers without renewable sessions. Token headers are injected dynamically by
the auth exchange; do not capture a rotating token in a client keyed by session.

### Cache Exchange

```typescript
// shared/urql/urqlCacheExchange.ts
export const urqlCacheExchange = cacheExchange({
  schema,
  globalIDs: fileGlobalIDs,
  keys: {
    // Non-normalizable types (return null for no caching)
    ImageMetadataSummary: () => null,
    VideoMetadataSummary: () => null,
    Task: () => null,
  },
  updates: {
    Mutation: {
      // Auto-invalidate queries after mutations
      editUser: (_, args, cache) =>
        invalidateQueries(cache, ['folder', 'users']),
      addComment: (_, args, cache) => invalidateQueries(cache, ['comments']),
      editBranding: (_, args, cache) =>
        invalidateQueries(cache, ['brandings', 'folder']),
    },
  },
});
```

`File`, `Image` and `Video` are concrete GraphQL views of the same mutable
Files-table row. A rename/rescan can change which typename represents an ID, so
both app and frontend cache exchanges use `fileGlobalIDs` from
`urql/fileCacheIdentity.ts`. Keep this identity rule shared even if only one
client has a `Query.file(id:)` root resolver: folder and comment queries can
still reference the same row across a type transition.

Public links are users: `editUser` must invalidate `users` as well as `folder`,
because public-link management and recent-client views read `Query.users` lists
and graphcache will not add a newly-created `User` entity to those lists
automatically.

GraphQL value objects without an `id`, such as `ThumbnailVariant`, must be
declared in the cache `keys` configuration with a function that returns `null`.
This tells Graphcache to embed them on their parent instead of attempting entity
normalization and warning for every selected list item. When replacing one of
these schema types, update its cache key declaration at the same time.

## Utility Functions

### File Utilities (`files/`)

```typescript
// Sort files
import { sortFolderContents, SortType } from '@shared/files/sortFiles';
const sorted = sortFolderContents(folder, SortType.LastModified, 'desc');

// Filter files
import { filterFiles } from '@shared/files/filterFiles';
const filtered = filterFiles(files, { rating: 5, flag: 'approved' });

// Type guards
import { isImage, isVideo, isFolder } from '@shared/files/fileProps';
if (isImage(file)) {
  console.log(file.imageRatio);
}
```

### Formatting Utilities

```typescript
// File sizes. Use the structured result when a visualization needs the number
// and unit separately; do not parse the localized display string.
import { formatBytes } from '@shared/i18n/formatting';
formatBytes(1048576, 'fr').formatted; // "1,05 MB"
formatBytes(1048576, 'fr').value; // 1.05

// Dates
import { prettyDate } from '@shared/prettyDate';
prettyDate('2024-01-15T10:30:00Z', 'fr');
```

Shared formatting helpers are pure and default to English for app/backend
callers that do not yet have a language context. Frontend callers must pass
`useLanguage().formattingLocale` for numbers and absolute dates. Relative-time
output is translated prose and must follow the catalog language. UI plurals
belong in i18next catalogs with a numeric `count`; do not add another shared
English-only pluralizer.

Fallback strings inside these pure helpers default to English for app
compatibility. A caller with a translator should pass the localized label (for
example, `t('date.invalid')`) explicitly. Do not import
`shared/i18n/resources` from a formatting helper: that would pull every catalog
into untranslated app consumers and prevent catalog loading from becoming lazy
at the frontend bootstrap later.

`displayFolderName(folder, rootLabel)` follows that same boundary: it is pure,
accepts the caller's localized root label, and substitutes it only when
`parentId === null`. The stored root name remains `Home`; consumers must retain
raw folder names for stable data such as paths, rename values, search, filenames,
slugs, persisted defaults, and logs.

#### Group quantities, not technical specs

Localize every number, but only apply digit grouping when the value is a
quantity a reader scans for magnitude. Values that are technical notation are
localized (decimal comma in French) but never grouped, because that is how every
other tool in this space writes them:

| Group (`useGrouping` default)     | Never group (`useGrouping: false`)             |
| --------------------------------- | ---------------------------------------------- |
| Dashboard totals ("12,483 files") | Shutter denominators — `1/8000`, not `1/8,000` |
| Byte counts via `formatBytes`     | Pixel dimensions — `6000 × 4000 px`            |
|                                   | ISO, focal lengths, years, ports, identifiers  |

Grouping separators exist to help judge magnitude. A shutter denominator is a
token from a small memorized set, and pixel dimensions are pattern-matched as a
shape, so separators only add noise — and in French they collide with the space
already delimiting `×` (`6 000 × 4 000`). Keeping the EXIF panel consistent
matters too: ISO renders ungrouped today, so grouping its neighbours looks wrong.

#### Relative import extensions are consumer-specific

There is no single specifier style that works everywhere, so the style a shared
module uses depends on who imports it **at runtime**:

| Consumer             | Runtime relative imports | Why                                                                           |
| -------------------- | ------------------------ | ----------------------------------------------------------------------------- |
| `app` (Expo/Metro)   | extensionless — `'./x'`  | Metro consumes the TypeScript source and will not map `./x.js` back to `x.ts` |
| `backend` (Node ESM) | explicit — `'./x.js'`    | `backend/tsconfig.json` uses `module: NodeNext`, which requires the extension |
| `frontend` (Vite)    | either                   | The bundler resolves both                                                     |

Type-only imports are erased before any consumer sees them, so `.js` is always
fine there.

**This is a property of a module's transitive import graph, not of its
directory.** Two files in the same folder can legitimately differ:

```ts
// shared/urql/mutations/addCommentMutation.ts   — imported by app and frontend
import { gql } from '../gql';
// shared/urql/mutations/deleteUserMutation.ts   — imported by frontend only
import { gql } from '../gql.js';
```

Both are correct. Do not "fix" either to match the other, and do not assume a
directory is uniformly one style.

When you change a shared runtime import graph, check every consumer that can
reach the changed module and validate each one — `cd backend && npx tsc --noEmit`
for Node, and an actual `npx expo export` for Metro, since lint and Vite builds
pass either way.

A backend violation surfaces as a NodeNext extension error at type-check rather
than a runtime failure, so it is caught — but the error appears inside a
`shared/` file and reads confusingly, which is why reachability is worth
checking first.

If a module genuinely has to serve both `app` and `backend` at runtime, that is
an unsolved case in this repo. Investigate and verify a project-wide approach
against both Metro resolution and backend emit before prescribing one; do not
adopt a solution that has only been reasoned about.

### Validation

```typescript
import {
  validateFolderName,
  validateRelativePath,
} from '@shared/validation/folderPath';

// Single folder name
const error = validateFolderName('New Folder'); // null if valid

// Full path
const error = validateRelativePath('Parent/Child/Folder'); // null if valid
```

## Jotai Atoms

```typescript
// shared/filterAtom.ts
import { atom } from 'jotai';

export const filterOptions = atom<FilterOptions>(defaultFilterOptions);
export const totalFilterOptionsSelected = atom((get) => {
  const options = get(filterOptions);
  // Count active filters
  return Object.values(options).filter(Boolean).length;
});
```

Usage in consumers:

```typescript
import { useAtom } from 'jotai';
import { filterOptions } from '@shared/filterAtom';

const [filters, setFilters] = useAtom(filterOptions);
```

## Adding a New Query

1. Create file in `shared/urql/queries/`:

   ```typescript
   // shared/urql/queries/myNewQuery.ts
   import { gql } from '../gql.js';

   export const myNewQuery = gql(`
     query MyNewQuery($param: ID!) {
       myField(id: $param) {
         id
         name
       }
     }
   `);
   ```

2. Regenerate types:

   ```bash
   npm run gql
   ```

3. Use in consumer:

   ```typescript
   // In frontend or app
   import { useQuery } from 'urql';
   import { myNewQuery } from '@shared/urql/queries/myNewQuery';

   const [result] = useQuery({
     query: myNewQuery,
     variables: { param: '123' },
   });
   ```

## Adding a New Utility

1. Create file in appropriate location:

   ```typescript
   // shared/helpers/myUtility.ts
   export function myUtility(input: string): string {
     return input.toUpperCase();
   }
   ```

2. Ensure it's a pure function (no React, no platform-specific code)

3. Export from barrel if needed

4. Use in consumers:
   ```typescript
   import { myUtility } from '@shared/helpers/myUtility';
   ```

## Code Generation

The `gql/` directory is auto-generated by `npm run gql`. This runs GraphQL codegen which:

1. Imports and validates the executable backend schema in a short-lived process
2. Writes an ignored introspection snapshot under `.scratch/`
3. Generates TypeScript types and typed document nodes for all operations
4. Updates `graphql.schema.json` for cache validation

The server and database do not need to be running. Always use the root
`npm run gql` wrapper so codegen cannot consume a stale temporary snapshot.

**Never edit files in `gql/` directly** - they will be overwritten.

## Font System (`branding/`)

The font system provides custom heading fonts for gallery branding. Fonts are defined once in `shared/branding/fontRegistry.ts` and code is generated for both frontend (CSS imports) and app (native font files).

### Architecture

```
shared/branding/fontRegistry.ts    <-- Single source of truth
         │
         ├── Frontend: fonts.generated.ts (CSS imports)
         └── App: fonts.generated.ts (require() statements)
```

### Adding a New Font

1. **Add to the registry** in `shared/branding/fontRegistry.ts`:

   ```typescript
   {
     key: 'my-new-font',           // URL-safe identifier
     label: 'My New Font',          // Display name
     category: 'sans',              // sans|serif|display|script|mono|accessibility
     weights: [400, 700],           // Available weights
     headingOnly: false,            // true = heading use only, false = can be used for body
     description: 'Brief description of the font style.',
     suitableFor: ['weddings', 'portraits'],  // Typed keys from fontSuitabilityLabels
   },
   ```

2. **Add the fontsource package** (frontend only):

   ```bash
   cd frontend && npm install @fontsource/my-new-font
   ```

3. **Regenerate font files**:

   ```bash
   npx tsx scripts/generate-fonts.ts
   ```

   This downloads TTF files from Google Fonts for the app and generates import statements for the frontend.

4. **Regenerate GraphQL types**:

   ```bash
   npm run gql
   ```

5. **Test both platforms** - verify the font appears in the branding selector and renders correctly.

Font names (`label`) are proper names and remain untranslated. Descriptions,
categories, the heading-only marker, and suitability tags are presentation text:

- Add new suitability concepts to `fontSuitabilityLabels`; do not put raw prose
  in `suitableFor`.
- Add matching `admin.font.*` catalog entries to English and every supported
  locale. The catalog contract test keeps the English entries synchronized with
  the shared fallbacks and requires every supported locale to contain each
  dynamic key.
- The untranslated app can keep using the shared English fallbacks. Frontend UI
  should pass its catalog-backed translator callbacks to the shared helpers.
- Presentation-only registry changes do not require regenerating font assets.
  The generators consume font keys, names, and weights rather than descriptions
  or suitability metadata.

### Key Files

| File                                                 | Purpose                                         |
| ---------------------------------------------------- | ----------------------------------------------- |
| `shared/branding/fontRegistry.ts`                    | Font definitions, types, and validation         |
| `scripts/generate-fonts.ts`                          | Code generator for platform-specific font files |
| `frontend/src/fonts.generated.ts`                    | Generated CSS imports (DO NOT EDIT)             |
| `app/src/fonts.generated.ts`                         | Generated require() statements (DO NOT EDIT)    |
| `app/src/helpers/headingFont.ts`                     | App font loading and weight selection           |
| `app/src/components/FolderView/FolderViewShared.tsx` | Shared folder view components                   |

### How Font Selection Works

1. **Backend**: Stores `headingFontKey` string in `Brandings` table
2. **GraphQL**: Exposes as `HeadingFontKey` enum (camelCase values)
3. **Frontend**: Sets CSS variable `--picr-heading-font` on document root
4. **App**: Updates `headingFontKeyAtom` which triggers font loading via `loadHeadingFont()`

### Font Loading (App)

The app uses Expo's font loading system:

- Base fonts (Signika, Roboto) are loaded at startup in `ThemeProvider`
- Custom heading fonts are loaded on-demand when a folder with branding is viewed
- `Font.isLoaded()` prevents duplicate loading during hot reload

### Type Safety

The `FontKey` type is derived from the registry array:

```typescript
export type FontKey = (typeof fontRegistry)[number]['key'];
```

Adding a font to the array automatically updates the type - no manual sync needed.

## Troubleshooting

### Import not found

1. Check path alias is configured in consumer's `tsconfig.json`:

   ```json
   {
     "paths": {
       "@shared/*": ["../shared/*"]
     }
   }
   ```

2. For app, check `metro.config.js` has the path

### Type errors after schema change

```bash
# Regenerate types
npm run gql
```

## Validation Commands

Run these after shared changes:

```bash
cd shared && npm run lint
cd shared && npx tsc --noEmit
```

If shared changes affect frontend or app types, also run:

```bash
cd frontend && npx tsc --noEmit
cd app && npx tsc --noEmit
```

Also run repo-wide formatting checks:

```bash
npm run format:check
```

For test validation, ask the user to run:

```bash
npm run workflow
```

### "useEffect on null" in app

This usually means a React hook is being imported from shared. Move the hook to `app/src/app-shared/` or use it only in the consumer.

### Cache not updating

1. Check mutation is in `urqlCacheExchange.ts` updates
2. Check correct query names are being invalidated
3. Try manual invalidation:
   ```typescript
   import { invalidateQueries } from '@shared/urql/invalidateQueries';
   invalidateQueries(cache, ['myQuery']);
   ```
