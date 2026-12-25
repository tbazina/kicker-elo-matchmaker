import { dateFieldValue, formatDate as formatBritishDate, formatTime, formatWeekday, parseDateField } from '../utils/date';
import { useMemo, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';

import { useCanManage, useMatches, usePerformanceOptions, useUsersById } from '../api/hooks';
import type { Match, Mode, PlayerDisplay, User } from '../api/types';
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

function dateRangeError(after: string | null, before: string | null) {
  if ([after, before].some((value) => value !== null && parseDateField(dateFieldValue(value)) !== value)) {
    return 'Enter a valid date in DD/MM/YYYY format.';
  }
  if (after && before && after >= before) return 'Before must be later than From.';
  return '';
}

function localMidnight(value: string | null) {
  return value ? new Date(value + 'T00:00:00').toISOString() : undefined;
}

export default function GamesListPage() {
  const [params, setParams] = useSearchParams();
  const filter = parseFilter(params.get('mode'));
  const page = parsePage(params.get('page'));

  const canManage = useCanManage();
  const usersById = useUsersById();
  const [correcting, setCorrecting] = useState<Match>();
  const [dateReset, setDateReset] = useState(0);
  const [draftError, setDraftError] = useState<{ after: string | null; before: string | null; message: string }>();
  const after = params.get('after');
  const before = params.get('before');
  const urlDateError = dateRangeError(after, before);
  const dateError = draftError?.after === after && draftError.before === before ? draftError.message : '';
  const allTournaments = new URLSearchParams(params);
  allTournaments.delete('event_id');
  allTournaments.delete('page');
  const [transfer, setTransfer] = useState(false);
  const options = usePerformanceOptions();
  const selectedTable = params.get('table') ?? '';
  const matchesQ = useMatches({
    eventId: Number(params.get('event_id')) || undefined,
    userId: Number(params.get('user_id')) || undefined,
    table: params.get('table') || undefined,
    enabled: !urlDateError,
    after: urlDateError ? undefined : localMidnight(after),
    before: urlDateError ? undefined : localMidnight(before),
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
          <span className="text-xs text-ink2 tabular-nums">{!urlDateError && total}</span>
        </div>
      </div>

      <div className="px-3 pt-3">
        <FilterTabs filter={filter} onChange={setFilter} />
        <form className="mt-2 grid grid-cols-2 gap-2 text-sm sm:grid-cols-4" onChange={() => setDraftError(undefined)} onSubmit={(e) => {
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
              setDraftError({ after, before, message: 'Enter a valid date in DD/MM/YYYY format.' });
              return;
            }
            if (parsed) next.set(field, parsed); else next.delete(field);
          }
          const rangeError = dateRangeError(next.get('after'), next.get('before'));
          if (rangeError) {
            setDraftError({ after, before, message: rangeError });
            return;
          }
          setDraftError(undefined);
          next.delete('page');
          setParams(next, { replace: true });
        }}>
          <PlayerFilter key={params.get('user_id')} selected={params.get('user_id') ?? ''} users={usersById} />
          <TableFilter key={selectedTable} selected={selectedTable} tables={options.data?.tables ?? []} />
          <label>From <input key={`${dateReset}:${after}`} type="text" placeholder="DD/MM/YYYY" name="after" defaultValue={dateFieldValue(after)} className="w-full rounded bg-surface p-1" /></label>
          <label>Before <input key={`${dateReset}:${before}`} type="text" placeholder="DD/MM/YYYY" name="before" defaultValue={dateFieldValue(before)} className="w-full rounded bg-surface p-1" /></label>
          <button className="rounded border border-line p-1">Filter</button>
          {params.has('event_id') && <Link className="rounded border border-line p-1 text-center" to={`?${allTournaments}`}>All Tournaments</Link>}
          {options.isError && <p role="alert" className="col-span-full">
            Could not load the tables. <button type="button" className="underline" onClick={() => options.refetch()}>Try again</button>
          </p>}
          {dateError && <p role="alert" className="col-span-full">{dateError}</p>}
          {urlDateError && <div className="col-span-full">
            <p role="alert">Invalid date filter in this link. {urlDateError}</p>
            <button type="button" className="underline" onClick={() => {
              const next = new URLSearchParams(params);
              next.delete('after');
              next.delete('before');
              next.delete('page');
              setDraftError(undefined);
              setDateReset((count) => count + 1);
              setParams(next, { replace: true });
            }}>Clear dates</button>
          </div>}
        </form>
      </div>

      {!urlDateError && <div className="flex-1 px-3 py-3">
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
            playerDisplay={matchesQ.data?.player_display}
            onCorrect={canManage ? setCorrecting : undefined}
          />
        )}
      </div>}

      {correcting && <ResultTools correction={correcting} close={() => setCorrecting(undefined)} />}
      {transfer && <ResultTools close={() => setTransfer(false)} />}
      {!urlDateError && totalPages > 1 && (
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

function PlayerFilter({ selected, users }: { selected: string; users: Record<number, User> }) {
  const [value, setValue] = useState(selected);
  return (
    <label>Player <select name="user_id" value={value} onChange={(e) => setValue(e.target.value)}
      className="w-full rounded bg-surface p-1">
      <option value="">All</option>
      {value && !users[Number(value)] && <option value={value}>Player unavailable</option>}
      {Object.values(users).map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}
    </select></label>
  );
}

function TableFilter({ selected, tables }: { selected: string; tables: string[] }) {
  const [table, setTable] = useState(selected);
  return <label>Table <select name="table" value={table} onChange={(e) => setTable(e.target.value)}
    className="w-full rounded bg-surface p-1">
    <option value="">All tables</option>
    {table && !tables.includes(table) && <option>{table}</option>}
    {tables.map((name) => <option key={name}>{name}</option>)}
  </select></label>;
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
  playerDisplay,
  onCorrect,
}: {
  items: Match[];
  playerDisplay?: PlayerDisplay;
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
                    playerDisplay={playerDisplay}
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
