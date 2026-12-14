import { atom, getDefaultStore } from 'jotai';
import {
  galleryPasscodeHeader,
  normalizeGalleryPasscode,
} from '@shared/auth/galleryPasscode';

const storageKey = (uuid: string) => `picr:gallery-passcode:${uuid}`;

/**
 * Bumped for a link whenever its stored passcode is set, changed or cleared.
 * A share link's GraphQL client is bound to one version (#150), so a new
 * passcode gets a new client instead of an old client sending stale
 * credentials. The passcode itself never appears in a client key.
 */
export const publicLinkPasscodeVersionsAtom = atom<Record<string, number>>({});

const store = getDefaultStore();

export const publicLinkPasscodeVersion = (uuid: string): number =>
  store.get(publicLinkPasscodeVersionsAtom)[uuid] ?? 0;

const bumpPasscodeVersion = (uuid: string) => {
  store.set(publicLinkPasscodeVersionsAtom, (versions) => ({
    ...versions,
    [uuid]: (versions[uuid] ?? 0) + 1,
  }));
};

export const getPublicLinkPasscode = (uuid: string): string | null => {
  if (typeof window === 'undefined') return null;
  return normalizeGalleryPasscode(
    window.sessionStorage.getItem(storageKey(uuid)),
  );
};

export const setPublicLinkPasscode = (uuid: string, passcode: string) => {
  if (typeof window === 'undefined') return;
  const normalized = normalizeGalleryPasscode(passcode);
  if (normalized) {
    window.sessionStorage.setItem(storageKey(uuid), normalized);
  } else {
    window.sessionStorage.removeItem(storageKey(uuid));
  }
  bumpPasscodeVersion(uuid);
};

export const clearPublicLinkPasscode = (uuid: string) => {
  if (typeof window === 'undefined') return;
  window.sessionStorage.removeItem(storageKey(uuid));
  bumpPasscodeVersion(uuid);
};

export const publicLinkPasscodeHeader = galleryPasscodeHeader;
