import { dateFieldValue, formatDate as formatBritishDate, formatTime, formatWeekday, parseDateField } from '../utils/date';
import { useMemo, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';

import { useCanManage, useMatches, useUsersById } from '../api/hooks';
import type { Match, Mode, User } from '../api/types';
import ResultTools from './ResultTools';
import MatchCard from '../match/MatchCard';
import { SESSION_GAP_MS } from '../utils/session';

const PAGE_SIZE = 50;

type Filter = 'all' | Mode;

const FILTER_LABEL: Record<Filter, string> = {
  all: 'All',
  doubles: '2v2',
  singles: '1v1',
};

function parseFilter(raw: string | null): Filter {
  return raw === 'doubles' || raw === 'singles' ? raw : 'all';
}

function parsePage(raw: string | null): number {
  const n = Number(raw);
  return Number.isFinite(n) && n >= 1 ? Math.floor(n) : 1;
}

function dateFilter(value: string | null) {
  if (!value) return undefined;
  const date = new Date(value + 'T00:00:00');
  return Number.isNaN(date.getTime()) ? undefined : date.toISOString();
}

export default function GamesListPage() {
  const [params, setParams] = useSearchParams();
  const filter = parseFilter(params.get('mode'));
  const page = parsePage(params.get('page'));

  const canManage = useCanManage();
  const usersById = useUsersById();
  const [correcting, setCorrecting] = useState<Match>();
  const [dateError, setDateError] = useState('');
  const [transfer, setTransfer] = useState(false);
  const matchesQ = useMatches({
    eventId: Number(params.get('event_id')) || undefined,
    userId: Number(params.get('user_id')) || undefined,
    table: params.get('table') || undefined,
    after: dateFilter(params.get('after')),
    before: dateFilter(params.get('before')),
    mode: filter === 'all' ? undefined : filter,
    limit: PAGE_SIZE,
    offset: (page - 1) * PAGE_SIZE,
  });
  const total = matchesQ.data?.total ?? 0;
  const totalPages = Math.max(1, Math.ceil(total / PAGE_SIZE));
  const items = matchesQ.data?.items ?? [];

  function setFilter(next: Filter) {
    const p = new URLSearchParams(params);
    if (next === 'all') p.delete('mode');
    else p.set('mode', next);
    p.delete('page');
    setParams(p, { replace: true });
  }

  function setPage(next: number) {
    const clamped = Math.min(Math.max(1, next), totalPages);
    const p = new URLSearchParams(params);
    if (clamped === 1) p.delete('page');
    else p.set('page', String(clamped));
    setParams(p, { replace: true });
  }

  return (
    <div className="mx-auto flex h-full w-full max-w-3xl flex-col overflow-y-auto">
      <div className="flex items-center gap-3 border-b border-line bg-paper px-4 py-3">
        <Link to="/stats" className="text-ink2 text-xl" aria-label="Back">
          ←
        </Link>
        <div className="text-lg font-semibold">Games</div>
        <div className="ml-auto flex items-center gap-2">
          {canManage && (
            <button
              type="button"
              onClick={() => setTransfer(true)}
              className="rounded-lg bg-surface px-2 py-1 text-xs text-ink2 ring-1 ring-line hover:bg-line"
            >
              Import / Export
            </button>
          )}
          <span className="text-xs text-ink2 tabular-nums">{total}</span>
        </div>
      </div>

      <div className="px-3 pt-3">
        <FilterTabs filter={filter} onChange={setFilter} />
        <form className="mt-2 grid grid-cols-2 gap-2 text-sm sm:grid-cols-4" onSubmit={(e) => {
          e.preventDefault();
          const fields = new FormData(e.currentTarget);
          const next = new URLSearchParams(params);
          for (const field of ['user_id', 'table']) {
            const value = String(fields.get(field) ?? '').trim();
            if (value) next.set(field, value); else next.delete(field);
          }
          for (const field of ['after', 'before']) {
            const value = String(fields.get(field) ?? '').trim();
            const parsed = value && parseDateField(value);
            if (value && !parsed) {
              setDateError('Enter a valid date in DD/MM/YYYY format.');
              return;
            }
            if (parsed) next.set(field, parsed); else next.delete(field);
          }
          setDateError('');
          next.delete('page');
          setParams(next, { replace: true });
        }}>
          <label>Player <select name="user_id" defaultValue={params.get('user_id') ?? ''} className="w-full rounded bg-surface p-1">
            <option value="">All</option>
            {Object.values(usersById).map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}
          </select></label>
          <label>Table <input name="table" defaultValue={params.get('table') ?? ''} className="w-full rounded bg-surface p-1" /></label>
          <label>From <input type="text" placeholder="DD/MM/YYYY" name="after" defaultValue={dateFieldValue(params.get('after'))} className="w-full rounded bg-surface p-1" /></label>
          <label>Before <input type="text" placeholder="DD/MM/YYYY" name="before" defaultValue={dateFieldValue(params.get('before'))} className="w-full rounded bg-surface p-1" /></label>
          <button className="rounded border border-line p-1">Filter</button>
          {dateError && <p role="alert" className="col-span-full">{dateError}</p>}
          {params.has('event_id') && <Link className="rounded border border-line p-1 text-center" to="/stats/games">All Tournaments</Link>}
        </form>
      </div>

      <div className="flex-1 px-3 py-3">
        {matchesQ.isError && matchesQ.data && <p role="alert">
          The displayed games may be out of date. <button onClick={() => matchesQ.refetch()}>Try again</button>
        </p>}
        {matchesQ.isLoading && !matchesQ.data ? (
          <div className="text-center text-sm text-ink2">Loading …</div>
        ) : matchesQ.isError && !matchesQ.data ? (
          <p role="alert">Could not load games. <button onClick={() => matchesQ.refetch()}>Try again</button></p>
        ) : items.length === 0 ? (
          <div className="text-center text-sm text-ink2">No games</div>
        ) : (
          <SessionList
            items={items}
            usersById={usersById}
            onCorrect={canManage ? setCorrecting : undefined}
          />
        )}
      </div>

      {correcting && <ResultTools correction={correcting} close={() => setCorrecting(undefined)} />}
      {transfer && <ResultTools close={() => setTransfer(false)} />}
      {totalPages > 1 && (
        <div className="sticky bottom-0 flex shrink-0 items-center justify-center gap-3 border-t border-line bg-paper px-3 py-2">
          <PagerButton disabled={page <= 1} onClick={() => setPage(page - 1)}>
            ← Back
          </PagerButton>
          <div className="min-w-[6rem] text-center text-sm tabular-nums text-ink2">
            Page {page} / {totalPages}
          </div>
          <PagerButton disabled={page >= totalPages} onClick={() => setPage(page + 1)}>
            Next →
          </PagerButton>
        </div>
      )}
    </div>
  );
}

function FilterTabs({ filter, onChange }: { filter: Filter; onChange: (f: Filter) => void }) {
  return (
    <div className="flex rounded-full bg-surface p-0.5 text-xs ring-1 ring-line">
      {(['all', 'doubles', 'singles'] as Filter[]).map((f) => (
        <button
          key={f}
          onClick={() => onChange(f)}
          className={`flex-1 rounded-full px-3 py-1 ${
            filter === f ? 'bg-pitch text-white font-semibold' : 'text-ink2'
          }`}
        >
          {FILTER_LABEL[f]}
        </button>
      ))}
    </div>
  );
}

function PagerButton({
  disabled,
  onClick,
  children,
}: {
  disabled: boolean;
  onClick: () => void;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      className="rounded-lg bg-surface px-3 py-1.5 text-sm ring-1 ring-line disabled:opacity-40"
    >
      {children}
    </button>
  );
}

function groupIntoSessions(matches: Match[]): Match[][] {
  if (matches.length === 0) return [];
  const sessions: Match[][] = [[matches[0]]];
  for (let i = 1; i < matches.length; i++) {
    const prev = new Date(matches[i - 1].created_at).getTime();
    const curr = new Date(matches[i].created_at).getTime();
    if (Math.abs(prev - curr) > SESSION_GAP_MS) {
      sessions.push([matches[i]]);
    } else {
      sessions[sessions.length - 1].push(matches[i]);
    }
  }
  return sessions;
}

function SessionList({
  items,
  usersById,
  onCorrect,
}: {
  items: Match[];
  usersById: Record<number, User>;
  onCorrect?: (match: Match) => void;
}) {
  const sessions = useMemo(() => groupIntoSessions(items), [items]);
  return (
    <div className="space-y-5">
      {sessions.map((session) => {
        const key = session[0].id;
        const single = session.length === 1;
        return (
          <div key={key}>
            <div className="mb-2 flex items-center gap-2">
              <div className="h-px flex-1 bg-line" />
              <span className="text-sm font-semibold text-ink">
                {formatSessionHeader(session[0].created_at)}
              </span>
              <span className="text-xs tabular-nums text-ink2">
                · {session.length} {session.length === 1 ? 'Game' : 'Games'}
              </span>
              <div className="h-px flex-1 bg-line" />
            </div>
            <ul className={single ? '' : 'space-y-1 border-l-2 border-pitch/30 pl-2'}>
              {session.map((m) => (
                <li key={m.id}>
                  <MatchCard
                    match={m}
                    usersById={usersById}
                    date={formatDate(m.created_at)}
                    onCorrect={onCorrect ? () => onCorrect(m) : undefined}
                  />
                </li>
              ))}
            </ul>
          </div>
        );
      })}
    </div>
  );
}

function formatSessionHeader(iso: string): string {
  const date = new Date(iso);
  const period = date.getHours() < 17 ? 'daytime' : 'evening';
  return `${formatWeekday(date)} ${period} – ${formatBritishDate(date)}`;
}

function formatDate(iso: string): string {
  const date = new Date(iso);
  return `${formatBritishDate(date)}, ${formatTime(date)}`;
}
