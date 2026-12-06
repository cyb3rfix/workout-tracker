import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { lazy, StrictMode, Suspense } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter, Route, Routes } from 'react-router-dom';
import { ApiError } from './api/client';
import { AppShell } from './components/AppShell';
import { GuestOnly, RequireRole, RootRedirect } from './components/Guards';
import { ToastProvider } from './components/Toast';
import { I18nProvider } from './i18n/I18nProvider';
import './index.css';
import { AuthProvider, ME_KEY } from './lib/auth';
import { SyncProvider } from './offline/SyncProvider';
import { UpdatePrompt } from './components/SyncStatus';
import { registerServiceWorker } from './pwa';
import { AdminDashboardPage } from './pages/admin/AdminDashboardPage';
import { AdminExercisesPage } from './pages/admin/AdminExercisesPage';
import { AdminUsersPage } from './pages/admin/AdminUsersPage';
import { AccountPage } from './pages/AccountPage';
import { DashboardPage } from './pages/DashboardPage';
import { LoginPage } from './pages/LoginPage';
import { NotFoundPage } from './pages/NotFoundPage';
import { RegisterPage } from './pages/RegisterPage';
import { SettingsPage } from './pages/SettingsPage';
import { Spinner } from './components/ui';

// Charts are heavy; load them only when the progress page is opened.
const ProfilePage = lazy(() => import('./pages/ProfilePage').then((m) => ({ default: m.ProfilePage })));

const queryClient: QueryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 30_000,
      refetchOnWindowFocus: true,
      retry: (count, err) => !(err instanceof ApiError && err.status < 500) && count < 2,
      // Most reads are answered from the device (src/offline/repo.ts); the default "online" mode would
      // pause them whenever the browser reports no network.
      networkMode: 'always',
    },
    mutations: { networkMode: 'always' },
  },
});

registerServiceWorker();

// An expired or revoked session anywhere sends the user back to sign in.
queryClient.getQueryCache().subscribe((event) => {
  const err = event.query.state.error;
  if (event.type === 'updated' && err instanceof ApiError && err.status === 401) {
    if (event.query.queryKey[0] !== ME_KEY[0]) void queryClient.invalidateQueries({ queryKey: ME_KEY, exact: true });
  }
});

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <I18nProvider>
        <ToastProvider>
          <AuthProvider>
            <SyncProvider>
            <UpdatePrompt />
            <BrowserRouter>
              <Routes>
                <Route path="/" element={<RootRedirect />} />
                <Route path="/login" element={<GuestOnly><LoginPage portal="user" /></GuestOnly>} />
                <Route path="/admin/login" element={<GuestOnly><LoginPage portal="admin" /></GuestOnly>} />
                <Route path="/register" element={<GuestOnly><RegisterPage /></GuestOnly>} />
                <Route path="/change-password" element={<RootRedirect />} />
                <Route path="/admin" element={<RootRedirect />} />

                <Route element={<RequireRole role="USER"><AppShell /></RequireRole>}>
                  <Route path="/dashboard" element={<DashboardPage />} />
                  <Route path="/profile" element={<Suspense fallback={<Spinner />}><ProfilePage /></Suspense>} />
                  <Route path="/settings" element={<SettingsPage />} />
                </Route>

                <Route element={<RequireRole role="ADMIN"><AppShell /></RequireRole>}>
                  <Route path="/admin/dashboard" element={<AdminDashboardPage />} />
                  <Route path="/admin/exercises" element={<AdminExercisesPage />} />
                  <Route path="/admin/users" element={<AdminUsersPage />} />
                  <Route path="/admin/profile" element={<AccountPage />} />
                </Route>

                <Route path="*" element={<NotFoundPage />} />
              </Routes>
            </BrowserRouter>
            </SyncProvider>
          </AuthProvider>
        </ToastProvider>
      </I18nProvider>
    </QueryClientProvider>
  </StrictMode>,
);
