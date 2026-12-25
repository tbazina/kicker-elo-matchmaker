// SPDX-FileCopyrightText: 2026 tbazina
// SPDX-License-Identifier: MIT

import { useEffect, useState } from 'react';
import { useQuery } from '@tanstack/react-query';

import { ApiError, api, readOrgOverride, setOrgOverride } from './client';
import type { useMe } from './hooks';
import type { Organization } from './types';

export function useRestoreOrganisation(session: ReturnType<typeof useMe>, enabled: boolean) {
  const [restoring, setRestoring] = useState(() => readOrgOverride() !== null);
  const [notice, setNotice] = useState('');
  const saved = restoring ? readOrgOverride() : null;
  const { data: user, isSuccess: confirmed, refetch } = session;
  const canRestore = confirmed && !!saved && saved.accountId === user?.id && user.role === 'admin';
  const organizations = useQuery({
    queryKey: ['restore-organisation', user?.id, saved?.orgId],
    queryFn: () => api.get<Organization[]>('/api/organizations', null),
    enabled: enabled && canRestore,
    retry: false,
  });
  const denied = organizations.error instanceof ApiError &&
    [401, 403].includes(organizations.error.status);

  useEffect(() => {
    if (!enabled || !confirmed || !saved) return;
    if (canRestore && !organizations.isSuccess && !denied) return;

    if (canRestore && organizations.data?.some(({ id }) => id === saved.orgId)) {
      setOrgOverride(saved.orgId, saved.accountId);
    } else {
      setOrgOverride(null);
      if (user?.id === saved.accountId) {
        setNotice('The saved organisation is unavailable. You’re in your own organisation.');
      }
      if (denied) void refetch();
    }
    setRestoring(false);
  }, [enabled, confirmed, saved, canRestore, organizations.data, organizations.isSuccess,
    denied, refetch, user?.id]);

  function returnHome() {
    setOrgOverride(null);
    setRestoring(false);
  }

  return {
    restoring: enabled && !!saved,
    failed: session.isError || organizations.isError,
    retry: session.isError ? refetch : organizations.refetch,
    returnHome,
    notice,
    dismissNotice: () => setNotice(''),
  };
}
