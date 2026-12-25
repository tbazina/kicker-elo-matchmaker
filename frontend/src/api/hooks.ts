import { useMemo, useSyncExternalStore } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ApiError, api, getOrgOverride, onOrgOverrideChange, setOrgOverride } from './client';
import type {
  AppConfig,
  BalanceResult,
  GlobalStats,
  LeaderboardMode,
  Match,
  MatchList,
  ManualScore,
  ManualStatus,
  MatchPlayerInput,
  Mode,
  Organization,
  PreviewResult,
  Role,
  Settings,
  User,
  UserCreateResult,
  UserStats,
} from './types';

export const useAppConfig = () =>
  useQuery<AppConfig>({
    queryKey: ['app-config'],
    queryFn: () => api.get<AppConfig>('/api/config'),
    staleTime: Infinity,
  });

export const useMe = () =>
  useQuery<User | null>({
    queryKey: ['me'],
    queryFn: async () => {
      try {
        return await api.get<User>('/api/auth/me', null);
      } catch (e) {
        if (e instanceof ApiError && e.status === 401) return null;
        throw e;
      }
    },
    retry: false,
    staleTime: 60_000,
  });

export function useOrganisationScope() {
  const { data: user } = useMe();
  const selectedOrg = useSyncExternalStore(onOrgOverrideChange, getOrgOverride);
  const override = user?.role === 'admin' ? selectedOrg : null;
  const orgId = override ?? user?.organization_id ?? 1;
  return { key: `${user?.id ?? 'guest'}:${orgId}`, override };
}

export const useLogin = () => {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (vars: { name: string; password: string }) =>
      api.post<User>('/api/auth/login', vars),
    onSuccess: (user) => {
      setOrgOverride(null);
      qc.setQueryData(['me'], user);
    },
  });
};

export const useLogout = () => {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: () => api.post<{ ok: boolean }>('/api/auth/logout'),
    onSuccess: () => {
      setOrgOverride(null);
      qc.setQueryData(['me'], null);
      qc.invalidateQueries();
    },
  });
};

export function useUsers(includePending = false) {
  const scope = useOrganisationScope();
  return useQuery({
    queryKey: ['users', scope.key, includePending],
    queryFn: () => api.get<User[]>(includePending ? '/api/users?include_pending=true' : '/api/users', scope.override),
    refetchInterval: includePending ? 3000 : false,
  });
}

export const useCreateUser = () => {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (vars: {
      name: string;
      role?: Role;
      password?: string;
    }) => api.post<UserCreateResult>('/api/users', vars),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['users'] }),
  });
};

export const useDeleteUser = () => {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: number) => api.delete<{ pending: boolean } | undefined>(`/api/users/${id}`),
    onSuccess: () => {
      for (const key of ['users', 'play', 'leaderboard', 'manual-status', 'global-stats']) {
        qc.invalidateQueries({ queryKey: [key] });
      }
    },
  });
};

export const useUpdateUser = () => {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (vars: { id: number } & Partial<Pick<User, 'name' | 'role'>>) =>
      api.patch<User>(`/api/users/${vars.id}`, vars),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['users'] }),
  });
};

export const useResetPasswordLink = () =>
  useMutation({
    mutationFn: (id: number) =>
      api.post<{ password_set_url: string }>(`/api/users/${id}/password-link`),
  });

export const useChangePassword = () =>
  useMutation({
    mutationFn: (vars: { id: number; current_password?: string; new_password: string }) =>
      api.post<{ ok: boolean }>(`/api/users/${vars.id}/password`, {
        current_password: vars.current_password,
        new_password: vars.new_password,
      }),
  });

export const useUploadAvatar = () => {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (vars: { id: number; file: File }) => {
      const fd = new FormData();
      fd.append('file', vars.file);
      return api.postForm<User>(`/api/users/${vars.id}/avatar`, fd);
    },
    onSuccess: (user) => {
      qc.invalidateQueries({ queryKey: ['users'] });
      qc.setQueryData(['me'], (prev: User | null | undefined) =>
        prev && prev.id === user.id ? user : prev,
      );
    },
  });
};

export const useDeleteAvatar = () => {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: number) => api.delete<User>(`/api/users/${id}/avatar`),
    onSuccess: (user) => {
      qc.invalidateQueries({ queryKey: ['users'] });
      qc.setQueryData(['me'], (prev: User | null | undefined) =>
        prev && prev.id === user.id ? user : prev,
      );
    },
  });
};

export const useSetPassword = () =>
  useMutation({
    mutationFn: (vars: { token: string; new_password: string }) =>
      api.post<{ ok: boolean }>('/api/password/set', vars),
  });

export const usePasswordTokenLookup = (token: string | null) =>
  useQuery({
    queryKey: ['password-lookup', token],
    queryFn: () => api.post<User>('/api/password/lookup', { token }),
    enabled: !!token,
    retry: false,
  });

export function usePerformanceOptions(enabled = true) {
  const scope = useOrganisationScope();
  return useQuery({
    queryKey: ['performance-options', scope.key], enabled,
    queryFn: () => api.get<{ events: { id: number; name: string }[]; tables: string[] }>(
      '/api/stats/performance/options', scope.override,
    ),
  });
}

