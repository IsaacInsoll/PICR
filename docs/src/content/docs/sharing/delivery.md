---
title: Proofing and delivery
description: Choose whether recipients can download files and understand the limits of browser-based proofing.
---

Each public link has a mode that matches one of two common stages in a photography workflow.

| Mode               | Intended use                                                     | PICR download controls                            |
| ------------------ | ---------------------------------------------------------------- | ------------------------------------------------- |
| **Proofs only**    | Selection, comments, ratings, and approval before final delivery | Hidden; folder ZIP generation is rejected         |
| **Final delivery** | Delivering files the recipient is allowed to save                | Individual and folder ZIP downloads are available |

Change the mode by editing the public link. Other links to the same folder keep their own mode.

## Proofs only

Proof mode removes PICR's normal individual download buttons, folder ZIP action, drag behaviour, and direct-original source from the lightbox. The backend also rejects a proof link that attempts to generate a ZIP.

:::caution[Proofing mode is not DRM]
This discourages casual downloading and keeps the interface focused on review. It is not digital rights management. Anything rendered by a web browser can potentially be captured, and previously obtained media URLs are not revoked when a link changes mode.

Use proof-sized exports, watermarks, or other workflow controls when the consequence of copying is significant. Do not rely on a browser control as a guarantee that pixels cannot be saved.
:::

## Final delivery

Final-delivery links can download:

- An individual original from the file menu or full-screen viewer
- The current folder as a ZIP from the folder menu

ZIP creation runs in the background. PICR reuses a generated archive while the folder contents remain unchanged and creates a new one when necessary.

ZIPs bundle the originals without applying another compression pass. This avoids
extra compression work for photo and video files that are already compressed;
the files inside the ZIP are unchanged.

PICR creates one ZIP at a time to limit CPU and disk pressure. Keep the gallery
open while its archive is queued or being prepared. Failed jobs show a reason
instead of a progress spinner for the browser that requested the download. Close
the alert to dismiss it; after resolving the server problem, choose
**Download** again to retry. The archive is published only when every source
file has been added and the cache write has finished.

An original can still be downloaded when PICR cannot generate its preview,
including camera RAW files displayed as generic files.

On iPhone and iPad, PICR uses the native share sheet for supported photos and videos so the recipient can choose **Save Image**, **Save Video**, or another destination. ZIP and other generic downloads use the browser's normal file-saving flow.

## Deliver a reviewed selection

A common workflow is:

1. Create a proofs-only link with **Edit** review permission.
2. Ask the recipient to rate or approve the wanted files.
3. Filter the gallery to that selection as a signed-in user.
4. Export the selection to Lightroom, or place the finished files in a delivery folder.
5. Create a final-delivery link for the finished folder, or change the existing link mode when the same folder is appropriate.

Keeping proofs and finished files in separate folders makes it easier to preserve a clear delivery boundary and prevents accidental access to working exports.

## Downloads and activity

PICR records folder ZIP generation as download activity for the public link and can notify eligible signed-in users. Repeated identical activity is deduplicated to avoid log and notification spam.

:::note[Apply access controls before sharing]
Direct media delivery is content-addressed for caching and performance. Disabling or expiring a gallery link prevents future gallery navigation, but does not recall a raw media URL or file already received.
:::

## Delivery checklist

Before sending a final link, test it in a private/incognito browser and confirm:

- The link opens the intended folder and descendants only
- The link is in **Final delivery** mode
- Individual and ZIP downloads work
- The folder contains only files intended for delivery
- Passcode and expiration settings are correct
- The public `BASE_URL` uses HTTPS and points to the expected host

## Download selected files

Visitors with download access can take just the files they want. The **Download**
button offers **Download all** for the whole folder and **Choose photos** for a
selection. Signed-in users find **Choose photos** in the folder's **⋯** menu.

1. Choose **Download**, then **Choose photos**, and tap the circle on each photo
   you want. Tapping the photo itself still opens it, where you can choose
   **Select** while moving between photos. In the list view, tap anywhere on a
   row to select it. On a computer, hold **Shift** and click to select everything
   between two photos.
2. Choose **View selected** to check the selection. **Show all** returns to the
   gallery.
3. Choose **Download** in the selection bar to download the selected originals as
   a ZIP. The main **Download** menu also offers **Download selected**.
4. Close the selection bar to return to the normal gallery. Your selection is
   kept for the next time.

On iPhones and iPads, smaller selections of photos also offer **Save or share**.
When the photos are ready, tap **Save to Photos** to open the share sheet.

Each folder remembers its own selection in the visitor's browser, including after
a download or closing the tab. **Clear** in the selection bar removes it.

ZIPs of selected files are temporary. PICR deletes them from its cache after 30
minutes without use, and creates them again if needed. If you use download
notifications, they say how many files were selected.
