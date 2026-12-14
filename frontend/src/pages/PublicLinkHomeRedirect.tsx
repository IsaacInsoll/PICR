import { Navigate, useParams } from 'react-router';
import { useMe } from '../hooks/useMe';
import { LoadingIndicator } from '../components/LoadingIndicator';
import { PageNotFound } from './PageNotFound';

// A public link URL with no folder id (`/s/<uuid>`) is what people end up with
// when they copy the Link ID out of the admin UI by hand rather than using
// 'Copy Link'. Send them to the link's home folder instead of the 'page not
// found' screen. Links that don't exist, are disabled, or have expired never
// reach here: the passcode gate in UserProvider short-circuits the router and
// renders 'Gallery unavailable' or the expired-link screen first.
export const PublicLinkHomeRedirect = () => {
  const { uuid } = useParams<{ uuid: string }>();
  const me = useMe();
  // `/` is the admin area; a gallery visitor never belongs there (#150).
  if (!uuid) return <PageNotFound />;
  if (!me) return <LoadingIndicator size="large" />;
  return <Navigate to={`/s/${uuid}/${me.folderId}`} replace />;
};
