---
title: Account security
description: Protect administrator accounts with authenticator codes, recovery codes, and renewable sessions.
---

PICR supports authenticator-app two-factor authentication (2FA) for administrator accounts. Public gallery visitors continue to use their gallery links and passcodes; administrator security settings do not change that flow.

## Configure the encryption key

2FA is optional. Existing installations continue to start and accept password logins without a new environment variable. Enrollment and server-wide enforcement become available once the operator configures an encryption key.

On every startup without a key, PICR prints a newly generated **suggested** `MFA_ENCRYPTION_KEY` assignment in its container logs. Copy that assignment into your container environment and restart PICR. The suggestion is not active until you save it; PICR does not automatically store it or encrypt anything with it.

Alternatively, generate your own 32-byte key:

```sh
openssl rand -hex 32
```

Choose exactly one configuration method:

- `MFA_ENCRYPTION_KEY`: the generated 64-character hexadecimal value.
- `MFA_ENCRYPTION_KEY_FILE`: the container path to a mounted secret file containing that value. A trailing newline is accepted.

For example, with a Docker Compose secret:

```yaml
services:
  picr:
    environment:
      MFA_ENCRYPTION_KEY_FILE: /run/secrets/picr_mfa_key
    secrets:
      - picr_mfa_key

secrets:
  picr_mfa_key:
    file: ./picr-mfa-key.txt
```

Merge these entries into your existing Compose file. Keep the key file private and outside version control. The key encrypts stored authenticator secrets and is separate from PICR's JWT signing secret.

:::caution[Back up the key]
Back up the configured key alongside your database and preserve it when replacing containers. Do not replace it with a new startup suggestion after enrolling accounts. Changing or losing it prevents verification of existing authenticator codes. Missing configuration never disables an enrolled account's 2FA automatically. Restore the original key, or use local administrator recovery.
:::

## Enable 2FA on your account

1. Open **Settings → Users & Security** in the web interface.
2. Choose **Enable two-factor authentication** and confirm your password.
3. Scan the QR code in your authenticator app. For a desktop authenticator, choose **View setup key**, then **Copy setup key**, and enter it manually.
4. Enter the six-digit code from the app to confirm enrollment. Setup expires after five minutes; start again if needed.
5. Copy or download the ten recovery codes and store them somewhere safe outside PICR. Confirm that you saved them to finish.

2FA becomes active only after a code is verified. Other existing sessions are invalidated. The setup key is as sensitive as the QR code: anyone with it can generate your authenticator codes.

At future sign-ins, enter your username and password, then an authenticator code. A code cannot be reused after successful verification; wait for the next code if you just used one for another security operation. Keep the server and authenticator device clocks synchronized.

## Recovery codes and security changes

Choose **Use a recovery code instead** at the login code screen if your authenticator is unavailable. Each recovery code works once and still requires your password.

Use **Replace recovery codes** in **Settings → Users & Security** to generate a new set. Replacing the codes requires your password and a fresh authenticator or recovery code, invalidates the previous set, and signs out other sessions. Disabling 2FA also requires both factors. Password changes do not remove 2FA.

## Require 2FA for administrators

An administrator whose home folder is the media root can enable **Require 2FA for all admins** under **Settings → Users & Security**. Configure the encryption key and enroll that administrator first.

The confirmation shows the number of enabled administrators who have not enrolled. Enforcement takes effect immediately, including for existing sessions. Unenrolled administrators must sign in and finish a restricted enrollment flow before accessing normal administrator screens or data. Gallery recipients are unaffected.

Administrators cannot disable their own 2FA while enforcement is active. A root-scoped administrator can make 2FA optional again after confirming their password and a fresh code.

## Sessions

Access tokens last 15 minutes. The web interface renews them silently using a rotating refresh token in an HttpOnly cookie. Sessions expire after **28 days of inactivity**; using PICR keeps the session renewable. Background polling alone does not continually extend the inactivity window.

Logout revokes the current session. Password changes and authenticator security changes invalidate earlier sessions. Security changes require fresh verification even when you are already signed in. An upgrade from the old session system requires a fresh login.

Serve PICR over HTTPS and keep `BASE_URL` set to its public URL, including any path prefix. Refresh cookies use the effective request scheme, including the forwarded scheme from a trusted reverse proxy; HTTPS requests receive Secure cookies. Alternate addresses can sign in when their Origin matches the effective request origin. Reverse proxies must overwrite client-supplied forwarding headers. Multiple tabs coordinate refresh operations to avoid racing token rotation.

