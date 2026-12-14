import { useEffect, useState, type ReactNode } from 'react';
import { useAtomValue } from 'jotai';
import { useLocation } from 'react-router';
import { Provider as URQLProvider, type Client } from 'urql';
import {
  adminSessionGenerationAtom,
  authKeyAtom,
  useSessionKey,
} from '../atoms/authAtom';
import {
  adminSessionPrincipal,
  ensureAdminSessionRestored,
} from '../helpers/adminSession';
import { pageSide } from '../helpers/pageSide';
import { publicLinkPasscodeVersionsAtom } from '../helpers/publicLinkPasscode';
import { createClient } from '../urqlClient';
import { clientKey, supersedes, type ClientIdentity } from './clientIdentity';

type Entry = { identity: ClientIdentity; client: Client };
const clients = new Map<string, Entry>();

/**
 * One client per identity, kept so the admin cache survives admin → gallery →
 * admin navigation and token rotation. A superseded identity's client (an
 * older sign-in, a link's previous passcode) is discarded.
 */
export const clientForIdentity = (
  identity: ClientIdentity,
  sessionKey: string,
): Client => {
  for (const [key, entry] of clients) {
    if (supersedes(identity, entry.identity)) clients.delete(key);
  }
  const key = clientKey(identity);
  let entry = clients.get(key);
  if (!entry) {
    entry = { identity, client: createClient(identity, sessionKey) };
    clients.set(key, entry);
  }
  return entry.client;
};

/** The key `children` receives on a page with no identity. */
export const noClientKey = 'none';

/** Test helper. */
export const resetGraphqlClients = () => clients.clear();

/**
 * Provides the client for the current page's identity: the share link's on
 * `/s/<uuid>/...`, the admin's current sign-in under `/admin`, and none
 * elsewhere (the not-found page). `children` receives the client key, or
 * `noClientKey`; keying the GraphQL views by it remounts them when the
 * identity changes, so no component keeps results from another identity.
 * Don't key REST-only screens that host a sign-in (`NativeSignIn`): signing in
 * changes the key, and they must keep their state across it.
 *
 * The admin session is restored on the first visit to the admin side only.
 * Gallery pages make no admin requests, so a reverse proxy guarding the admin
 * routes never prompts a gallery visitor.
 */
export const GraphqlClientProvider = ({
  children,
  fallback,
}: {
  children: (clientKey: string) => ReactNode;
  fallback: ReactNode;
}) => {
  useLocation(); // Re-render on navigation: the identity follows the URL.
  const side = pageSide();
  const generation = useAtomValue(adminSessionGenerationAtom);
  // Re-renders on every token rotation, but the principal (and so the client)
  // only changes when the account does.
  const principal = adminSessionPrincipal(useAtomValue(authKeyAtom));
  const passcodeVersions = useAtomValue(publicLinkPasscodeVersionsAtom);
  const sessionKey = useSessionKey();
  const [adminRestored, setAdminRestored] = useState(false);
  const onAdminSide = side.kind === 'admin';

  useEffect(() => {
    if (!onAdminSide || adminRestored) return;
    let mounted = true;
    void ensureAdminSessionRestored().finally(() => {
      if (mounted) setAdminRestored(true);
    });
    return () => {
      mounted = false;
    };
  }, [onAdminSide, adminRestored]);

  if (side.kind === 'none') return children(noClientKey);
  if (onAdminSide && !adminRestored) return fallback;

  const identity: ClientIdentity =
    side.kind === 'link'
      ? {
          kind: 'link',
          uuid: side.uuid,
          passcodeVersion: passcodeVersions[side.uuid] ?? 0,
        }
      : { kind: 'admin', generation, principal };
  const client = clientForIdentity(identity, sessionKey);
  const key = clientKey(identity);

  return <URQLProvider value={client}>{children(key)}</URQLProvider>;
};
