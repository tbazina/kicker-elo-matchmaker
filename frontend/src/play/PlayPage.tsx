import { useEffect, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';

import Modal from '../components/Modal';
import { api } from '../api/client';
import { useCanManage, useOrganisationScope, useUsers } from '../api/hooks';
import type { MatchPlayerInput, Mode, PlayerDisplay } from '../api/types';

interface Assignment {
  id: number;
  tournament_id: number | null;
  table_name: string;
  goals: number;
  mode: Mode;
  players: MatchPlayerInput[];
}

interface EventSummary { id: number; name: string; state: string }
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
  dispatch_mode: string;
  regroup_hold: RegroupHold | null;
  tables: string[];
  goals: number;
  target: number;
  entrants: { user_id: number; withdrawn: boolean }[];
  player_display?: PlayerDisplay;
  standings: { user_id: number; rank: number; wins: number; games: number; goal_difference: number }[];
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
    mutationFn: ({ method, path, body }: { method: 'post' | 'put'; path: string; body?: unknown }) =>
      api[method](path, body, scope.override),
    onSuccess: async () => {
      await Promise.all(['play', 'manual-status', 'matches', 'users', 'leaderboard', 'user-stats', 'global-stats'].map((key) =>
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
  const draftPrefix = `kicker:score:${scope.key}:`;
  const gameKey = (game?: Assignment) => game ? `${draftPrefix}${game.id}` : undefined;
  const [confirmClose, setConfirmClose] = useState(false);
  const action = usePlayMutation();
  const [eventId, setEventId] = useState<number>();
  const [selected, setSelected] = useState<number[]>([]);
  const board = useQuery({
    queryKey: ['play', 'board', scope.key],
    queryFn: () => api.get<Board>('/api/play', scope.override),
    refetchOnMount: 'always',
    refetchInterval: 3000,
  });
  const currentId = eventId ?? board.data?.events[0]?.id;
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
  if (board.error && !board.data) return <p role="alert" className="p-4">
    Could not load the table status. <button onClick={() => board.refetch()}>Try again</button>
  </p>;
  if (!board.data) return <p className="p-4">Loading …</p>;
  const { events, assignments, assignment_player_names: names = {}, office: queue, queue: checkedIn } = board.data;
  const detail = event.data;
  const send = (method: 'post' | 'put', path: string, body?: unknown) =>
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
  const labels: Record<string, string> = { start: 'Start', close: 'End the draw', resume: 'Resume', pause: 'Pause' };

  return <div className="h-full overflow-auto">
    <div className="mx-auto w-full max-w-5xl space-y-4 p-4 [overflow-wrap:anywhere]">
      <h1 className="text-xl font-semibold">{office ? 'Queue' : 'Tournaments'}</h1>
      {board.error && <p role="alert">Connection interrupted. The table status may be out of date. <button onClick={() => board.refetch()}>Try again</button></p>}
      {action.error && <p role="alert" className="text-red-600">{action.error.message}</p>}
      {office ? <>
        {board.data.regroup_hold?.table_name === queue.table || assignments.some((game) => game.table_name === queue.table && game.tournament_id !== null)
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
        {events.length > 0 && <select aria-label="Tournament" className={control} value={currentId}
          onChange={(e) => setEventId(Number(e.target.value))}>
          {events.map((item) => <option value={item.id} key={item.id}>{item.name} · {states[item.state]}</option>)}
        </select>}
        {canManage && !activeEvent && <form className={panel} onSubmit={(e) => {
          e.preventDefault();
          if (!roster.data) return;
          const fields = new FormData(e.currentTarget);
          action.mutate({ method: 'post', path: '/api/play/events', body: {
            name: fields.get('name'), tables: String(fields.get('tables')).split(',').map((table) => table.trim()),
            goals: Number(fields.get('goals')), target: Number(fields.get('target')), player_ids: selected,
            dispatch_mode: fields.get('regroup') ? 'regroup' : 'immediate',
          } }, { onSuccess: (data) => { setEventId((data as { id: number }).id); setSelected([]); } });
        }}>
          <h2 className="font-semibold">Create tournament</h2>
          <div className="grid gap-2 sm:grid-cols-2">
            <label>Name <input className={`${control} w-full`} name="name" required maxLength={128} /></label>
            <label>Tables (comma-separated) <input className={`${control} w-full`} name="tables" required defaultValue="Table 1, Table 2" /></label>
            <label>Goals to win <input className={`${control} w-full`} name="goals" type="number" min={1} max={99} defaultValue={5} required /></label>
            <label>Games per player <input className={`${control} w-full`} name="target" type="number" min={1} max={99} defaultValue={5} required /></label>
          </div>
          <label className="block"><input type="checkbox" name="regroup" /> Wait for another table when the same four players would play again</label>
          <fieldset>
            <legend>Participants ({selected.length})</legend>
            {rosterWarning}
            <div className="flex flex-wrap gap-2">
              {people.map((p) => <label key={p.id} className={control}><input type="checkbox"
                checked={selected.includes(p.id)} onChange={(e) => setSelected(e.target.checked
                  ? [...selected, p.id] : selected.filter((id) => id !== p.id))} /> {p.name}</label>)}
            </div>
          </fieldset>
          <button className={primary} disabled={!roster.data || selected.length < 4 || action.isPending}>Create</button>
        </form>}
        {!events.length && !canManage && <p>There are no tournaments yet. <a href="/office">Go to the queue</a></p>}
        {event.error && <p role="alert">{event.error.message}</p>}
        {detail && <>
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="mr-auto min-w-0 text-lg font-medium">{detail.name} · {states[detail.state]}</h2>
            <a className={control} href={`/stats/games?event_id=${detail.id}`}>Results</a>
            {canManage && controls.map((type) => <button key={type} className={control} disabled={action.isPending}
              onClick={() => type === 'close' ? setConfirmClose(true) : send('post', `/events/${detail.id}/${type}`)}>{labels[type]}</button>)}
          </div>
          <Modal open={confirmClose} onClose={() => setConfirmClose(false)} title="End the draw?">
            <p>Games already in progress can still be scored. The draw will stop.</p>
            <button type="button" className={control} disabled={action.isPending}
              onClick={() => action.mutate({ method: 'post', path: `/api/play/events/${detail.id}/close` },
                { onSuccess: () => setConfirmClose(false) })}>Confirm ending the draw</button>
            {action.error && <p role="alert">{action.error.message}</p>}
          </Modal>
          {detail.regroup_hold && <div className={panel}>The draw is waiting for another table. {canManage &&
            <button className={control} disabled={action.isPending}
              onClick={() => send('post', `/events/${detail.id}/draw-now`)}>Draw now</button>}</div>}
          {detail.state !== 'finished' && <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            {detail.tables.map((table) => {
              const game = eventGames.find((a) => a.table_name === table);
              return <TableCard key={gameKey(game) ?? table} draftKey={gameKey(game)} held={board.data?.regroup_hold?.table_name === table} occupied={officeGame?.table_name === table} game={game} table={table} names={names} retry={retryBoard} allowed={canManage} />;
            })}
          </div>}
          {detail.state !== 'finished' && <section className={panel}>
            <h3 className="font-semibold">Participants</h3>
            {rosterWarning}
            <ul className="space-y-2">
              {detail.entrants.map((p) => {
                const games = detail.standings.find((row) => row.user_id === p.user_id)?.games ?? 0;
                const inactive = detail.player_display?.[p.user_id]?.inactive;
                return <li key={p.user_id} className="flex flex-wrap items-center justify-between gap-2 text-sm">
                  <span>{eventPlayerName(p.user_id)} · {games}/{detail.target} · {inactive ? 'Inactive' : p.withdrawn ? 'Withdrawn'
                    : activeIds.has(p.user_id) ? 'Playing' : games >= detail.target ? 'Done' : 'Waiting'}</span>
                  {canManage && !inactive && detail.state !== 'closing' && (names[p.user_id] || rosterNames.has(p.user_id)) && <button className={control} disabled={action.isPending}
                    onClick={() => send('put', `/events/${detail.id}/players/${p.user_id}?withdrawn=${!p.withdrawn}`)}>
                    {p.withdrawn ? 'Sign in' : 'Withdraw'}
                  </button>}
                </li>;
              })}
            </ul>
          </section>}
          <section className={panel}>
            <h3 className="font-semibold">Leaderboard</h3>
            <table className="w-full table-fixed text-left text-sm [&_td]:px-0.5 [&_th]:px-0.5">
              <thead><tr><th className="w-10">Rank</th><th className="w-2/5">Player</th><th>Wins</th><th>Games</th><th>Goal difference</th></tr></thead>
              <tbody>{detail.standings.map((row) => <tr className="border-t border-line" key={row.user_id}>
                <td>{row.rank}</td><td>
                  {eventPlayerName(row.user_id)}
                  {detail.player_display?.[row.user_id]?.inactive && <span className="text-ink2"> · Inactive</span>}
                </td>
                <td>{row.wins}</td><td>{row.games}</td><td>{row.goal_difference}</td>
              </tr>)}</tbody>
            </table>
          </section>
        </>}
      </>}
    </div>
  </div>;
}
