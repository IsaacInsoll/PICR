# React Native App Development Guide

Expo/React Native mobile app for signed-in PICR users, providing gallery viewing and push notifications. Public-link recipients use the web gallery; public links are not a supported app login or access path. The app's primary customer value is notifying signed-in users when recipients open their links.

Long-term app cleanup, upgrades, and monorepo work are tracked in
[`modernization-roadmap.md`](./modernization-roadmap.md).

`@rnrepo/expo-config-plugin` was removed during the SDK 57 upgrade. Its pinned
beta only injected an external Android prebuild Gradle plugin and Maven
repository; React Native already supplies Android precompiled artifacts. Do not
reintroduce that repository dependency without a measured build-time benefit
and current React Native compatibility evidence.

`zeego` and its native menu peers (`react-native-ios-context-menu`,
`react-native-ios-utilities`, `@react-native-menu/menu`) were removed after the
SDK 57 upgrade. SDK 55 and later run only on React Native's New Architecture,
while the Zeego release used by PICR still declared exact peers for older native
menu packages. Keep sort/menu UI app-owned or migrate to an SDK-compatible menu
library with current New Architecture evidence before adding those pods back.

After the SDK 57 upgrade and safe `npm audit fix`, `npm audit --omit=dev`
retains 14 moderate transitive advisories. They come from Expo Router's
`query-string` → `decode-uri-component` path and Expo's build/configuration
toolchain through `@expo/config-plugins` → `xcode` → `uuid`. npm's force-fix
suggestions are invalid downgrades to Expo Router 5 and Expo 46. Do not use
`npm audit fix --force`; wait for SDK-compatible upstream fixes.

Keep `@gorhom/bottom-sheet` at 5.2.7 or newer on React Native's New
Architecture. Version 5.2.6 calls an undefined
`unstable_getBoundingClientRect`; upstream added the required function guard in
5.2.7 and strengthened it in 5.2.10. The app currently pins the range from
5.2.14, which contains both fixes. Do not patch this hook in `node_modules`.

## Tech Stack

| Technology         | Version | Purpose                |
| ------------------ | ------- | ---------------------- |
| Expo               | SDK 57  | React Native framework |
| Expo Router        | 57.0    | File-based navigation  |
| React Native       | 0.86    | Mobile UI              |
| React              | 19.2    | UI framework           |
| URQL               | 5.0     | GraphQL client         |
| Jotai              | 2.17    | State management       |
| Expo Notifications | -       | Push notifications     |

## Directory Structure

```
app/
├── src/
│   ├── app/                    # Expo Router routes (file-based)
│   │   ├── _layout.tsx         # Root layout
│   │   ├── login/              # Login screen
│   │   └── [loggedin]/         # Authenticated routes
│   │       ├── admin/          # Admin views
│   │       │   ├── f/[folderId]/ # Folder view
│   │       │   └── settings.tsx
│   ├── components/             # React Native components
│   │   ├── FolderContents/     # Gallery views
│   │   ├── Menus/              # Sort/filter bottom sheets
│   │   └── chips/              # Rating, flag badges
│   ├── hooks/                  # Custom hooks
│   ├── helpers/                # Utilities
│   ├── atoms/                  # Jotai state
│   ├── constants.ts            # Colors, fonts
│   └── app-shared/             # Duplicated hooks (see Known Issues)
├── app.config.ts               # Expo configuration
├── metro.config.js             # Metro bundler config
└── tsconfig.json               # TypeScript config
```

## Navigation (Expo Router)

File-based routing - file structure = URL structure.

Expo Router 56 and later no longer permit application imports from
`@react-navigation/*`. Import matching runtime APIs such as `HeaderButton`,
`NavigationContainer` and `useHeaderHeight` from
`expo-router/react-navigation`, and import native-stack option types directly
from `expo-router`. Keep `standard-navigation` in Jest's transformed dependency
allowlist because Expo Router publishes that nested dependency as ESM.

### Route Structure

```
/login                           # Login screen
/[loggedin]/admin/               # Dashboard (loggedin = hostname)
/[loggedin]/admin/f/[folderId]/  # Folder view
/[loggedin]/admin/f/[folderId]/[fileId]/  # File viewer
/[loggedin]/admin/settings       # Settings
```