export const useMatches = (
  opts: { userId?: number; mode?: Mode; limit?: number; offset?: number; eventId?: number; table?: string; after?: string; before?: string; enabled?: boolean } = {},
) => {
  const scope = useOrganisationScope();
  const { userId, mode, limit = 50, offset = 0, eventId, table, after, before } = opts;
  return useQuery({
    queryKey: ['matches', scope.key, { userId, mode, limit, offset, eventId, table, after, before }],
    queryFn: () => {
      const qs = new URLSearchParams({ limit: String(limit), offset: String(offset) });
      if (userId) qs.set('user_id', String(userId));
      if (mode) qs.set('mode', mode);
      if (eventId) qs.set('event_id', String(eventId));
      if (table) qs.set('table', table);
      if (after) qs.set('after', after);
      if (before) qs.set('before', before);
      return api.get<MatchList>(`/api/matches?${qs.toString()}`, scope.override);
    },
    enabled: opts.enabled,
    placeholderData: (prev, previousQuery) => previousQuery?.queryKey[1] === scope.key ? prev : undefined,
  });
};

export const useManualStatus = (scope: ReturnType<typeof useOrganisationScope>) =>
  useQuery({
    queryKey: ['manual-status', scope.key],
    queryFn: () => api.get<ManualStatus>('/api/matches/manual-status', scope.override),
    refetchInterval: 3000,
    retry: false,
  });

export const useCreateMatch = (scope: ReturnType<typeof useOrganisationScope>) => {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (vars: ManualScore) => api.post<Match>('/api/matches', vars, scope.override),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['matches'] });
      qc.invalidateQueries({ queryKey: ['users'] });
      qc.invalidateQueries({ queryKey: ['settings'] });
      qc.invalidateQueries({ queryKey: ['performance'] });
      qc.invalidateQueries({ queryKey: ['performance-options'] });
    },
  });
};

export function useBalance() {
  const scope = useOrganisationScope();
  return useMutation({
    mutationFn: (vars: { player_ids: number[] }) =>
      api.post<BalanceResult>('/api/balance', vars, scope.override),
  });
}

export function usePreview() {
  const scope = useOrganisationScope();
  return useMutation({
    mutationFn: (vars: { mode: Mode; goals_to_win: number; players: MatchPlayerInput[] }) =>
      api.post<PreviewResult>('/api/preview', vars, scope.override),
  });
}

export function useSettings() {
  const scope = useOrganisationScope();
  return useQuery({
    queryKey: ['settings', scope.key],
    queryFn: () => api.get<Settings>('/api/settings', scope.override),
    refetchOnMount: 'always',
    refetchOnWindowFocus: true,
  });
}

export const useUpdateSettings = () => {
  const qc = useQueryClient();
  const scope = useOrganisationScope();
  return useMutation({
    mutationFn: (vars: { default_goals_to_win: number }) =>
      api.put<Settings>('/api/settings', vars, scope.override),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['settings'] }),
  });
};

export function useLeaderboard(mode: LeaderboardMode) {
  const scope = useOrganisationScope();
  return useQuery({
    queryKey: ['leaderboard', scope.key, mode],
    queryFn: () => api.get<User[]>(`/api/stats/leaderboard?mode=${mode}`, scope.override),
  });
}

export function useUserStats(userId: number) {
  const scope = useOrganisationScope();
  return useQuery({
    queryKey: ['user-stats', scope.key, userId],
    queryFn: () => api.get<UserStats>(`/api/stats/users/${userId}`, scope.override),
  });
}

export function useGlobalStats() {
  const scope = useOrganisationScope();
  return useQuery({
    queryKey: ['global-stats', scope.key],
    queryFn: () => api.get<GlobalStats>('/api/stats/global', scope.override),
  });
}

export const useUsersById = () => {
  const usersQ = useUsers();
  return useMemo(() => {
    const m: Record<number, User> = {};
    for (const u of usersQ.data ?? []) m[u.id] = u;
    return m;
  }, [usersQ.data]);
};

export const useCanManage = () => {
  const me = useMe();
  const role = me.data?.role;
  return role === 'admin' || role === 'moderator';
};

export const useCurrentOrganization = () => {
  const me = useMe();
  const scope = useOrganisationScope();
  return useQuery({
    queryKey: ['current-organization', scope.key],
    queryFn: () => api.get<Organization>('/api/organizations/current', scope.override),
    enabled: me.data !== null && me.data !== undefined,
  });
};

export const useOrganizations = (enabled = true) =>
  useQuery({
    queryKey: ['organizations'],
    queryFn: () => api.get<Organization[]>('/api/organizations'),
    enabled,
  });

export const useCreateOrganization = () => {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (vars: { name: string }) =>
      api.post<Organization>('/api/organizations', vars),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['organizations'] }),
  });
};

export const useUpdateOrganization = () => {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (vars: { id: number; name: string }) =>
      api.patch<Organization>(`/api/organizations/${vars.id}`, { name: vars.name }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['organizations'] });
      qc.invalidateQueries({ queryKey: ['current-organization'] });
    },
  });
};

export const useDeleteOrganization = () => {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: number) => api.delete<void>(`/api/organizations/${id}`),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['organizations'] }),
  });
};
