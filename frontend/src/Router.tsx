import { lazy } from 'react';
import { Route, Routes } from 'react-router';
import { PublicLinkHomeRedirect } from './pages/PublicLinkHomeRedirect';
import { adminFolderRoute, publicFolderRoute } from './helpers/folderRoutes';
import { onAdminPage } from './helpers/pageSide';

const Dashboard = lazy(() =>
  import('./pages/Dashboard').then((module) => ({
    default: module.Dashboard,
  })),
);
const LoginForm = lazy(() =>
  import('./pages/LoginForm').then((module) => ({
    default: module.LoginForm,
  })),
);
const PageNotFound = lazy(() =>
  import('./pages/PageNotFound').then((module) => ({
    default: module.PageNotFound,
  })),
);
const ParticleBackground = lazy(() =>
  import('./components/ParticleBackground').then((module) => ({
    default: module.ParticleBackground,
  })),
);
const Settings = lazy(() =>
  import('./pages/management/Settings').then((module) => ({
    default: module.Settings,
  })),
);
const ViewFolder = lazy(() =>
  import('./pages/ViewFolder').then((module) => ({
    default: module.ViewFolder,
  })),
);

export interface FolderRouteParams {
  folderId: string;
  fileId?: 'manage' | 'activity' | string;
}

//note: if adding public paths not starting with `/s/:uuid/*` then edit getUUID below as urqlClient.ts depends on it
export const Router = ({ loggedIn }: { loggedIn: boolean }) => {
  // Only the admin side ever shows the login form; a share link's unknown
  // page is just not found.
  const showLogin = !loggedIn && onAdminPage();
  return (
    <Routes>
      <Route path={publicFolderRoute} caseSensitive element={<ViewFolder />} />
      <Route
        path="/s/:uuid"
        caseSensitive
        element={<PublicLinkHomeRedirect />}
      />
      {loggedIn ? (
        <>
          <Route
            path={adminFolderRoute}
            caseSensitive
            element={<ViewFolder />}
          />
          <Route
            path="/admin/settings/:tab?/:slug?"
            caseSensitive
            element={<Settings />}
          />
          <Route path="/admin" caseSensitive element={<Dashboard />} />
        </>
      ) : null}
      <Route
        path="*"
        element={
          showLogin ? (
            <>
              <ParticleBackground />
              <LoginForm />
            </>
          ) : (
            <PageNotFound />
          )
        }
      />
    </Routes>
  );
};