## Local administrator recovery

If you have forgotten an administrator password, or lost an authenticator and its recovery codes, an operator with server access can reset the password, 2FA, or both:

```sh
docker exec -it <picr-container> picr-admin recover
```

Replace `<picr-container>` with the application container's name. With Docker Compose:

```sh
docker compose exec picr picr-admin recover
```

Replace the first `picr` if your Compose service has a different name. From a source checkout, run at the repository root:

```sh
npm --prefix backend run auth:recover
```

The wizard selects the administrator automatically when exactly one enabled administrator exists. With multiple administrators, it lists usernames and asks you to rerun with `--username <exact-username>`. Public gallery links are excluded; disabled and deleted accounts cannot be recovered.

1. Choose whether to reset the password. The default is **yes**; choose **no** for 2FA-only recovery.
2. Enter a new password twice, or press **Enter** at the new-password prompt to generate one. Typed input is hidden and must contain 8–1,024 characters. Invalid or mismatched passwords can be retried. A generated password is displayed once **after recovery succeeds**; save it then.
3. If the account has 2FA enabled, choose whether to reset its authenticator and recovery codes. The default is **no**.
4. Review the summary and confirm with **yes**. Choosing neither operation, declining confirmation, or pressing **Ctrl+C** before confirmation leaves the account unchanged.

Every successful recovery signs that account out on all devices and invalidates pending sign-ins. A 2FA-only recovery preserves the password; a password-only recovery preserves the authenticator and recovery codes. Galleries, public links, passcodes, permissions, and other accounts are unchanged. `ADMIN_PASSWORD` sets the initial password only when the database has no users; changing it does not recover an existing account.

Server-wide 2FA enforcement stays enabled. After resetting 2FA, sign in and enroll a new authenticator if required. To explicitly disable the requirement for **all administrators**, add `--disable-policy`. This requires resetting a root-scoped administrator's 2FA and typing that administrator's username at the final confirmation. It does not remove other administrators' authenticators.

Recovery does not need the old password or MFA encryption key, even if the key file is unreadable. If PICR cannot stay running because the key configuration is broken, a Compose installation whose database has already been migrated by the current version can run a temporary recovery container:

```sh
docker compose run --rm --no-deps picr picr-admin recover
```

The database service must be running. Restore the original key/configuration to use existing authenticators, or configure a new key and recover affected accounts before enrolling again.

A restart is normally unnecessary. If previous failed logins triggered **too many attempts**, wait for expiry or restart only the PICR application container. Recovery cannot clear login blocks in the running server's memory.

### Automation

Use the same `picr-admin recover` command with `--username <name> --confirm <same-name>` and one or both of:

- `--password-stdin`: read a new password from one line of standard input, allowing an optional trailing newline.
- `--reset-2fa`: remove that account's authenticator and recovery codes.

These options skip all prompts. `--disable-policy` also requires `--reset-2fa` and a root-scoped administrator. Supply passwords through a secret manager or protected file, never a command-line argument. Use `docker exec -i` or `docker compose exec -T` when piping input. `picr-admin --help` lists the available command and options.

:::note[Changed in PICR 1.8.3]
`picr-admin recover` replaced the earlier 2FA-only reset command, and added password recovery. On older releases, reset 2FA with:

```sh
docker exec <picr-container> node server/backend/scripts/resetAdminMfa.js --username admin --confirm admin
```

Replace both `admin` values with the exact username. That command needs a readable MFA key configuration and cannot reset a password; upgrade to recover a forgotten password.
:::

## First enrollment and rollback

Until an administrator has enrolled, knowledge of that account's password is sufficient to enroll an authenticator. Requiring 2FA does not establish a separate identity check for first enrollment. Have administrators enroll promptly and change any password suspected of compromise.

Downgrading to an older PICR version without 2FA restores that version's password-only sign-in behavior. Rollbacks are permitted, including when 2FA was enforced; account protection therefore follows the version you run. See [Backups and upgrades](../backups-and-upgrades/).

## Mobile compatibility

The current mobile app signs in through your server’s website and supports authenticator codes, recovery codes, and required enrollment. It stores rotating refresh tokens securely on the device and renews its own session while actively used within each 28-day window. Browser and app sessions are independent.

Update the server and app together. Older mobile versions cannot sign in to this server version; GraphQL password login and existing long-lived app tokens are no longer accepted. After upgrading the app, sign in once through the browser; previously saved app passwords are removed.
