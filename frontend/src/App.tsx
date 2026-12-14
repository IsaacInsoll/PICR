import { markAdminActivity } from './helpers/adminSession';
import { BrowserRouter, Route, Routes } from 'react-router';
import { NativeSignIn } from './pages/NativeSignIn';
import { HashNavigationProvider } from './hooks/useHashNavigation';
import { useAtomValue, useSetAtom } from 'jotai';
import { themeModeAtom } from './atoms/themeModeAtom';

import '@mantine/core/styles.css';
import '@mantine/dates/styles.css';
import '@mantine/notifications/styles.css';
// Imported after Mantine styles so app-global overrides win on source order.
import './global.css';

import {
  LoadingOverlay,
  MantineProvider,
  Portal,
  v8CssVariablesResolver,
} from '@mantine/core';
import { Notifications } from '@mantine/notifications';
import { DatesProvider } from '@mantine/dates';
import { theme } from './theme';
import { UserProvider } from './components/UserProvider';
import { Suspense, useEffect, useMemo, useRef } from 'react';
import { PicrErrorBoundary } from './components/PicrErrorBoundary';
import { lightboxRefAtom } from './atoms/lightboxRefAtom';
import { getBaseHrefPathname } from './helpers/baseHref';
import { fontFamilies } from './fonts.generated';
import { GlobalErrorOverlay } from './components/GlobalErrorOverlay';
import { normalizeFontKey } from '@shared/branding/fontRegistry';
import { DevBackendOverrideBanner } from './components/DevBackendOverrideBanner';
import { DownloadSharePromptHost } from './helpers/shareOrDownload';
import { VersionWatcher } from './components/VersionWatcher';
import { headingFontFamily } from './helpers/fontFamily';
import { useLanguage } from './i18n/useLanguage';
import { datesProviderSettingsFor } from './i18n/mantineDates';
import {
  GraphqlClientProvider,
  noClientKey,
} from './urql/GraphqlClientProvider';
import { PageNotFound } from './pages/PageNotFound';

const App = () => {
  useEffect(() => {
    window.addEventListener('pointerdown', markAdminActivity);
    window.addEventListener('keydown', markAdminActivity);
    return () => {
      window.removeEventListener('pointerdown', markAdminActivity);
      window.removeEventListener('keydown', markAdminActivity);
    };
  }, []);
  const customTheme = useAtomValue(themeModeAtom);
  const { catalogLanguage, formattingLocale } = useLanguage();
  const basePathname = getBaseHrefPathname();
  const mantineTheme = useMemo(
    () => ({
      ...theme,
      primaryColor: customTheme.primaryColor ?? undefined,
    }),
    [customTheme.primaryColor],
  );
  const forceColorScheme =
    customTheme.mode == null || customTheme.mode === 'auto'
      ? undefined
      : customTheme.mode;
  const datesSettings = useMemo(
    () => datesProviderSettingsFor(catalogLanguage, formattingLocale),
    [catalogLanguage, formattingLocale],
  );

  //we put a portal at the start, otherwise Mantine Modals will be hidden behind it
  const portal = useRef<HTMLDivElement>(null);
  const setPortal = useSetAtom(lightboxRefAtom);

  useEffect(() => {
    setPortal(portal);
  }, [setPortal, portal]);

  useEffect(() => {
    const key = normalizeFontKey(customTheme.headingFontKey);
    const family =
      key in fontFamilies
        ? fontFamilies[key as keyof typeof fontFamilies]
        : fontFamilies.default;
    document.documentElement.style.setProperty(
      '--picr-heading-font',
      headingFontFamily(family),
    );
  }, [customTheme.headingFontKey]);

  return (
    <BrowserRouter basename={basePathname || undefined}>
      <HashNavigationProvider>
        <MantineProvider
          theme={mantineTheme}
          cssVariablesResolver={v8CssVariablesResolver}
          forceColorScheme={forceColorScheme}
          defaultColorScheme={'auto'}
        >
          <DatesProvider settings={datesSettings}>
            <DevBackendOverrideBanner />
            <Portal className="lightbox-portal">
              <div ref={portal} />
            </Portal>
            <PicrErrorBoundary>
              <Suspense fallback={<PicrLoadingOverlay />}>
                <GraphqlClientProvider fallback={<PicrLoadingOverlay />}>
                  {(clientKey) => (
                    <Routes>
                      {/* REST only: it must keep its state across the
                          sign-in it hosts, which changes the client key. */}
                      <Route
                        path="/admin/app-sign-in"
                        caseSensitive
                        element={<NativeSignIn />}
                      />
                      {/* Remount per identity so no GraphQL view keeps
                          another identity's results (#150). Pages outside
                          `/admin` and `/s/` have no identity: no client, no
                          session restore, just the not-found page. */}
                      <Route
                        path="*"
                        element={
                          clientKey === noClientKey ? (
                            <PageNotFound />
                          ) : (
                            <UserProvider key={clientKey} />
                          )
                        }
                      />
                    </Routes>
                  )}
                </GraphqlClientProvider>
                <DownloadSharePromptHost />
                <Notifications pauseResetOnHover="notification" />
              </Suspense>
            </PicrErrorBoundary>
            <GlobalErrorOverlay />
            <VersionWatcher />
          </DatesProvider>
        </MantineProvider>
      </HashNavigationProvider>
    </BrowserRouter>
  );
};

export default App;

const PicrLoadingOverlay = () => {
  return (
    <LoadingOverlay
      visible={true}
      zIndex={1000}
      overlayProps={{ radius: 'sm', blur: 2 }}
      loaderProps={{ size: 'xl' }}
    />
  );
};
