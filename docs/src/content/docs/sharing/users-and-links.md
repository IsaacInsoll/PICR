---
title: Users and public links
description: Control signed-in access and create separate gallery links for recipients.
---

PICR has two customer-facing access types:

- **Administrator accounts** sign in with a username and password. They manage galleries within their assigned folder tree and can use the mobile app.
- **Public links** give a recipient browser access without a PICR account. Each link has its own identity, folder scope, status, and sharing controls.

Create administrator accounts under **Settings → Admin Users**. Create public links from a folder's **Manage → Links** tab or under **Settings → Public Links**.

Administrator accounts can enable authenticator-app two-factor authentication under **Settings → Users & Security**. See [Account security](../../operations/account-security/) for enrollment, recovery codes, and server-wide requirements.

## Folder scope

Every account and public link has a home folder. It can access that folder and its descendants, but not its parent or siblings.

For example, a link assigned to `Commercial/Porsche` can open every shoot below `Porsche`. A link assigned to `Commercial/Porsche/Taycan Launch` cannot browse back to the rest of the Porsche library.

:::tip[Use the narrowest useful folder]
Folder structure is part of PICR's access model. Assign the narrowest folder that contains everything the person needs.
:::

## Administrator accounts

An administrator account includes:

- Name, username, and password
- Enabled or disabled status
- Home folder
- Comment, rating, and flag permissions
- Optional ntfy notification settings

Administrators can manage galleries and create public links only within their folder tree. An administrator whose home folder is the media root has access to the entire library. A scoped administrator can create or manage accounts below their own scope, but cannot grant access above it.

Disabling an account stops it signing in without deleting its configuration. The original root administrator cannot be deleted.

Usernames do not need to be email addresses. The mobile app signs in through the same website as the web interface and supports authenticator and recovery codes. Passwords must contain at least eight characters.

## Public links

A public link normally looks like:

```text title="Example public link"
https://clients.example.com/s/smith-family-a7kd/
```

The value after `/s/` is the link ID. It must contain at least six characters and cannot contain PICR's reserved path characters. The editor can generate either a readable ID based on the folder or a random one.

To share a gallery in person, select **View QR code** beside **Copy link** in the link editor or in either links list. The recipient can scan it with their phone camera. Use **Copy** to paste the QR code as a PNG, or **Save image** to download the PNG for messages or print. Save a new or changed link ID before sharing its code.

Each link has:

- **Recipient name** — required and used in activity and notifications
- **Email** — optional reference information for the photographer
- **Link ID** — generated or customised before sharing
- **Enabled state** — immediately permits or denies gallery access
- **Passcode** — optional extra prompt before the gallery loads
- **Expiration** — optional date and time after which PICR rejects the link
- **Link mode** — final delivery or proofs only
- **Coming Soon mode** — optional waiting page before publication
- **Review permissions** — none, read, or edit

The recipient name matters even when several links point to the same folder: it lets access logs and notifications identify which link was used.

## Share a gallery before the photos are ready

Create the gallery folder and a public link. Links are published by default, so open the link editor's **Coming Soon** tab and turn on **Enable Coming Soon mode** before sharing its URL or QR code. Save the link to apply the change. Visitors then see a branded waiting page instead of the folder contents. Leave the message field blank to show the translated default text, or write your own message in its place. You can also add an optional estimated delivery date and time. The estimate appears in each visitor's local time with a countdown; seconds appear during the final 24 hours.

**Coming Soon stays on until you publish the link yourself.** Uploading photos and reaching the estimated time do not open the gallery. If the estimate passes, the page asks visitors to check back. Once the photos are ready, turn off **Enable Coming Soon mode** and save. An open waiting page checks periodically and can also be refreshed by its visitor.

Publication is set per public link. Other links to the same folder can remain published. Coming Soon does not change the selected final-delivery or proofs-only mode, passcode, expiry, or review permissions. A passcode is requested before the waiting page shows the gallery's details. Disabled and expired links still show their usual unavailable or expired screens.

:::caution[Previously shared media URLs]
Coming Soon blocks gallery and file API access through that public link. It cannot retract an independent media URL that someone already obtained. Use an empty folder and set Coming Soon before sharing the link when photos must remain unseen until release.
:::

## One link per recipient

Prefer a separate link for each person or team when you want to:

- See who opened or downloaded a gallery
- Give different passcodes, expiry dates, or review permissions
- Disable one recipient without affecting another
- Separate proofing from final delivery

If everyone deliberately shares the same access and identity, one link can be sent to the group instead.

## Passcodes and link IDs

The unguessable link ID is the primary access credential. A passcode adds another check, but it does not turn the link into a signed-in account.

Share the passcode separately when the gallery is sensitive. Use HTTPS so the link, passcode, and gallery traffic are encrypted in transit.

Changing a link ID changes the gallery URL. Copy and test the new URL before sending it again.

## Expiration, disabling, and deletion

- **Expiration** automatically rejects the link after the selected instant. The editor uses the administrator's local date and time.
- **Disable** is reversible and is useful for temporarily withdrawing access.
- **Delete** removes the public-link record from normal use.

:::caution[Access changes are not file recall]
These controls stop future gallery API access through that link. They do not retract files already downloaded or invalidate an independent media URL a recipient previously obtained.
:::

## Review permissions

The comment permission applies to comments, ratings, and approve/reject flags:

| Permission | Recipient experience                                       |
| ---------- | ---------------------------------------------------------- |
| **None**   | Review controls and existing review activity are hidden    |
| **Read**   | Existing review activity is visible, but cannot be changed |
| **Edit**   | Comments can be added and ratings or flags can be changed  |

See [Comments, ratings, and flags](/PICR/sharing/reviews/) for workflow details.

## Avatars and Gravatar

PICR uses [Gravatar](https://gravatar.com/) for account and recipient avatars when an email address is present. It hashes the normalised email address with SHA-256 before constructing the Gravatar request.

If no Gravatar is registered, PICR displays the person's initials with a generated colour.

## Test before sending

Open each finished public link in a private/incognito browser window. Confirm its folder scope, passcode, expiry, download mode, and review permissions without relying on your signed-in administrator session.
