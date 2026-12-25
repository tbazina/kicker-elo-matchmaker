import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';

import { api } from '../api/client';
import { useOrganisationScope } from '../api/hooks';

interface Metrics {
  games: number;
  wins: number;
  losses: number;
  win_rate: number;
  goals_for: number;
  goals_against: number;
  goal_difference: number;
  average_goal_difference: number;
  average_opponent_elo: number;
}

interface PlayerMetrics extends Metrics {
  user_id: number;
  name: string;
  inactive: boolean;
  tables: (Metrics & { table: string })[];
}

interface FilterOptions {
  events: { id: number; name: string }[];
  tables: string[];
}

const field = 'w-full rounded-lg border border-line bg-surface p-2 text-sm';

function Summary({ row }: { row: Metrics }) {
  return <span>
    {row.games} games · {row.wins}–{row.losses} W–L · {(row.win_rate * 100).toFixed(1)}% wins
    {' · '}Goals {row.goals_for} for, {row.goals_against} against
    {' · '}Goal diff. {row.goal_difference}, {row.average_goal_difference.toFixed(2)} per game
    {' · '}Avg opponent Elo {row.average_opponent_elo.toFixed(0)}
  </span>;
}

export default function PerformanceReport({ userId }: { userId?: number }) {
  const scope = useOrganisationScope();
  return <Report key={`${scope.key}:${userId ?? 'all'}`} userId={userId} scope={scope} />;
}

function Report({ userId, scope }: { userId?: number; scope: ReturnType<typeof useOrganisationScope> }) {
  const [open, setOpen] = useState(false);
  const [filters, setFilters] = useState('');
  const options = useQuery({
    queryKey: ['performance-options', scope.key], enabled: open,
    queryFn: () => api.get<FilterOptions>('/api/stats/performance/options', scope.override),
  });
  const params = new URLSearchParams(filters);
  if (userId) params.set('user_id', String(userId));
  const performance = useQuery({
    queryKey: ['performance', scope.key, params.toString()], enabled: open,
    queryFn: () => api.get<PlayerMetrics[]>(`/api/stats/performance?${params}`, scope.override),
  });

  return <details onToggle={(e) => setOpen(e.currentTarget.open)}
    className="m-3 rounded-xl border border-line bg-paper p-3 [overflow-wrap:anywhere]">
    <summary className="cursor-pointer font-semibold">Performance report</summary>
    {open && <>
      <form className="mt-3 space-y-3" onSubmit={(e) => {
        e.preventDefault();
        const form = new FormData(e.currentTarget);
        const next = new URLSearchParams();
        for (const [key, value] of form) {
          if (!value) continue;
          next.set(key, key === 'after' || key === 'before'
            ? new Date(`${value}T00:00:00`).toISOString() : String(value));
        }
        setFilters(next.toString());
      }} onReset={() => setFilters('')}>
        <div className="grid gap-2 sm:grid-cols-3">
          <label>From <input className={field} type="date" name="after" /></label>
          <label>Before <input className={field} type="date" name="before" /></label>
          <label>Tournament <select className={field} name="event_id">
            <option value="">All tournaments</option>
            {options.data?.events.map((event) =>
              <option key={event.id} value={event.id}>{event.name} · #{event.id}</option>)}
          </select></label>
          <label>Table <select className={field} name="table">
            <option value="">All tables</option>
            {options.data?.tables.map((table) => <option key={table}>{table}</option>)}
          </select></label>
          <label>Format <select className={field} name="mode">
            <option value="">All formats</option><option value="doubles">2v2</option><option value="singles">1v1</option>
          </select></label>
          <label>Role <select className={field} name="role">
            <option value="">All roles</option><option value="attacker">Attacker</option>
            <option value="defender">Defender</option><option value="singles">Singles</option>
          </select></label>
        </div>
        <div className="flex flex-wrap gap-2">
          <button className="rounded-lg bg-pitch px-3 py-2 text-sm text-white">Apply filters</button>
          <button type="reset" className="rounded-lg border border-line px-3 py-2 text-sm">Reset filters</button>
        </div>
      </form>
      {options.error && <p role="alert">Could not load filter options. <button className="underline" onClick={() => options.refetch()}>Retry</button></p>}
      {performance.error && <p role="alert">{performance.error.message}</p>}
      {performance.isFetching && <p role="status">Loading performance …</p>}
      {performance.data?.length === 0 && <p className="pt-3">No games match these filters.</p>}
      <ul className="divide-y divide-line pt-3">
        {performance.data?.map((row) => <li className="py-2 text-sm" key={row.user_id}>
          <div className="font-semibold">{row.name}{row.inactive && ' · Inactive'}</div>
          <Summary row={row} />
          <details className="mt-1">
            <summary className="cursor-pointer text-ink2">Results by table</summary>
            {row.tables.map((split) => <p className="my-1" key={split.table}>
              <strong>{split.table}</strong> · <Summary row={split} />
            </p>)}
          </details>
        </li>)}
      </ul>
    </>}
  </details>;
}