### Dynamic Segments

- `[loggedin]` - Server hostname extracted from URL
- `[folderId]` - Folder ID
- `[fileId]` - File ID

### Navigation Example

```typescript
import { router } from 'expo-router';

// Navigate to folder
router.push(`/${hostname}/admin/f/${folderId}`);

// Navigate with params
router.push({
  pathname: '/[loggedin]/admin/f/[folderId]',
  params: { loggedin: hostname, folderId },
});

// Go back
router.back();
```

## Sharing Code with Shared

### Metro Configuration

PICR is not an npm workspace yet, so Expo cannot automatically configure its
monorepo layout. Metro 0.84 (Expo SDK 57) must use the repository root as its
single canonical watch root; narrower sibling roots trigger Metro file-map's
`Failed to collapse` invariant when Expo's TypeScript resolver traverses the
root `tsconfig.base.json`. Keep app dependencies ahead of root dependencies in
`nodeModulesPaths`.

```javascript
const path = require('node:path');
const repositoryRoot = path.resolve(__dirname, '..');
const sharedRoot = path.resolve(__dirname, '../shared');

// metro.config.js
config.resolver.extraNodeModules = {
  '@shared': sharedRoot,
};
config.resolver.nodeModulesPaths = [
  path.resolve(__dirname, 'node_modules'),
  path.resolve(repositoryRoot, 'node_modules'),
];
config.watchFolders = [repositoryRoot];
```

### Import Patterns

```typescript
// From shared (GraphQL, utilities)
import { meQuery } from '@shared/urql/queries/meQuery';
import { prettyBytes } from '@shared/prettyBytes';
import { sortFolderContents } from '@shared/files/sortFiles';
```

### What CAN Be Imported

| Source    | What's Safe                       | What's NOT Safe         |
| --------- | --------------------------------- | ----------------------- |
| `@shared` | Types, queries and pure functions | Jotai atoms, URQL hooks |

The app must not import from `frontend`, `backend`, or any other non-shared
subsystem. Move code needed by multiple consumers into `shared/` and import it
with `@shared/*`.

The app directly provides the runtime packages imported by shared source that
it bundles. This includes shared's metadata dependencies and URQL client peer
dependencies, such as `readable-fractions`, `format-duration`, `graphql`,
`@urql/exchange-retry` and `wonka`. Metro resolving these from
`shared/node_modules` or through another package's transitive dependencies is
not a dependency contract and breaks in EAS, where only the app's dependency
tree is installed. Keep these app dependencies aligned with the dependency and
peer ranges in `shared/package.json`. `npm run check:shared-dependencies`
enforces the direct declarations and runs in app compatibility CI and release
preflight; keep that check in both paths because a normal monorepo export can
still see `shared/node_modules`.

## Known Issues / Tech Debt

### `app-shared/` Duplicated Hooks

**Problem**: Some hooks are duplicated in `src/app-shared/` instead of imported from `@shared`.

**Reason**: Metro bundler has issues with URQL hook instances across the monorepo. Importing hooks from shared causes "useEffect on null" errors.

**Workaround**: The `useRequery` hook and potentially others are copied to `app-shared/`.

**Future Fix**: This should be resolved by either:

1. Proper monorepo tooling (e.g., Turborepo)
2. Extracting URQL client creation to app-specific code
3. Waiting for Expo/Metro improvements

**Note**: This is a known issue to fix when time permits.

The root cause is not only Metro configuration. With the current separate
package installs, `app/node_modules` and `shared/node_modules` contain distinct
React/URQL/Jotai instances; a React hook imported from `shared` therefore uses a
different React instance from the app renderer. In addition,
`shared/hooks/useRequery.tsx` is browser-specific because it reads
`document.visibilityState`, while the app copy polls without that browser API.
Do not replace the app copy with the shared hook merely because a workspace or
task runner has been introduced. First deduplicate compatible runtime packages
and move platform-specific polling/visibility behavior behind consumer-owned
adapters.

