import { useSyncExternalStore } from 'react';
import { NavLink, Outlet } from 'react-router-dom';

import { getOrgOverride, onOrgOverrideChange, setOrgOverride } from '../api/client';
import { useOrganizations } from '../api/hooks';
import type { User } from '../api/types';

export default function AppLayout({ user, organisationNotice, dismissOrganisationNotice }: {
  user: User | null;
  organisationNotice: string;
  dismissOrganisationNotice: () => void;
}) {
  const navItem =
    'min-w-0 flex-1 px-1 py-3 text-center text-sm font-medium border-t-2 border-transparent';
  const navActive = 'border-pitch text-ink';
  const navInactive = 'text-ink2';

  const isAdmin = user?.role === 'admin';
  const override = useSyncExternalStore(onOrgOverrideChange, getOrgOverride);
  const orgsQ = useOrganizations(isAdmin ?? false);
  const overrideOrg = isAdmin && override ? orgsQ.data?.find((o) => o.id === override) : null;

  return (
    <div className="flex h-full flex-col">
      {overrideOrg && (
        <div className="flex items-center justify-between bg-accent px-3 py-1.5 text-xs text-white">
          <span>
            Current organisation: <span className="font-semibold">{overrideOrg.name}</span>
          </span>
          <button
            onClick={() => setOrgOverride(null)}
            className="rounded bg-white/20 px-2 py-0.5 font-medium hover:bg-white/30"
          >
            Back to my organisation
          </button>
        </div>
      )}
      {organisationNotice && (
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line bg-paper px-3 py-2 text-sm" role="status">
          {organisationNotice}
          <button type="button" className="underline" onClick={dismissOrganisationNotice}>Dismiss</button>
        </div>
      )}
      <main className="flex-1 overflow-hidden">
        <Outlet />
      </main>
      <nav className="grid grid-cols-3 sm:flex sm:flex-wrap border-t border-line bg-surface pb-[env(safe-area-inset-bottom)]">
        <NavLink
          to="/"
          end
          className={({ isActive }) => `${navItem} ${isActive ? navActive : navInactive}`}
        >
          Game
        </NavLink>
        {user && <>
          <NavLink to="/office" className={({ isActive }) => `${navItem} ${isActive ? navActive : navInactive}`}>Queue</NavLink>
          <NavLink to="/tournaments" className={({ isActive }) => `${navItem} ${isActive ? navActive : navInactive}`}>Tournaments</NavLink>
        </>}
        <NavLink
          to="/stats"
          className={({ isActive }) => `${navItem} ${isActive ? navActive : navInactive}`}
        >
          Stats
        </NavLink>
        {user && (user.role === 'admin' || user.role === 'moderator') && (
          <NavLink
            to="/admin/users"
            className={({ isActive }) => `${navItem} ${isActive ? navActive : navInactive}`}
          >
            Admin
          </NavLink>
        )}
        {user ? (
          <NavLink
            to={`/stats/users/${user.id}`}
            className={({ isActive }) => `${navItem} ${isActive ? navActive : navInactive}`}
          >
            Profile
          </NavLink>
        ) : (
          <NavLink
            to="/login"
            className={({ isActive }) => `${navItem} ${isActive ? navActive : navInactive}`}
          >
            Sign in
          </NavLink>
        )}
      </nav>
    </div>
  );
}
