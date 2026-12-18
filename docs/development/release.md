# Release Workflows

## Docker/GitHub release

Run `npm run release` which will:

1. Ask for a new semver version
2. Commit, tag, and push via `release-it`
3. Create a GitHub release

The GitHub release pipeline then builds and publishes Docker images. The root
`package.json` version is the canonical release version. The `backend` build
generates `dist/version.txt` from root `package.json` for runtime compatibility.
Let `release-it` own the release commit, tag, push, and GitHub release creation
so the GitHub release tag points at the commit containing the matching
`package.json` version.

### Recovering from a partial release push

The default `release-it` push uses `--follow-tags`, which can include unpublished
annotated app/plugin tags. One rejected tag can fail the
release after GitHub had already accepted `master` and the release tag.
`release-it` then deletes the remote release tag and rolls back the local
commit/tag, but leaves the remote branch at the release commit. A workflow-scope
rejection for an unrelated app tag is one possible trigger; GitHub's accompanying
Dependabot vulnerability notice is not the rejection reason.

Before retrying, compare `git status --short --branch` with
`git ls-remote origin refs/heads/master refs/tags/<version>`. If the remote branch
contains the release commit but its tag is absent, do not force-push or blindly
repeat the version bump. Check that the remote release commit contains the
expected root package version, then restore the local branch with a fast-forward.
Resume the same version with `--no-increment` and override `git.pushArgs` to
include only `master` and that version's tag, using `--atomic --no-follow-tags`.
For example, when recovering version `1.6.3`:

```bash
npm run release -- --no-increment --git.pushArgs='--atomic --no-follow-tags origin HEAD:refs/heads/master refs/tags/1.6.3:refs/tags/1.6.3'
```

This lets `release-it` recreate the missing tag and GitHub release without another
version bump or an unrelated app tag push. Its `pushArgs` values are literal
arguments in the installed release-it version; `${tagName}` is not interpolated
there, so use the actual version in this override.

### Versioning and upgrade policy

PICR uses major versions as the intentional boundary for breaking changes.

- Any release in the previous major version must be able to upgrade directly to
  any release in the next major version, unless release notes explicitly declare
  a required upgrade stop.
- Any `0.x` release must be able to upgrade directly to any `1.x` release.
- Any `1.x` release must be able to upgrade directly to any `2.x` release.
- Breaking database, GraphQL, API, config, or Docker/runtime changes should be
  saved for the next major version.
- Downgrades are supported only to PICR versions greater than or equal to the
  database compatibility floor (`minimumPicrVersion`). If a migration makes
  older versions unsafe, raise that floor in the same release. Restoring a
  pre-upgrade backup is required to downgrade below the floor.
- PostgreSQL major-version upgrades are separate from PICR app upgrades and need
  their own documented database migration path.

The floor is a release version, so it is raised only by builds whose
`package.json` version is at least the floor
(`PASSWORD_FORMAT_VERSION` in `backend/boot/migratePasswordStorage.ts`).
Development servers, CI images and `commit-*` images report the previous
release until `npm run release` bumps the version, so they skip the floor and
log why. Consequence for testing builds only: a database used by a `commit-*`
image after the 1.8 password change holds Argon2id hashes but no floor, and
downgrading it to a release before 1.8 locks every administrator out. Restore
a backup instead of downgrading a testing database.

#### 1.8 release check

Before publishing 1.8, upgrade a copy of a 1.7.x database with a build that
reports `1.8.0` (for example the release commit built locally), then start the
published `isaacinsoll/picr:1.7.3` image against it. It must refuse to start
with "This PICR database requires PICR 1.8.0 or newer". The publish workflow
separately runs `server/backend/scripts/verifyPasswordHashing.js` inside each
architecture's image and stops before publishing if Argon2id does not work.

For schema migrations, design for skipped releases. A user may jump from an old
minor release straight to the newest release in the next major. If a migration
removes a column/table that older releases used, copy any required data before
dropping it. Drizzle SQL migrations run before `backend/boot/dbMigrate.ts`, so
data needed from a dropped column must be preserved in SQL before `DROP COLUMN`.

Do not manually create normal Docker/backend release tags or GitHub releases. If
the release verification guard fails, fix the tag/version mismatch before
publishing a GitHub release.

### Admin-area proxy re-test

