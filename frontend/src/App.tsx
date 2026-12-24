import { lazy, Suspense } from 'react';
import { Navigate, Route, Routes, useLocation } from 'react-router-dom';

import { useAppConfig, useMe } from './api/hooks';
import { useRestoreOrganisation } from './api/restoreOrganisation';
import LoginPage from './auth/LoginPage';
import SetPasswordPage from './auth/SetPasswordPage';
import AppLayout from './layout/AppLayout';
import MatchBuilderPage from './match/MatchBuilderPage';
import GamesListPage from './stats/GamesListPage';
import PlayPage from './play/PlayPage';
import AdminUsersPage from './admin/AdminUsersPage';

const StatsPage = lazy(() => import('./stats/StatsPage'));
const UserProfilePage = lazy(() => import('./stats/UserProfilePage'));

export default function App() {
  const me = useMe();
  const config = useAppConfig();
  const location = useLocation();
  const isPublic = location.pathname === '/login' || location.pathname.startsWith('/set-password');
  const organisation = useRestoreOrganisation(me, !isPublic);

  if (me.isLoading || config.isLoading) {
    return (
      <div className="flex h-full items-center justify-center text-ink2">Loading …</div>
    );
  }

  if (organisation.restoring) {
    return organisation.failed ? (
      <div className="mx-auto max-w-md space-y-3 p-4" role="alert">
        <p>Could not verify the saved organisation.</p>
        <div className="flex flex-wrap gap-3">
          <button type="button" className="underline" onClick={() => organisation.retry()}>Try again</button>
          <button type="button" className="underline" onClick={organisation.returnHome}>Back to my organisation</button>
        </div>
      </div>
    ) : <p className="p-4" role="status">Restoring your organisation …</p>;
  }

  const user = me.data ?? null;
  const publicMode = config.data?.public_mode ?? false;

  if (!user && !isPublic && !publicMode) {
    return <Navigate to="/login" replace state={{ from: location }} />;
  }

  return (
    <Routes>
      <Route path="/login" element={<LoginPage />} />
      <Route path="/set-password" element={<SetPasswordPage />} />
      <Route path="/" element={<AppLayout user={user} organisationNotice={organisation.notice} dismissOrganisationNotice={organisation.dismissNotice} />}>
        <Route index element={<MatchBuilderPage />} />
        <Route path="office" element={user ? <PlayPage office /> : <Navigate to="/login" />} />
        <Route path="tournaments" element={user ? <PlayPage /> : <Navigate to="/login" />} />
        <Route path="stats" element={<Suspense fallback={<p className="p-4">Loading …</p>}><StatsPage /></Suspense>} />
        <Route path="stats/games" element={<GamesListPage />} />
        <Route path="stats/users/:userId" element={<Suspense fallback={<p className="p-4">Loading …</p>}><UserProfilePage /></Suspense>} />
        <Route path="admin/users" element={<AdminUsersPage />} />
        <Route path="*" element={<Navigate to="/" replace />} />
      </Route>
    </Routes>
  );
}
