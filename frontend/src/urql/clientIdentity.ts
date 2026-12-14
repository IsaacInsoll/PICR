import {
  currentAdminPrincipal,
  currentAdminSessionGeneration,
} from '../helpers/adminSession';
import { publicLinkPasscodeVersion } from '../helpers/publicLinkPasscode';

/**
 * Who a GraphQL client acts for (#150). Each identity gets its own client,
 * endpoint binding and Graphcache, so results never cross between the admin
 * and a share link, or between share links, sign-ins and passcodes.
 *
 * - admin: one account within one sign-in. Token rotation keeps both;
 *   explicit login and logout advance the generation, and a refresh that
 *   returns another account (signed in from another tab, which replaced the
 *   shared refresh cookie) changes the principal. `principal` is '' when
 *   signed out.
 * - link: one share link with one stored-passcode version.
 */
export type ClientIdentity =
  | { kind: 'admin'; generation: number; principal: string }
  | { kind: 'link'; uuid: string; passcodeVersion: number };

export const clientKey = (identity: ClientIdentity): string =>
  identity.kind === 'admin'
    ? `admin:${identity.generation}:${identity.principal}`
    : `link:${identity.uuid}:${identity.passcodeVersion}`;

/**
 * Whether this identity still describes the browser's current state. Results
 * and credentials from a superseded identity (an older sign-in, or a passcode
 * that has since changed) are ignored.
 */
export const isCurrentIdentity = (identity: ClientIdentity): boolean =>
  identity.kind === 'admin'
    ? identity.generation === currentAdminSessionGeneration() &&
      identity.principal === currentAdminPrincipal()
    : identity.passcodeVersion === publicLinkPasscodeVersion(identity.uuid);

/** True when `next` replaces `previous`, which can then be discarded. */
export const supersedes = (
  next: ClientIdentity,
  previous: ClientIdentity,
): boolean => {
  if (next.kind === 'admin' && previous.kind === 'admin')
    return (
      next.generation !== previous.generation ||
      next.principal !== previous.principal
    );
  if (next.kind === 'link' && previous.kind === 'link')
    return (
      next.uuid === previous.uuid &&
      next.passcodeVersion !== previous.passcodeVersion
    );
  return false;
};