Since 1.8.2 (#150), the customer page
`docs/src/content/docs/operations/protect-admin.md` tells administrators they can
protect PICR's admin area with one reverse-proxy rule for `/admin` and
`/admin/`. Repeat the proxy test before releasing any change to admin routing,
the admin credential header, the sign-in or refresh flow, the GraphQL
endpoints, or which pages make requests under `/admin`. The automated suites
(`tests/api/18-admin-namespace.test.ts`, `tests/api/adminRouting.unit.test.ts`,
`tests/e2e/admin-namespace.smoke.spec.ts`) check PICR's side but not real
proxies.

Build the release candidate image, then run it behind each proxy in the page's
"Tested recipes" section (Caddy, nginx, Traefik, Nginx Proxy Manager, Authelia
behind Caddy), with both a password rule and an IP allowlist, and once under a
path prefix. Check:

1. **No bypass.** With valid PICR credentials but no proxy credentials (or from
   a refused address), send raw requests: the PICR app pages, admin GraphQL,
   sign-in and refresh, including path variants (case, `%61dmin`, `%2F`, `//`,
   `..`, `./`, `;x`, `%2e%2e`). None may return admin data. Send paths raw (for
   example Python's `http.client`); `curl` and browsers normalise them first.
2. **Public paths stay public.** A gallery, gallery GraphQL by POST and GET,
   image and ZIP URLs and `/api/media-changed` reach PICR with no prompt.
3. **Allowed admins work.** In a browser with proxy credentials, sign in, force
   a token refresh (fast-forward the clock past 15 minutes), and keep browsing.
4. **Visitors never touch `/admin`.** A gallery and the not-found page, left
   open past a version check and a token lifetime, make no request under
   `/admin`.
5. **Gateway expiry.** With Authelia, delete its session cookie while an admin
   page is open: PICR keeps its session, and a reload goes through the gateway
   and returns to the same page.

Update the tested versions on the customer page. The first run (for 1.8.2) is how two
non-obvious requirements were found: admin GraphQL must use POST (Authelia's
4 KB header buffer rejected GET queries with HTTP 431, because Caddy's
`forward_auth` copies the URL), and Nginx Proxy Manager needs the access rule in
a custom `/admin` location, not on the host.

### Emergency manual fallback

Use this only when `npm run release` cannot create the GitHub release because
the GitHub release API is unavailable. Keep the same invariant as
`scripts/verify-release.mjs`: the release tag must point at the commit whose
root `package.json` contains the matching version.

If `release-it` already pushed the release commit and tag, create the GitHub
release from the existing tag in the GitHub web UI and publish it.

If the release commit/tag does not exist yet:

1. Commit the version bump to `master` first. Update root `package.json`, root
   `package-lock.json`, and `lightroom/picr.lrplugin/Info.lua`, then commit as
   `🚀 Release <version>`.
2. In GitHub's release UI, create or select the tag named exactly `<version>`
   with no `v` prefix, targeting that release commit.
3. Publish the release. The published release event triggers the Docker build
   and publish workflow.

Do not recreate or commit a root `version.txt`; it is generated in `dist/` during
the backend build.

## Expo app release

### Full release (both platforms)

`npm run release:app`

This runs:

1. EAS auth check (`eas whoami`) and exits early if not logged in
2. Deterministic local install in `shared` and `app` using `npm ci`
3. Lint + TypeScript checks in `shared` and `app`
4. Hermes-shaped app polyfill bootstrap check
5. `expo-doctor` (advisory: issues are printed but do not block release)
6. Local `expo export` for both iOS and Android
7. App version bump in `app/package.json` using app-local `release-it` config
8. EAS build + auto-submit for iOS and Android (`production` profile)

Notes:

- App release versioning is decoupled from backend/frontend release versioning.
- `app/app.config.ts` reads version from `app/package.json`.
- App release tags are created as `app-v<version>`.
- App release push is scoped to `master` and `app-v<version>` only (does not push unrelated local tags).

### Dry run (no version bump, no EAS build)

`npm run release:app:dry`

Use this to validate everything up to preflight checks and local exports.

The app uses Expo's free plan. Batch completed work into no more than one
coordinated production release per calendar week, and run the dry preflight
before spending an EAS cloud build. Prefer local development/release builds for
iteration and retain enough monthly EAS capacity for a necessary rebuild.

### Platform-specific release

- iOS only: `npm run release:app:ios`
- Android only: `npm run release:app:android`

Each platform-specific command runs full preflight + version bump, then builds/submits only that platform.

## Troubleshooting

- Ensure `GITHUB_TOKEN` is set in `.env` for GitHub release/tag operations.
- Ensure you are logged into EAS (`cd app && npx --yes --package eas-cli eas login`) before `release:app*` commands.
- If `git push` fails in WSL, see [this guide](https://dev.to/equiman/sharing-git-credentials-between-windows-and-wsl-5a2a).
