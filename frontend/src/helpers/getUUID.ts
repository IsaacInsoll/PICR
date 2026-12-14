import { matchPath } from 'react-router';
import { getBaseHrefPathname } from './baseHref';

export const getUUID = () => {
  const basePathname = getBaseHrefPathname();
  const path = basePathname ? `${basePathname}/s/:uuid/*` : '/s/:uuid/*';
  // Case-sensitive, like the server's routes (#150).
  const match = matchPath(
    { path, caseSensitive: true },
    window.location.pathname,
  );
  return match?.params['uuid'];
};