Until that deduplication is complete, keep app-owned Jotai atoms under
`app/src/atoms`. Importing an atom from `shared` also evaluates shared's Jotai
package and causes Metro to load two default stores, producing the "Detected
multiple Jotai instances" warning and potentially splitting state.

Use `expo-image` for rendered images and set an explicit cache policy when the
screen depends on caching. Do not reintroduce `CachedImage` from
`@georstat/react-native-image-cache`: its component reads the library's static
configuration during render, and layout/bootstrap failures can leave that
configuration undefined. The old package remains temporarily for cache-manager
APIs used by full-screen images and settings until that path is migrated too.

### Photographer-only route boundary

The native route tree contains authenticated photographer/admin screens only.
Public `/s/:uuid/...` gallery URLs belong to the frontend and must open in the
system browser. Keep this distinction in `src/helpers/appRoutes.ts`; do not
reintroduce public providers, UUID-aware component branches or partial public
routes without treating native client galleries as a complete product surface.
Incoming authenticated links must match an exact native route shape; a generic
`/admin` prefix is not an allowlist because the web frontend has additional
admin routes that the app does not implement. Keep the accepted path matcher,
Expo Router file tree and `appRoutes` tests in sync.

The app uses `shared/urql/queries/appMeQuery.ts` and projects it through
`src/helpers/appMe.ts`. Keep that contract limited to authenticated
photographer identity and app configuration. The broader shared `meQuery`
intentionally includes public-link fields such as `uuid`, `commentPermissions`
and `linkMode` because the web frontend still supports client galleries; do not
reuse it in the photographer-only app merely to avoid a separate operation.

`src/helpers/authenticatedServerOrigin.ts` is the single contract for server URL
normalization, the native route key, authenticated GraphQL headers and full
media URLs. `PicrUserProvider` publishes the authenticated value through
`AuthenticatedServerOriginProvider`; authenticated descendants must consume
that context instead of reading `LoginDetails.server`, deriving a hostname from
Expo Router parameters, or concatenating media paths themselves. Code outside
the authenticated route provider, such as startup and incoming-notification
handling, may create the same pure origin from stored login details.

The route key is only `host[:port]`; the HTTP base path remains in `baseUrl` and
is applied to GraphQL and media requests. Incoming authenticated and public
gallery links must remove that known base path before matching native routes,
while browser-bound gallery URLs retain it. Preserve the explicit `http:` or
`https:` scheme. Plain HTTP is best-effort compatibility for deliberate
self-hosted development setups, not a release gate: do not silently upgrade it
to HTTPS, but do not add platform-specific cleartext exceptions unless a real
use case justifies their maintenance. HTTPS is the supported default.

## Authentication

Keep the native login screen concise. Retain the “What is PICR?” link, but do
not add migration, password-manager, browser-return or server-address explainer
paragraphs around the form. Show errors and cancellation/expiry feedback when
relevant.

Everything the app calls lives under the server's `/admin` (#150): sign-in
and refresh at `admin/api/auth/*` (`nativeAuthPath`), GraphQL at
`admin/graphql`, the browser page at `admin/app-sign-in`. The access token
travels in `PICR-Authorization` (`adminCredentialHeader`), never
`Authorization`, which a reverse proxy may use for its own credentials. Media
URLs (`/image/...`) are public and need no token. Do not add fallbacks to the
pre-1.8.2 paths; the app follows the server.

