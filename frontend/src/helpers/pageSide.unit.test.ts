import { afterEach, expect, test, vi } from 'vitest';
import { pageSide } from './pageSide';

const at = (pathname: string, base = 'http://localhost/') => {
  vi.stubGlobal('window', { location: { pathname } });
  vi.stubGlobal('document', { baseURI: base });
  return pageSide();
};

afterEach(() => {
  vi.unstubAllGlobals();
});

test.each(['', '/picr'])(
  'admin pages are the exact /admin namespace (base "%s")',
  (base) => {
    const baseURI = `http://localhost${base}/`;
    for (const path of [
      '/admin',
      '/admin/',
      '/admin/f/1',
      '/admin/app-sign-in',
    ])
      expect(at(`${base}${path}`, baseURI)).toEqual({ kind: 'admin' });
  },
);

test.each(['', '/picr'])('share links are link pages (base "%s")', (base) => {
  expect(at(`${base}/s/abc/1`, `http://localhost${base}/`)).toEqual({
    kind: 'link',
    uuid: 'abc',
  });
});

test.each(['', '/picr'])(
  'everything else belongs to neither side, so it makes no admin requests (base "%s")',
  (base) => {
    for (const path of [
      '/',
      '/ADMIN',
      '/Admin/f/1',
      '/administrator',
      '/app-sign-in',
      '/S/abc/1',
      '/unknown',
    ])
      expect(at(`${base}${path}`, `http://localhost${base}/`)).toEqual({
        kind: 'none',
      });
  },
);
