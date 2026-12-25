// SPDX-FileCopyrightText: 2026 tbazina
// SPDX-License-Identifier: MIT

import { useEffect, useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';

import Modal from '../components/Modal';
import { ApiError, api } from '../api/client';
import { useCanManage, useMe, useOrganisationScope, useUsers } from '../api/hooks';
import type { MatchPlayerInput, Mode, PlayerDisplay } from '../api/types';
import { formatShortDate } from '../utils/date';

interface Assignment {
  id: number;
  tournament_id: number | null;
  table_name: string;
  goals: number;
  mode: Mode;
  players: MatchPlayerInput[];
}

interface EventSummary { id: number; name: string; state: string; archived: boolean; voided: boolean; created_at?: string | null }
type Dispatch = 'manual' | 'balanced' | 'immediate';
type ActionMethod = 'post' | 'put' | 'patch' | 'delete';
const modes = { manual: 'Manual draw', balanced: 'Balanced automatic', immediate: 'Immediate automatic' };
const rankings = { fair_dyp: 'Fair DYP', win_rate: 'Win rate' };
const holdReasons = {
  quartet: 'Waiting for another table to mix the same four players.',
  partners: 'Waiting for another table to vary partners.',
  table: 'Waiting for another table to rotate players across tables.',
};

interface Standing {
  user_id: number; rank: number | null; wins: number; losses: number; games: number;
  win_rate: number; goal_difference: number; average_goal_difference: number;
  goals_for: number; goals_against: number; raw_points: number; fair_points: number;
  points_penalty: number; attendance_minimum: number; buchholz: number; buchholz2: number;
  partners: number; opponents: number; tables: Record<string, number>;
}
interface RegroupHold { table_name: string; player_ids: number[] }
interface Board {
  regroup_hold: RegroupHold | null;
  events: EventSummary[];
  assignments: Assignment[];
  assignment_player_names: Record<number, string>;
  queue: number[];
  office: { enabled: boolean; mode: Mode; table: string };
}
interface EventDetails extends EventSummary {
  dispatch_mode: Dispatch | 'regroup';
  draw_version: number;
  ranking_rule: keyof typeof rankings;
  draw_status: { free_tables: string[]; available_players: number; can_draw: boolean;
    waiting: boolean; hold_until: string | null; hold_reason: keyof typeof holdReasons | null };
  can_delete: boolean;
  result_count: number;
  void_reason: string | null;
  regroup_hold: RegroupHold | null;
  tables: string[];
  goals: number;
  target: number;
  entrants: { user_id: number; withdrawn: boolean; removed: boolean }[];
  player_display?: PlayerDisplay;
  standings: Standing[];
}

const panel = 'min-w-0 space-y-3 rounded-xl border border-line bg-paper p-4';
const control = 'rounded-lg border border-line bg-surface px-3 py-2 text-sm min-w-0 max-w-full break-words disabled:opacity-50';
const primary = 'rounded-lg bg-pitch px-3 py-2 text-sm font-medium text-white disabled:opacity-50';
const roleNames = { attacker: 'Attacker', defender: 'Defender', singles: 'Player' };
const states: Record<string, string> = {
  draft: 'Ready', running: 'Running', paused: 'Paused', closing: 'Finishing active games', finished: 'Finished',
};

function usePlayMutation() {
  const scope = useOrganisationScope();
  const client = useQueryClient();
  return useMutation({
    mutationFn: ({ method, path, body }: { method: ActionMethod; path: string; body?: unknown }) =>
      method === 'delete' ? api.delete(path, scope.override) : api[method](path, body, scope.override),
    onSuccess: async () => {
      await Promise.all(['play', 'manual-status', 'matches', 'users', 'leaderboard', 'user-stats', 'global-stats', 'performance', 'performance-options'].map((key) =>
        client.invalidateQueries({ queryKey: [key] })));
    },
  });
}

type ScoreDraft = { scores: [string, string]; swaps: number[] };

function storedDraft(key?: string): ScoreDraft {
  try {
    const value = key && JSON.parse(sessionStorage.getItem(key) ?? 'null');
    if (value && Array.isArray(value.scores) && value.scores.length === 2 &&
        value.scores.every((score: unknown) => typeof score === 'string') &&
        Array.isArray(value.swaps) && value.swaps.every((side: unknown) => side === 1 || side === 2)) return value;
  } catch { /* The form remains usable without storage. */ }
  return { scores: ['', ''], swaps: [] };
}

function TableCard({ game, table, names, retry, allowed, draftKey, held, occupied }: {
  game?: Assignment;
  table: string;
  names: Record<number, string>;
  retry: () => void;
  allowed: boolean;
  draftKey?: string;
  held?: boolean;
  occupied?: boolean;
}) {
  const [draft, setDraft] = useState(() => storedDraft(draftKey));
  const [confirmCancel, setConfirmCancel] = useState(false);
  const { scores, swaps } = draft;
  const action = usePlayMutation();
  function updateDraft(next: ScoreDraft) {
    setDraft(next);
    try { if (draftKey) sessionStorage.setItem(draftKey, JSON.stringify(next)); } catch {}
  }
  function forgetDraft() {
    try { if (draftKey) sessionStorage.removeItem(draftKey); } catch {}
  }
  const lineupKnown = game?.players.every((p) => Boolean(names[p.user_id]?.trim()));
  const valid = game && scores.every((s) => s !== '' && Number.isInteger(Number(s)) && Number(s) >= 0)
    && Math.max(...scores.map(Number)) === game.goals && Number(scores[0]) !== Number(scores[1]);
  return (
    <article className={`${panel} [overflow-wrap:anywhere]`}>
      <h3 className="font-semibold">{table}</h3>
      {!game ? <p className="text-sm text-ink2">{occupied ? 'Occupied by the office queue' : held ? 'Waiting for another table' : 'Free'}</p> : (
        <>
          <p className="text-sm text-ink2">First to {game.goals} goals</p>
          <form onSubmit={(e) => {
            e.preventDefault();
            if (allowed && lineupKnown && valid && !action.isPending) action.mutate({ method: 'post', path: `/api/play/assignments/${game.id}/result`,
              body: { team1_score: Number(scores[0]), team2_score: Number(scores[1]), swap_roles: swaps } }, { onSuccess: forgetDraft });
          }}>
            <div className="grid grid-cols-[repeat(2,minmax(0,1fr))] gap-3">
              {([1, 2] as const).map((team) => (
                <fieldset key={team} className="min-w-0 space-y-2">
                  <legend className="font-medium">Team {team}</legend>
                  {game.players.filter((p) => p.team === team).map((p) => {
                    const role = swaps.includes(team)
                      ? p.position === 'attacker' ? 'defender' : 'attacker'
                      : p.position;
                    return <p key={p.user_id} className="break-words text-sm">{names[p.user_id] || 'Name unavailable'}
                      {' · '}{roleNames[role]}</p>;
                  })}
                  {allowed && game.mode === 'doubles' && <label className="block text-xs">
                    <input type="checkbox" checked={swaps.includes(team)} onChange={(e) =>
                      updateDraft({ scores, swaps: e.target.checked ? [...swaps, team] : swaps.filter((t) => t !== team) })} />
                    {' '}Swap positions
                  </label>}
                  {allowed && <input aria-label={`Team ${team} goals`} type="number" inputMode="numeric"
                    min={0} max={game.goals} required value={scores[team - 1]} className={`${control} w-full`}
                    onChange={(e) => updateDraft({ swaps, scores: team === 1 ? [e.target.value, scores[1]] : [scores[0], e.target.value] })} />}
                </fieldset>
              ))}
            </div>
            {allowed && <div className="mt-3 flex flex-wrap gap-2">
              <button className={primary} disabled={!lineupKnown || !valid || action.isPending}>Save result</button>
              <button type="button" className={control} disabled={action.isPending}
                onClick={() => setConfirmCancel(true)}>
                Cancel game
              </button>
            </div>}
          </form>
          {!lineupKnown && <p role="alert">
            Could not confirm the line-up. <button type="button" className="underline" onClick={retry}>Try again</button>
          </p>}
          {allowed && lineupKnown && !valid && <p className="mt-2 text-sm text-ink2">Enter both scores. Exactly one team must reach {game.goals} goals.</p>}
          <Modal open={confirmCancel} onClose={() => setConfirmCancel(false)} title="Cancel game?">
            <p>The game will remain unscored. The next draw may start immediately.</p>
            <button type="button" className={control} disabled={action.isPending}
              onClick={() => action.mutate({ method: 'post', path: `/api/play/assignments/${game.id}/cancel` },
                { onSuccess: () => { forgetDraft(); setConfirmCancel(false); } })}>Confirm cancellation</button>
            {action.error && <p role="alert">{action.error.message}</p>}
          </Modal>
          {action.error && <p role="alert" className="text-sm text-red-600">{action.error.message}</p>}
        </>
      )}
    </article>
  );
}

export default function PlayPage({ office = false }: { office?: boolean }) {
  const scope = useOrganisationScope();
  return <PlayBoard key={scope.key} office={office} scope={scope} />;
}

function PlayBoard({ office, scope }: { office: boolean; scope: ReturnType<typeof useOrganisationScope> }) {
  const roster = useUsers();
  const canManage = useCanManage();
  const isAdmin = useMe().data?.role === 'admin';
  const draftPrefix = `kicker:score:${scope.key}:`;
  const gameKey = (game?: Assignment) => game ? `${draftPrefix}${game.id}` : undefined;
  const [confirmClose, setConfirmClose] = useState(false);
  const [historyAction, setHistoryAction] = useState<'archive' | 'void' | 'delete'>();
  const [includeArchived, setIncludeArchived] = useState(false);
  const [tables, setTables] = useState('Table 1, Table 2');
  const [newMode, setNewMode] = useState<Dispatch>();
  const [showSetup, setShowSetup] = useState(false);
  const [target, setTarget] = useState('5');
  const [ranking, setRanking] = useState<keyof typeof rankings>('fair_dyp');
  const setupName = useRef<HTMLInputElement>(null);
  const action = usePlayMutation();
  const [eventId, setEventId] = useState<number>();
  const [selected, setSelected] = useState<number[]>([]);
  const board = useQuery({
    queryKey: ['play', 'board', scope.key, includeArchived],
    queryFn: () => api.get<Board>(includeArchived ? '/api/play?include_archived=true' : '/api/play', scope.override),
    refetchOnMount: 'always',
    refetchInterval: 3000,
  });
  const availableEvents = board.data?.events ?? [];
  const currentId = availableEvents.some((item) => item.id === eventId)
    ? eventId : (availableEvents.find((item) => item.state !== 'finished') ?? availableEvents[0])?.id;
  const event = useQuery({
    queryKey: ['play', 'event', scope.key, currentId],
    queryFn: () => api.get<EventDetails>(`/api/play/events/${currentId}`, scope.override),
    enabled: !office && currentId !== undefined,
    refetchInterval: 3000,
  });
  useEffect(() => {
    if (!board.isFetchedAfterMount || !board.isSuccess || board.isFetching) return;
    try {
      const active = new Set(board.data.assignments.map((game) => `${draftPrefix}${game.id}`));
      for (const key of Object.keys(sessionStorage)) {
        if (key.startsWith(draftPrefix) && !active.has(key)) sessionStorage.removeItem(key);
      }
    } catch {}
  }, [draftPrefix, board.data, board.isFetchedAfterMount, board.isSuccess, board.isFetching]);
  useEffect(() => {
    if (showSetup) setupName.current?.focus();
  }, [showSetup]);
  if (board.error && !board.data) return <p role="alert" className="p-4">
    Could not load the table status. <button onClick={() => board.refetch()}>Try again</button>
  </p>;
  if (!board.data) return <p className="p-4">Loading …</p>;
  const { events, assignments, assignment_player_names: names = {}, office: queue, queue: checkedIn } = board.data;
  const detail = event.data;
  const send = (method: ActionMethod, path: string, body?: unknown) =>
    action.mutate({ method, path: `/api/play${path}`, body });
  const people = [...(roster.data ?? [])].sort((a, b) => a.name.localeCompare(b.name));
  const rosterNames = new Map(people.map(({ id, name }) => [id, name]));
  const playerName = (id: number) => names[id] || rosterNames.get(id) || 'Name unavailable';
  const eventPlayerName = (id: number) => detail?.player_display?.[id]?.name ?? playerName(id);
  const rosterWarning = roster.isError && <p role="alert" className="text-sm">
    Could not load the player list. <button type="button" className="underline" onClick={() => roster.refetch()}>Try again</button>
  </p>;
  const retryBoard = () => board.refetch();
  const officeGame = assignments.find((game) => game.tournament_id === null);
  const playing = new Set(assignments.flatMap((game) => game.players.map((p) => p.user_id)));
  const eventGames = assignments.filter((game) => game.tournament_id === detail?.id);
  const activeIds = new Set(eventGames.flatMap((game) => game.players.map((p) => p.user_id)));
  const activeEvent = events.some((item) => item.state !== 'finished');
  const controls = detail?.state === 'draft' ? ['start', 'close']
    : detail?.state === 'paused' ? ['resume', 'close']
      : detail?.state === 'running' ? ['pause', 'close'] : [];
  const defaultMode = tables.split(',').filter((table) => table.trim()).length > 1 ? 'manual' : 'immediate';
  const labels: Record<string, string> = { start: 'Start', close: 'End the draw', resume: 'Resume', pause: 'Pause' };

  return <div className="h-full overflow-auto">
    <div className="mx-auto w-full max-w-5xl space-y-4 p-4 [overflow-wrap:anywhere]">
      <h1 className="text-xl font-semibold">{office ? 'Queue' : 'Tournaments'}</h1>
      {board.error && <p role="alert">Connection interrupted. The table status may be out of date. <button onClick={() => board.refetch()}>Try again</button></p>}
      {action.error && (!showSetup || activeEvent) && <p role="alert" className="text-red-600">{action.error.message}</p>}
      {office ? <>
        {!officeGame && (board.data.regroup_hold?.table_name === queue.table || assignments.some((game) => game.table_name === queue.table && game.tournament_id !== null))
          ? <p className={panel}>The table is reserved for the tournament.</p>
          : <TableCard key={gameKey(officeGame) ?? 'free'} draftKey={gameKey(officeGame)} table={queue.table} game={officeGame} names={names} retry={retryBoard} allowed />}
        <section className={panel}>
          <div className="flex flex-wrap gap-2">
            <select aria-label="Game mode" className={control} value={queue.mode} disabled={action.isPending}
              onChange={(e) => send('put', '/office', { enabled: queue.enabled, mode: e.target.value })}>
              <option value="doubles">2v2</option><option value="singles">1v1</option>
            </select>
            <button type="button" className={primary} disabled={action.isPending}
              onClick={() => send('put', '/office', { enabled: !queue.enabled, mode: queue.mode })}>
              {queue.enabled ? 'Pause queue' : 'Start queue'}
            </button>
          </div>
          <h2 className="font-semibold">Waiting players</h2>
          {rosterWarning}
          <ol className="list-decimal space-y-1 pl-5 text-sm">
            {checkedIn.filter((id) => !playing.has(id)).map((id) => <li key={id}>{playerName(id)}</li>)}
          </ol>
          <div className="flex flex-wrap gap-2">
            {people.map((p) => <button key={p.id} className={control} disabled={action.isPending}
              aria-pressed={checkedIn.includes(p.id)}
              onClick={() => send('put', `/office/players/${p.id}?present=${!checkedIn.includes(p.id)}`)}>
              {checkedIn.includes(p.id) ? '✓ ' : '+ '}{p.name}{playing.has(p.id) ? ' · Playing' : ''}
            </button>)}
          </div>
        </section>
      </> : <>
        <div className="flex flex-wrap items-center gap-3">
        {events.length > 0 && <select aria-label="Tournament" className={control} value={currentId}
          onChange={(e) => setEventId(Number(e.target.value))}>
          {events.map((item) => <option value={item.id} key={item.id}>{item.name}{item.created_at && ` · ${formatShortDate(item.created_at)}`} · #{item.id} · {item.voided ? 'Voided' : item.archived ? 'Archived' : states[item.state]}</option>)}
        </select>}
        <label className="text-sm"><input type="checkbox" checked={includeArchived}
          onChange={(e) => setIncludeArchived(e.target.checked)} /> Include archived</label>
        {canManage && !activeEvent && <button className={primary}
          type="button" aria-expanded={showSetup} onClick={() => {
            action.reset();
            setShowSetup(!showSetup);
          }}>{showSetup ? 'Close setup' : 'New tournament'}</button>}
        </div>
        {!events.length && !canManage && <p>There are no tournaments yet. <a href="/office">Go to the queue</a></p>}
        {event.error && <p role="alert">{event.error.message}</p>}
        {detail && <>
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="mr-auto min-w-0 text-lg font-medium">{detail.name} · {detail.voided ? 'Voided' : detail.archived ? 'Archived' : states[detail.state]}</h2>
            {!detail.voided && <a className={control} href={`/stats/games?event_id=${detail.id}`}>Results</a>}
            {isAdmin && detail.can_delete && !detail.archived && <button className={control}
              onClick={() => setHistoryAction('delete')}>Delete tournament</button>}
            {isAdmin && detail.state === 'finished' && !detail.voided && <>
              {detail.archived
                ? <button className={control} disabled={action.isPending}
                  onClick={() => send('post', `/events/${detail.id}/restore`)}>Restore tournament</button>
                : <button className={control} onClick={() => setHistoryAction('archive')}>Archive tournament</button>}
              {detail.result_count > 0 && <button className={control}
                onClick={() => setHistoryAction('void')}>Void results</button>}
            </>}
            {canManage && controls.map((type) => <button key={type} className={control} disabled={action.isPending || (type === 'start' && detail.target === 1 && detail.ranking_rule === 'fair_dyp')}
              onClick={() => type === 'close' ? setConfirmClose(true) : send('post', `/events/${detail.id}/${type}`)}>{labels[type]}</button>)}
          </div>
          <Modal open={confirmClose} onClose={() => setConfirmClose(false)} title="End the draw?">
            <p>Games already in progress can still be scored. The draw will stop.</p>
            <button type="button" className={control} disabled={action.isPending}
              onClick={() => action.mutate({ method: 'post', path: `/api/play/events/${detail.id}/close` },
                { onSuccess: () => setConfirmClose(false) })}>Confirm ending the draw</button>
            {action.error && <p role="alert">{action.error.message}</p>}
          </Modal>
          <Modal open={historyAction !== undefined} onClose={() => setHistoryAction(undefined)}
            title={historyAction === 'void' ? 'Void tournament results?' :
              historyAction === 'delete' ? 'Delete tournament?' : 'Archive tournament?'}>
            <form className="space-y-3" onSubmit={(e) => {
              e.preventDefault();
              const operation = historyAction;
              if (!operation || action.isPending) return;
              action.mutate({
                method: operation === 'delete' ? 'delete' : 'post',
                path: `/api/play/events/${detail.id}${operation === 'delete' ? '' : `/${operation}`}`,
                body: operation === 'void' ? { reason: new FormData(e.currentTarget).get('reason') } : undefined,
              }, { onSuccess: () => setHistoryAction(undefined) });
            }}>
              <p>{detail.name} · #{detail.id}</p>
              {historyAction === 'void' && <label className="block">
                Reason for removing {detail.result_count} results and recalculating Elo
                <textarea className={`${control} w-full`} name="reason" required maxLength={500} />
              </label>}
              {historyAction === 'archive' && <p>The event will be available under Include archived. The scores will still count towards Elo.</p>}
              <button className={primary} disabled={action.isPending}>Confirm {historyAction}</button>
              {action.error && <p role="alert">{action.error.message}</p>}
            </form>
          </Modal>
          {detail.void_reason && <p className={panel}>Void reason · {detail.void_reason}</p>}
          {canManage && ['draft', 'running', 'paused'].includes(detail.state) && <div className="flex flex-wrap gap-3">
            <label>Draw mode <select className={control} value={detail.draw_version === 2 ? 'legacy' : detail.dispatch_mode} disabled={action.isPending}
              onChange={(e) => send('patch', `/events/${detail.id}`, { dispatch_mode: e.target.value })}>
              {detail.draw_version === 2 && <option value="legacy" disabled>
                {detail.dispatch_mode === 'regroup' ? 'Legacy regroup' : 'Legacy automatic'}
              </option>}
              {Object.entries(modes).map(([value, name]) => <option key={value} value={value}>{name}</option>)}
            </select></label>
            {detail.state === 'draft' && <label>Ranking rule <select className={control}
              value={detail.ranking_rule} disabled={action.isPending}
              onChange={(e) => send('patch', `/events/${detail.id}`, { ranking_rule: e.target.value })}>
              {Object.entries(rankings).map(([value, name]) => <option key={value} value={value}
                disabled={detail.target === 1 && value === 'fair_dyp'}>{name}</option>)}
            </select></label>}
            {detail.state === 'draft' && detail.target === 1 && detail.ranking_rule === 'fair_dyp' &&
              <p className="text-sm">Select Win Rate before starting this one-game tournament.</p>}
          </div>}
          <DrawPanel key={detail.id} event={detail} scope={scope}
            canManage={canManage} busy={action.isPending || board.isError || event.isError} />
          {detail.state !== 'finished' && <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            {detail.tables.map((table) => {
              const game = eventGames.find((a) => a.table_name === table);
              return <TableCard key={gameKey(game) ?? table} draftKey={gameKey(game)} held={board.data?.regroup_hold?.table_name === table} occupied={officeGame?.table_name === table} game={game} table={table} names={names} retry={retryBoard} allowed={canManage} />;
            })}
          </div>}
          {detail.state !== 'finished' && <section className={panel}>
            {canManage && detail.state !== 'closing' && <AddEntrants
              key={detail.id} event={detail} people={people} /> }
            <h3 className="font-semibold">Participants</h3>
            {rosterWarning}
            <ul className="space-y-2">
              {detail.entrants.filter((p) => !p.removed && !detail.player_display?.[p.user_id]?.inactive).map((p) => {
                const games = detail.standings.find((row) => row.user_id === p.user_id)?.games ?? 0;
                const inactive = detail.player_display?.[p.user_id]?.inactive;
                return <li key={p.user_id} className="flex flex-wrap items-center justify-between gap-2 text-sm">
                  <span>{eventPlayerName(p.user_id)} · {games}/{detail.target} · {inactive ? 'Inactive'
                    : activeIds.has(p.user_id) ? 'Playing' : p.withdrawn ? 'Paused'
                      : games >= detail.target ? 'Done' : 'Waiting'}</span>
                  {canManage && !inactive && detail.state !== 'closing' && rosterNames.has(p.user_id) &&
                    <div className="flex flex-wrap gap-2">
                      <button className={control} disabled={action.isPending}
                        aria-label={`${p.withdrawn ? 'Resume' : 'Pause'} ${eventPlayerName(p.user_id)}`}
                        onClick={() => send('patch', `/events/${detail.id}/entrants/${p.user_id}`,
                          { status: p.withdrawn ? 'active' : 'paused' })}>
                        {p.withdrawn ? 'Resume' : 'Pause'}
                      </button>
                      <button className={control} disabled={action.isPending}
                        aria-label={`Remove ${eventPlayerName(p.user_id)} from tournament`}
                        onClick={() => send('patch', `/events/${detail.id}/entrants/${p.user_id}`, { status: 'removed' })}>
                        Remove
                      </button>
                    </div>}
                </li>;
              })}
            </ul>
          </section>}
          {!detail.voided && <Standings event={detail} name={eventPlayerName} />}
        </>}
        {canManage && !activeEvent && showSetup && <form className={panel} onSubmit={(e) => {
          e.preventDefault();
          if (!roster.data) return;
          const fields = new FormData(e.currentTarget);
          action.mutate({ method: 'post', path: '/api/play/events', body: {
            name: fields.get('name'), tables: String(fields.get('tables')).split(',').map((table) => table.trim()),
            goals: Number(fields.get('goals')), target: Number(fields.get('target')), player_ids: selected,
            dispatch_mode: fields.get('dispatch'), ranking_rule: Number(target) === 1 ? 'win_rate' : ranking,
          } }, { onSuccess: (data) => { setEventId((data as { id: number }).id); setSelected([]); setShowSetup(false); } });
        }}>
          <h2 className="font-semibold">Create tournament</h2>
          <div className="grid gap-2 sm:grid-cols-2">
            <label>Name <input className={`${control} w-full`} name="name" ref={setupName} required maxLength={128} /></label>
            <label>Tables (comma-separated) <input className={`${control} w-full`} name="tables" required value={tables} onChange={(e) => setTables(e.target.value)} /></label>
            <label>Goals to win <input className={`${control} w-full`} name="goals" type="number" min={1} max={99} defaultValue={5} required /></label>
            <label>Games per player <input className={`${control} w-full`} name="target" type="number" min={1} max={99} value={target}
              onChange={(e) => setTarget(e.target.value)} required /></label>
          </div>
          <div className="grid gap-2 sm:grid-cols-2">
            <label>Draw mode <select name="dispatch" className={`${control} w-full`}
              value={newMode ?? defaultMode} onChange={(e) => setNewMode(e.target.value as Dispatch)}>
              {Object.entries(modes).map(([value, name]) => <option key={value} value={value}>{name}</option>)}
            </select></label>
            <label>Ranking rule <select name="ranking" className={`${control} w-full`} value={Number(target) === 1 ? 'win_rate' : ranking}
              aria-describedby={Number(target) === 1 ? 'one-game-note' : undefined}
              onChange={(e) => setRanking(e.target.value as keyof typeof rankings)}>
              {Object.entries(rankings).map(([value, name]) => <option key={value} value={value} disabled={Number(target) === 1 && value === 'fair_dyp'}>{name}</option>)}
            </select></label>
          </div>
          {Number(target) === 1 && <p className="text-sm" id="one-game-note">
            Win Rate is selected for one-game tournaments. Fair DYP needs at least two results for numbered places.
          </p>}
          <fieldset>
            <legend>Participants ({selected.length})</legend>
            {rosterWarning}
            <div className="flex flex-wrap gap-2">
              {people.map((p) => <label key={p.id} className={control}><input type="checkbox"
                checked={selected.includes(p.id)} onChange={(e) => setSelected(e.target.checked
                  ? [...selected, p.id] : selected.filter((id) => id !== p.id))} /> {p.name}</label>)}
            </div>
          </fieldset>
          {action.error && <p role="alert">{action.error.message}</p>}
          <button className={primary} disabled={!roster.data || selected.length < 4 || action.isPending}>Create</button>
        </form>}
      </>}
    </div>
  </div>;
}

function AddEntrants({ event, people }: { event: EventDetails; people: { id: number; name: string }[] }) {
  const action = usePlayMutation();
  const [player, setPlayer] = useState('');
  const [name, setName] = useState('');
  const unavailable = new Set(event.entrants.filter((entry) => !entry.removed).map((entry) => entry.user_id));
  const options = people.filter((person) => !unavailable.has(person.id));

  return <details>
    <summary className="cursor-pointer font-semibold">Add players</summary>
    <form className="mt-2 flex flex-wrap items-end gap-2" onSubmit={(e) => {
      e.preventDefault();
      if (action.isPending || !player || (player === 'new' && !name.trim())) return;
      action.mutate({ method: 'post', path: `/api/play/events/${event.id}/entrants`,
        body: player === 'new' ? { name: name.trim() } : { user_id: Number(player) } },
      { onSuccess: () => { setPlayer(''); setName(''); } });
    }}>
      <label className="min-w-0">Player <select className={control} value={player} required
        onChange={(e) => setPlayer(e.target.value)}>
        <option value="">Select a player</option>
        {options.map((person) => <option key={person.id} value={person.id}>{person.name}</option>)}
        <option value="new">Create a new player</option>
      </select></label>
      {player === 'new' && <label>Name <input className={control} value={name} required
        maxLength={128} onChange={(e) => setName(e.target.value)} /></label>}
      <button className={primary} disabled={action.isPending || !player}>Add player</button>
    </form>
    {action.error && <p role="alert">{action.error.message}</p>}
  </details>;
}

function Standings({ event, name }: { event: EventDetails; name: (id: number) => string }) {
  const fair = event.ranking_rule === 'fair_dyp';
  return <section className={panel}>
    <h3 className="font-semibold">Standings · {rankings[event.ranking_rule]}</h3>
    <p className="text-sm text-ink2">{fair
      ? 'Sorted by fair points per game, opponent strength, then average goal difference. Numbered places start after two games.'
      : 'Sorted by win percentage, then average goal difference.'}</p>
    {!event.standings.length ? <p>No results yet.</p> : <>
      {fair && event.state === 'finished' && event.standings.every((row) => row.rank === null) &&
        <p className="text-sm">All results are provisional. A player needs two games for a numbered place.</p>}
      <ol className="divide-y divide-line sm:hidden" aria-label="Tournament standings">
        {event.standings.map((row) => <li className="space-y-2 py-2 text-sm" key={row.user_id}>
          <div className="flex items-start justify-between gap-2">
            <span className="font-semibold">{name(row.user_id)}
              {event.player_display?.[row.user_id]?.inactive && <span className="text-ink2"> · Inactive</span>}</span>
            <span className="shrink-0 whitespace-nowrap">{row.rank === null ? 'Provisional' : `#${row.rank}`}</span>
          </div>
          <div className="flex flex-wrap gap-x-3 gap-y-1">
            <span>{row.games} {row.games === 1 ? 'game' : 'games'}</span>
            <span className="whitespace-nowrap">{row.wins}–{row.losses} W–L</span>
            <span className="whitespace-nowrap">{(100 * row.win_rate).toFixed(1)}% wins</span>
            <span>Avg goal diff. {row.average_goal_difference.toFixed(2)}</span>
            {fair && <><span>Fair points/game {row.fair_points.toFixed(2)}{row.points_penalty > 0 && '*'}</span>
              <span>Opponent strength {row.buchholz.toFixed(2)}</span></>}
          </div>
        </li>)}
      </ol>
      <div className="hidden overflow-x-auto sm:block" tabIndex={0} role="region" aria-label="Tournament standings">
        <table className="w-full min-w-[22rem] text-left text-sm [&_td]:p-1 [&_th]:p-1">
          <thead><tr><th>Place</th><th>Player</th><th>W–L</th><th>Games</th><th>Win %</th><th>Avg goal diff.</th>
            {fair && <><th>Fair points/game</th><th>Opponent strength</th></>}</tr></thead>
          <tbody>{event.standings.map((row) => <tr className="border-t border-line" key={row.user_id}>
            <td>{row.rank ?? 'Provisional'}</td><td>{name(row.user_id)}
              {event.player_display?.[row.user_id]?.inactive && <span className="text-ink2"> · Inactive</span>}</td>
            <td>{row.wins}–{row.losses}</td><td>{row.games}</td><td>{(100 * row.win_rate).toFixed(1)}%</td>
            <td>{row.average_goal_difference.toFixed(2)}</td>
            {fair && <><td>{row.fair_points.toFixed(2)}{row.points_penalty > 0 && '*'}</td>
              <td>{row.buchholz.toFixed(2)}</td></>}
          </tr>)}</tbody>
        </table>
      </div>
      {fair && event.standings.some((row) => row.points_penalty > 0) &&
        <p className="text-sm">* Attendance adjustment applies below {event.standings[0].attendance_minimum.toFixed(2)} games.</p>}
      <details>
        <summary className="cursor-pointer text-sm font-medium">Goals, opponent strength and rotation</summary>
        <ul className="space-y-2 pt-2 text-sm">
          {event.standings.map((row) => <li key={row.user_id}>
            <strong>{name(row.user_id)}</strong> · Goals {row.goals_for} for, {row.goals_against} against ({row.goal_difference >= 0 ? '+' : ''}{row.goal_difference})
            {' · '}{row.partners} partners · {row.opponents} opponents
            {' · '}Buchholz {row.buchholz.toFixed(2)} · Buchholz 2 {row.buchholz2.toFixed(2)}
            {row.points_penalty > 0 && <> · Raw points per game {row.raw_points.toFixed(2)}, penalty {row.points_penalty.toFixed(2)} points</>}
            {Object.entries(row.tables).map(([table, games]) => <span key={table}> · {table} ({games})</span>)}
          </li>)}
        </ul>
      </details>
    </>}
  </section>;
}

type DrawReceipt = { assignment_ids: number[] };

function DrawPanel({ event, scope, canManage, busy }: {
  event: EventDetails;
  scope: ReturnType<typeof useOrganisationScope>;
  canManage: boolean;
  busy: boolean;
}) {
  const client = useQueryClient();
  const storageKey = `kicker:draw:${scope.key}:${event.id}`;
  const eventPath = `/api/play/events/${event.id}`;
  const [requestId, setRequestId] = useState<string | undefined>(() => {
    try { return sessionStorage.getItem(storageKey) ?? undefined; } catch { return undefined; }
  });
  const ended = event.state === 'closing' || event.state === 'finished';
  const [message, setMessage] = useState('');
  const [rejection, setRejection] = useState('');
  const mutation = useMutation({
    mutationFn: (id: string) => api.post<DrawReceipt>(`${eventPath}/draw-now`, { request_id: id }, scope.override),
    onSuccess: (receipt, id) => {
      client.setQueryData(['draw-receipt', storageKey, id, false], receipt);
    },
    onError: async (error) => {
      if (!(error instanceof ApiError) || error.status !== 409) return;
      setRejection(error.message);
      try { sessionStorage.removeItem(storageKey); } catch {}
      setRequestId(undefined);
      await client.invalidateQueries({ queryKey: ['play'] });
    },
  });
  const receipt = useQuery({
    queryKey: ['draw-receipt', storageKey, requestId, ended],
    queryFn: () => api.get<DrawReceipt>(`${eventPath}/draw-requests/${encodeURIComponent(requestId ?? '')}`, scope.override),
    enabled: canManage && !!requestId && !mutation.isPending,
    refetchInterval: (query) => query.state.data?.assignment_ids.length ? false : 2000,
    retry: false,
  });
  const published = !!receipt.data?.assignment_ids.length;
  const closedWithoutDraw = ended && receipt.isSuccess && !published;
  useEffect(() => {
    if (!requestId || (!published && !closedWithoutDraw)) return;
    let active = true;
    // Keep the draw control busy until both board queries have refreshed.
    const refresh = published ? client.invalidateQueries({ queryKey: ['play'] }) : Promise.resolve();
    refresh.then(() => {
      try {
        if (sessionStorage.getItem(storageKey) === requestId) sessionStorage.removeItem(storageKey);
      } catch {}
      if (active) {
        setRequestId(undefined);
        if (published) setMessage('Draw published.');
      }
    });
    return () => { active = false; };
  }, [client, published, closedWithoutDraw, requestId, storageKey]);

  const status = event.draw_status;
  const running = event.state === 'running';
  const canTrigger = canManage && running && (event.dispatch_mode === 'manual' || status.waiting);
  const retryReady = !!requestId && receipt.isSuccess && !published;
  if (!running && !(canManage && requestId)) return null;

  let pendingMessage = 'Checking the draw …';
  if (mutation.isPending) {
    pendingMessage = 'Publishing draw …';
  } else if (published) {
    pendingMessage = 'Draw published. Refreshing tables …';
  } else if (receipt.isError) {
    pendingMessage = 'Could not check the draw. The app will check again when it connects.';
  } else if (retryReady) {
    pendingMessage = canTrigger && status.can_draw
      ? 'The draw has not been confirmed. Retry when you are ready.'
      : 'Waiting for a draw to become available. The app will keep checking.';
  }

  return <section className={panel} aria-label="Tournament draw">
    {running && <>
      <p>{status.free_tables.length} free {status.free_tables.length === 1 ? 'table' : 'tables'} · {status.available_players} available {status.available_players === 1 ? 'player' : 'players'}</p>
      {status.waiting && <p>{status.hold_reason
        ? holdReasons[status.hold_reason] : 'Waiting for another table to improve the draw.'}
        {status.hold_until && <> Automatic draw by {new Date(status.hold_until)
          .toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', second: '2-digit' })}.</>}
      </p>}
    </>}
    {canManage && requestId && <p role="status" className="text-sm">{pendingMessage}</p>}
    {message && <p role="status" className="text-sm">{message}</p>}
    {rejection && <p role="alert" className="text-sm">{rejection}</p>}
    {canTrigger && <button className={primary} disabled={busy || mutation.isPending || !status.can_draw || (!!requestId && !retryReady)}
      onClick={() => {
        const id = requestId ?? Array.from(crypto.getRandomValues(new Uint32Array(4))).join('-');
        try { sessionStorage.setItem(storageKey, id); } catch {}
        setRequestId(id);
        setMessage('');
        setRejection('');
        mutation.mutate(id);
      }}>
      {retryReady ? 'Retry draw' : event.dispatch_mode === 'manual' ? 'Draw next games' : 'Draw now'}
    </button>}
  </section>;
}