Server compatibility comes from `native/config` (`checkServerConfig` in
`appLogin.ts`; this app speaks version 2). Only a genuine PICR reply may say
which side to update: a lower version means "update PICR", a higher one
"update the app". PICR before 1.8.2 answers `/admin/api/...` with its web page,
so on a non-JSON reply the app asks the pre-1.8.2 `api/auth/native/config` once,
only to recognise an old PICR (`{"version":1}`), never to sign in there.
Anything else ambiguous (a proxy page, another site, a network failure, a
proxy refusing the app's code exchange after the browser got through) is a
neutral `invalid_response` or `network_error` that names the address, the proxy
and the PICR version, and keeps saved credentials. Verified for #150 against a
real 1.8.0 server, including an app session issued by 1.8.0 that keeps working
after the server upgrade.

App sign-in uses the server's `/admin/app-sign-in` page through
`expo-web-browser.openAuthSessionAsync`. Passwords and 2FA stay in the browser;
use `expo-crypto` for PKCE and state. Exact callbacks are
`picr://auth/callback` and `picrdev://auth/callback`; keep the native callback
route, Expo schemes and backend allowlist aligned. The callback route exists
only to let WebBrowser finish the handoff, not to authenticate URL parameters.

Choose the browser callback from `expo-application.applicationId`, the running
binary's Android package/iOS bundle ID. `Constants.expoConfig.scheme` comes from
Metro's manifest during development and can describe production while the Dev
binary is running, sending a successful login into the wrong installed app.

`useLoginDetails.ts` persists version-2 SecureStore sessions, never passwords.
Migration removes prior passwords and retains the server/username for a fresh
browser sign-in. `appSession.ts` serializes refresh. SecureStore mutations are
ordered; refresh must recheck session identity before publishing to avoid
restoring an account after logout. Keep the GraphQL client keyed by session ID,
not token value. The app-owned URQL auth exchange queues refresh and never
replays partially successful mutations. Network errors and non-JSON proxy errors preserve the session; only the typed
`session_expired` HTTP 401 is a definitive refresh rejection.
Foreground refresh extends the 28-day inactivity expiry; background work does
not. See `docs/development/admin-authentication.md` for the handoff contract.

## Push Notifications

### Setup

```typescript
// helpers/pushNotifications.ts
await checkPushNotificationRegistrationAsync(); // Never prompts
await registerForPushNotificationsAsync(); // May prompt after explicit opt-in
```

Opening Notification Settings must only check existing local permission. Request
permission from an explicit user action, such as enabling the notification
switch. The helpers return a structured registration status; an exception or
configuration error is not a push token and must not be sent to the backend.
Expo push tokens remain unavailable on simulators.

### Deep Linking

Push notifications include URLs that deep link into the app:

```typescript
// Server sends: https://picr.example.com/admin/f/123
// App transforms to: picr://admin/f/123
// Expo Router handles navigation
```

### Notification Handling

```typescript
// In _layout.tsx
<NotificationsResponseListener />

// Listens for:
// - Notifications received while app is open
// - User tapping on notification
// - App launched via notification (cold boot)
```

## Platform Differences

### iOS vs Android

| Feature    | iOS                        | Android          |
| ---------- | -------------------------- | ---------------- |
| Header     | Transparent + blur         | Solid background |
| Sort menu  | App-owned modal            | App-owned modal  |
| Safe area  | Different nav bar handling | Edge-to-edge UI  |
| Status bar | Adapts to content          | Fixed style      |

### Platform-Specific Code

```typescript
import { Platform } from 'react-native';

const headerStyle =
  Platform.OS === 'ios'
    ? { backgroundColor: 'transparent' }
    : { backgroundColor: colors.background };
```

## UI Components

### Primitives

```typescript
// Custom themed primitives
import { PView, PText, PTitle } from '../components/primitives';

<PView>
  <PTitle>Folder Name</PTitle>
  <PText>10 photos</PText>
</PView>
```

### View Modes

```typescript
type ViewMode = 'list' | 'feed' | 'gallery' | 'gallery2';

// list     - Vertical file list
// feed     - Image feed (slideshow-like)
// gallery  - 2-column grid
// gallery2 - 3-column grid
```

### Bottom Sheets

```typescript
import BottomSheet from '@gorhom/bottom-sheet';

// Used for:
// - Sort/filter options
// - File comments
// - File info
```

## Theme System

```typescript
// constants.ts
export const colors = {
  light: {
    background: '#ffffff',
    text: '#000000',
    brand: '#1C4B4F',
    dimmed: '#666666',
  },
  dark: {
    background: '#1a1a1a',
    text: '#ffffff',
    brand: '#2F8084',
    dimmed: '#999999',
  },
};

// Usage
import { useAppTheme } from '../hooks/useAppTheme';

function MyComponent() {
  const { colors, isDark } = useAppTheme();
  return <View style={{ backgroundColor: colors.background }} />;
}
```

## Adding a New Screen

1. Create file in `src/app/` following route structure:

   ```typescript
   // src/app/[loggedin]/admin/my-screen.tsx
   export default function MyScreen() {
     return (
       <PView>
         <PTitle>My Screen</PTitle>
       </PView>
     );
   }
   ```

2. Screen is automatically available at `/:hostname/admin/my-screen`

3. Add navigation if needed:
   ```typescript
   router.push(`/${hostname}/admin/my-screen`);
   ```

## Adding a New Component

```typescript
// src/components/MyComponent.tsx
import { View, Text, StyleSheet } from 'react-native';

interface MyComponentProps {
  title: string;
}

export function MyComponent({ title }: MyComponentProps) {
  return (
    <View style={styles.container}>
      <Text style={styles.title}>{title}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    padding: 16,
  },
  title: {
    fontSize: 18,
    fontWeight: '600',
  },
});
```

## Development Workflow

### Regenerate native projects after dependency changes

`android/` and `ios/` are ignored Continuous Native Generation output. Expo's
`run:android`/`run:ios` commands generate a native directory only when it is
absent; they do not fully refresh an existing project after an Expo or native
dependency update. Run the relevant clean prebuild first:

```bash
npx expo prebuild --clean --platform android
npx expo prebuild --clean --platform ios
```

Do not patch generated entry points such as `MainApplication.kt` to work around
SDK drift. For example, the pre-SDK-55 Android output referenced the removed
`ReactNativeHostWrapper`; clean SDK 55 output uses `ExpoReactHostFactory`.
Express intentional native customization in `app.config.ts` or a config plugin
so it survives regeneration.

### Running the App

```bash
cd app

# Physical-device development variant (installs beside production)
APP_VARIANT=development npx expo prebuild --clean --platform ios
APP_VARIANT=development npx expo run:ios --device

# Development build (requires native build first)
npx expo start

# iOS simulator
npx expo start --ios

# Android emulator
npx expo start --android
```

The `APP_VARIANT=development` value in `eas.json` applies only to the EAS
development profile; `npx expo run:ios` does not read that profile. Pass the
variable to local prebuild/run commands explicitly. Because an existing native
project is not fully refreshed by `run:ios`, use a clean prebuild when changing
variants. Verify that the generated development target uses
`com.isaacinsoll.picr.dev` before signing it; an unqualified local build uses
the production `com.isaacinsoll.picr` identifier.

### Building for Production

For a release to both stores, run root `npm run release:app`: it performs
preflight, bumps the app version once, then builds/submits iOS and Android.
Running `release:app:ios` and `release:app:android` separately bumps the version
twice. Use `npm run release:app:dry` for preflight without versioning/submission.

Expo Doctor is advisory during release preflight: its output stays visible, but
reported issues do not block release. Lint, TypeScript, tests, shared-dependency
and polyfill checks, and both platform exports remain blocking checks.

Keep the explicit branch/tag push hooks on `after:release`, not
`after:git:release`. With `git.push: false`, release-it 21 returns false from
the Git release lifecycle step and skips its plugin-specific after hook, even
when it successfully created the release commit and tag.

Release scripts invoke `npx --yes --package eas-cli eas` explicitly. The Expo
CLI package is `eas-cli`; bare `npx eas` can resolve the unrelated `eas` npm
package and fail with "could not determine executable to run" on machines
without a locally installed EAS CLI.

```bash
# Android
npx expo export --platform android

# iOS (macOS only)
npx expo export --platform ios

# EAS Build (cloud)
eas build --platform ios
eas build --platform android
```

When Android reports `[runtime not ready]` during React Native initialization,
check the installed package's `versionName` and `lastUpdateTime` with
`adb shell dumpsys package <applicationId>` before changing application code.
`expo start` can serve current JavaScript to a months-old development binary;
`expo export` does not update that binary. Also check generated Android
`applicationId` and `versionName`: an old prebuild can retain a different variant
and version. Regenerate the intended variant and rebuild/install it. Recheck
startup logs afterwards; the mismatch alone does not prove every startup error
has the same cause.

A generated Android project can keep `com.isaacinsoll.picr.dev` even when the
current `app.config.ts` resolves to production. In that state, `expo run:android`
installs Dev while Metro's Android shortcut opens the old production package.
Check both package timestamps and align prebuild and Metro's `APP_VARIANT`.
When passing a device explicitly to `expo run:android --device`, use the emulator
AVD name (from `adb -s <serial> emu avd name`), not the `emulator-5554` ADB serial;
Expo SDK 57 resolves that string by device name.

### Debugging

```bash
# Open React Native debugger
npx expo start --dev-client

# View logs
npx expo start --clear  # Clear cache first
```

The full-screen file viewer uses a custom `react-native-reanimated-carousel`
animation behind a transparent navigation header. Keep its translation mapping
symmetric: carousel values `-1`, `0`, and `1` must map to `-width`, `0`, and
`width`, and the active item must have the highest `zIndex`. A half-width
mapping leaves the neighbouring item's dimming mask visible through transparent
header and image-letterbox areas as an exact half-screen grey overlay.

## Validation Commands

Jest is configured with `watchman: false`. Keep this setting: containerized and
sandboxed development environments can expose a Watchman binary whose state
directory is read-only, causing tests to crash before discovery. Jest's Node
filesystem crawler is sufficient for the app test suite and behaves the same in
local checks and CI.

For namespace-imported Jest mocks whose exported properties change per test,
declare `__esModule: true` in the mock. Otherwise Babel can create separate
interop wrappers, and `jest.replaceProperty` in the test does not update the
value seen by the consumer.

App unit and component tests live in `app/tests/`, never under `app/src/app/`:
Expo Router treats every file below its route root as a route. The app uses
React Native Testing Library 14 with `test-renderer` 1.2 for React 19.2. Its
render and interaction APIs are asynchronous, so await `render`, `userEvent`,
`fireEvent`, rerenders and unmounts. Run the suite with `npm test` from `app/`.

Use `userEvent` for realistic text entry, but prefer `fireEvent.press` when a
test only needs to exercise a button's semantic callback. `userEvent.press`
also emits `pressIn`/`pressOut`; React Native buttons and React Navigation
header buttons then start native-driver opacity animations which can fail in a
containerized test renderer with “Unable to locate attached view in the native
tree.” Native animation behavior belongs in the Maestro/device layer.

Jest maps `@expo/vector-icons` to the small app-owned mock under
`app/tests/mocks/`. Expo SDK 55 installs `expo-asset` beneath `expo` rather than
at the app package root; Node/Jest cannot resolve that transitive sibling when
the real vector-icon module loads `expo-font`, even though Metro exports resolve
the SDK module graph correctly. Keep the mock focused on interaction semantics
instead of adding a redundant direct runtime dependency solely for Jest.

The local Maestro flow lives in `app/.maestro/` and targets stable `testID`
values rather than visible English labels. It runs against the separately
installable development variant by default and receives credentials only via
`MAESTRO_*` environment variables. Do not add real credentials to flow files or
spend an EAS build merely to run the local smoke test.

Root-level Maestro YAML files are independently runnable tests; reusable login
and home-folder setup belongs under `app/.maestro/subflows/`, which Maestro does
not discover when running the workspace with its default root-only pattern.
Each root flow must start through the login subflow so suite order never matters.
The download flow changes the device media library, while comment and physical-
device notification flows mutate the configured server; keep those effects
explicit in `app/.maestro/README.md` and use a dedicated test account.

Maestro flows default to the separate `com.isaacinsoll.picr.dev` package and
clear its app state before login. A plain local Expo Android build may instead
install `com.isaacinsoll.picr`; verify with `adb shell pm list packages` and set
`MAESTRO_APP_ID=com.isaacinsoll.picr` only when clearing that package's local
state is acceptable.

Clearing a development client's state also removes its remembered Metro project
and exposes the Expo launcher. Run Maestro through the app's npm scripts: the
`scripts/run-maestro.mjs` wrapper retrieves Expo SDK 55's development-client
redirect from the active local Metro server and supplies it to the login
subflow. Set `MAESTRO_EXPO_PORT` when Metro does not use 8081, or
`MAESTRO_DEV_CLIENT_URL` to override discovery with a complete launch URI.

Expo push tokens require a physical device. The notification flow must accept
the app's explicit `notification-toggle-unavailable` state on emulators while
still exercising the mutation when `notification-toggle` becomes available on
a physical device.

The app lint script must remain `expo lint -- --max-warnings=0`. The separator
forwards the warning option through Expo to ESLint; without it Expo silently
consumes the option and the zero-warning gate becomes ineffective.

Generated GraphQL operation result types contain only fields explicitly
selected by the operation or its fragments. Keep typed test fixtures aligned
with that selection; do not add `__typename` unless the operation requests it.

Run these after app changes:

```bash
cd app && npm run lint
cd app && npx tsc --noEmit
cd app && npm test
cd app && npm run check:shared-dependencies
cd app && npx expo export --platform android
```

Also run repo-wide formatting checks:

```bash
npm run format:check
```

For test validation, ask the user to run:

```bash
npm run workflow
```

## Troubleshooting

### Metro bundler errors

```bash
# Clear Metro cache
npx expo start --clear

# Reset completely
rm -rf node_modules/.cache
npm install
```

### "useEffect on null" errors

Usually means a hook is being imported from shared incorrectly. Check if the hook needs to be in `app-shared/` instead.

### `Intl.RelativeTimeFormat` crashes on Hermes

Hermes does not currently provide the complete Intl chain needed by
`RelativeTimeFormat`. It can expose missing APIs with `undefined` values, which
crashes FormatJS's capability-detecting entrypoints. The app must force-install
`getCanonicalLocales`, `Locale`, `PluralRules`, and `RelativeTimeFormat` in that
order, with `PluralRules` locale data loaded before relative-time locale data.
The static `el`, `en`, and `fr` imports live in `src/polyfills.ts`, imported first
by the root layout. When adding an app language, add both locale-data imports and
the assertion in `scripts/check-polyfills.mjs`. Keep the fallback in
`shared/i18n/formatting.ts`: shared helpers must degrade to an absolute date when
the API is absent or a partial polyfill has not loaded locale data.

### Push notifications not working

1. Check device is physical (not simulator)
2. Check permissions granted
3. Check token registered with backend (`userDevices` query)
4. Check notification channel exists (Android)

### Navigation issues

1. Check route file is in correct location
2. Check dynamic segment names match usage
3. Check `router.push` vs `router.replace` for desired behavior

If TypeScript rejects a tracked Expo Router path that exists on disk, inspect
`.expo/types/router.d.ts`. This ignored, generated cache can predate a newer
route and make local type checking fail even though a clean CI checkout passes.
Move or delete the stale declaration and rerun the type check; `npx expo start`
will regenerate it when needed. Do not weaken the route type or cast the valid
path to work around stale generated state.

The native app is photographer/admin-only. Do not add Expo Router routes for
frontend client galleries under `/s/:uuid/...` or restore UUID-aware branches
to `AppFolderLink`. `src/helpers/appRoutes.ts` is the boundary for incoming
links: authenticated `/admin/...` targets may become native routes, `/s/...`
targets must open their HTTP(S) frontend URL, and unrelated notification URLs
must be ignored. Preserve explicit `http://` gallery URLs for deliberately
configured plain-HTTP self-hosted servers.

### Images not loading

1. Check server URL is correct
2. Check auth token is valid
3. Check network connectivity
4. Clear image cache in settings

Media URL helpers must encode the final filename path segment with
`encodeURIComponent`. Keep fixed video artifact names such as `poster.jpg`
unchanged.

The native app targets the current PICR GraphQL API; it does not negotiate with
older server schemas. Generated thumbnail and video-poster URLs must use the
server-published `clientInfo.thumbnailVariants` tokens selected through
`src/helpers/thumbnailRouteSize.ts`. Do not fabricate a token from shared
defaults: JPEG quality is part of the token and a server configured at another
quality will return 404 for it. Raw media continues to use the `raw` route.

Keep the pure route builder in `src/helpers/imageURL.ts` so image, video,
full-screen and download paths share filename encoding and can be tested without
rendering a React Native component.

Backend tasks may omit `step` and `totalSteps` for indeterminate activity such
as media scanning. Task UI must not render a percentage unless both values are
numbers and `totalSteps` is positive; `step = 0` is valid determinate progress.
