import { useEffect, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';

import Modal from '../components/Modal';
import { api, getOrgOverride } from '../api/client';
import { useCanManage, useMe, useUsersById } from '../api/hooks';
import type { MatchPlayerInput, Mode, User } from '../api/types';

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
  standings: { user_id: number; rank: number; wins: number; games: number; goal_difference: number }[];
}

const panel = 'space-y-3 rounded-xl border border-line bg-paper p-4';
const control = 'rounded-lg border border-line bg-surface px-3 py-2 text-sm min-w-0 max-w-full break-words disabled:opacity-50';
const primary = 'rounded-lg bg-pitch px-3 py-2 text-sm font-medium text-white disabled:opacity-50';
const roleNames = { attacker: 'Sturm', defender: 'Abwehr', singles: 'Spieler' };
const states: Record<string, string> = {
  draft: 'Bereit', running: 'Läuft', paused: 'Pausiert', closing: 'Restspiele', finished: 'Beendet',
};

function usePlayMutation() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: ({ method, path, body }: { method: 'post' | 'put'; path: string; body?: unknown }) =>
      api[method](path, body),
    onSuccess: async () => {
      await Promise.all(['play', 'matches', 'users', 'leaderboard', 'user-stats', 'global-stats'].map((key) =>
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

function TableCard({ game, table, users, allowed, draftKey, held }: {
  game?: Assignment;
  table: string;
  users: Record<number, User>;
  allowed: boolean;
  draftKey?: string;
  held?: boolean;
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
  const valid = game && scores.every((s) => s !== '' && Number.isInteger(Number(s)) && Number(s) >= 0)
    && Math.max(...scores.map(Number)) === game.goals && Number(scores[0]) !== Number(scores[1]);
  return (
    <article className={panel}>
      <h3 className="font-semibold">{table}</h3>
      {!game ? <p className="text-sm text-ink2">{held ? 'Wartet auf einen weiteren Tisch' : 'Frei'}</p> : (
        <>
          <p className="text-sm text-ink2">Bis {game.goals} Tore</p>
          <form onSubmit={(e) => {
            e.preventDefault();
            if (valid) action.mutate({ method: 'post', path: `/api/play/assignments/${game.id}/result`,
              body: { team1_score: Number(scores[0]), team2_score: Number(scores[1]), swap_roles: swaps } }, { onSuccess: forgetDraft });
          }}>
            <div className="grid grid-cols-2 gap-3">
              {([1, 2] as const).map((team) => (
                <fieldset key={team} className="min-w-0 space-y-2">
                  <legend className="font-medium">Team {team}</legend>
                  {game.players.filter((p) => p.team === team).map((p) => {
                    const role = swaps.includes(team)
                      ? p.position === 'attacker' ? 'defender' : 'attacker'
                      : p.position;
                    return <p key={p.user_id} className="break-words text-sm">{users[p.user_id]?.name ?? p.user_id}
                      {' · '}{roleNames[role]}</p>;
                  })}
                  {allowed && game.mode === 'doubles' && <label className="block text-xs">
                    <input type="checkbox" checked={swaps.includes(team)} onChange={(e) =>
                      updateDraft({ scores, swaps: e.target.checked ? [...swaps, team] : swaps.filter((t) => t !== team) })} />
                    {' '}Positionen tauschen
                  </label>}
                  {allowed && <input aria-label={`Tore Team ${team}`} type="number" inputMode="numeric"
                    min={0} max={game.goals} required value={scores[team - 1]} className={`${control} w-full`}
                    onChange={(e) => updateDraft({ swaps, scores: team === 1 ? [e.target.value, scores[1]] : [scores[0], e.target.value] })} />}
                </fieldset>
              ))}
            </div>
            {allowed && <div className="mt-3 flex flex-wrap gap-2">
              <button className={primary} disabled={!valid || action.isPending}>Ergebnis speichern</button>
              <button type="button" className={control} disabled={action.isPending}
                onClick={() => setConfirmCancel(true)}>
                Spiel abbrechen
              </button>
            </div>}
          </form>
          {!valid && <p className="mt-2 text-sm text-ink2">Beide Ergebnisse eingeben. Genau ein Team erreicht {game.goals} Tore.</p>}
          <Modal open={confirmCancel} onClose={() => setConfirmCancel(false)} title="Spiel abbrechen?">
            <p>Es wird kein Ergebnis gespeichert. Die nächste Auslosung kann sofort beginnen.</p>
            <button type="button" className={control} disabled={action.isPending}
              onClick={() => action.mutate({ method: 'post', path: `/api/play/assignments/${game.id}/cancel` },
                { onSuccess: () => { forgetDraft(); setConfirmCancel(false); } })}>Abbruch bestätigen</button>
            {action.error && <p role="alert">{action.error.message}</p>}
          </Modal>
          {action.error && <p role="alert" className="text-sm text-red-600">{action.error.message}</p>}
        </>
      )}
    </article>
  );
}

export default function PlayPage({ office = false }: { office?: boolean }) {
  const users = useUsersById();
  const canManage = useCanManage();
  const me = useMe().data;
  const scope = me && `kicker:score:${me.id}:${getOrgOverride() ?? me.organization_id}:`;
  const gameKey = (game?: Assignment) => game && scope ? `${scope}${game.id}` : undefined;
  const [confirmClose, setConfirmClose] = useState(false);
  const action = usePlayMutation();
  const [eventId, setEventId] = useState<number>();
  const [selected, setSelected] = useState<number[]>([]);
  const board = useQuery({
    queryKey: ['play', 'board'], queryFn: () => api.get<Board>('/api/play'), refetchInterval: 3000,
  });
  const currentId = eventId ?? board.data?.events[0]?.id;
  const event = useQuery({
    queryKey: ['play', 'event', currentId],
    queryFn: () => api.get<EventDetails>(`/api/play/events/${currentId}`),
    enabled: !office && currentId !== undefined,
    refetchInterval: 3000,
  });
  useEffect(() => {
    if (!scope || !board.data || board.error) return;
    try {
      const active = new Set(board.data.assignments.map((game) => `${scope}${game.id}`));
      for (const key of Object.keys(sessionStorage)) {
        if (key.startsWith(scope) && !active.has(key)) sessionStorage.removeItem(key);
      }
    } catch {}
  }, [scope, board.data, board.error]);
  if (board.error && !board.data) return <p role="alert" className="p-4">
    Tischstatus konnte nicht geladen werden. <button onClick={() => board.refetch()}>Erneut versuchen</button>
  </p>;
  if (!board.data) return <p className="p-4">Lädt …</p>;
  const { events, assignments, office: queue, queue: checkedIn } = board.data;
  const detail = event.data;
  const send = (method: 'post' | 'put', path: string, body?: unknown) =>
    action.mutate({ method, path: `/api/play${path}`, body });
  const people = Object.values(users).sort((a, b) => a.name.localeCompare(b.name));
  const officeGame = assignments.find((game) => game.tournament_id === null);
  const playing = new Set(assignments.flatMap((game) => game.players.map((p) => p.user_id)));
  const eventGames = assignments.filter((game) => game.tournament_id === detail?.id);
  const activeIds = new Set(eventGames.flatMap((game) => game.players.map((p) => p.user_id)));
  const activeEvent = events.some((item) => item.state !== 'finished');
  const controls = detail?.state === 'draft' ? ['start', 'close']
    : detail?.state === 'paused' ? ['resume', 'close']
      : detail?.state === 'running' ? ['pause', 'close'] : [];
  const labels: Record<string, string> = { start: 'Starten', close: 'Auslosung beenden', resume: 'Fortsetzen', pause: 'Pausieren' };

  return <div className="h-full overflow-auto">
    <div className="mx-auto max-w-5xl space-y-4 p-4">
      <h1 className="text-xl font-semibold">{office ? 'Warteliste' : 'Turniere'}</h1>
      {board.error && <p role="alert">Verbindung unterbrochen. Der Tischstatus kann veraltet sein. <button onClick={() => board.refetch()}>Erneut versuchen</button></p>}
      {action.error && <p role="alert" className="text-red-600">{action.error.message}</p>}
      {office ? <>
        {board.data.regroup_hold?.table_name === queue.table || assignments.some((game) => game.table_name === queue.table && game.tournament_id !== null)
          ? <p className={panel}>Der Tisch ist durch ein Turnierspiel belegt.</p>
          : <TableCard key={gameKey(officeGame) ?? 'free'} draftKey={gameKey(officeGame)} table={queue.table} game={officeGame} users={users} allowed />}
        <section className={panel}>
          <div className="flex flex-wrap gap-2">
            <select aria-label="Spielmodus" className={control} value={queue.mode} disabled={action.isPending}
              onChange={(e) => send('put', '/office', { enabled: queue.enabled, mode: e.target.value })}>
              <option value="doubles">2v2</option><option value="singles">1v1</option>
            </select>
            <button type="button" className={primary} disabled={action.isPending}
              onClick={() => send('put', '/office', { enabled: !queue.enabled, mode: queue.mode })}>
              {queue.enabled ? 'Warteliste pausieren' : 'Warteliste starten'}
            </button>
          </div>
          <h2 className="font-semibold">Wartende</h2>
          <ol className="list-decimal space-y-1 pl-5 text-sm">
            {checkedIn.filter((id) => !playing.has(id)).map((id) => <li key={id}>{users[id]?.name ?? id}</li>)}
          </ol>
          <div className="flex flex-wrap gap-2">
            {people.map((p) => <button key={p.id} className={control} disabled={action.isPending}
              aria-pressed={checkedIn.includes(p.id)}
              onClick={() => send('put', `/office/players/${p.id}?present=${!checkedIn.includes(p.id)}`)}>
              {checkedIn.includes(p.id) ? '✓ ' : '+ '}{p.name}{playing.has(p.id) ? ' · Spielt' : ''}
            </button>)}
          </div>
        </section>
      </> : <>
        {events.length > 0 && <select aria-label="Turnier" className={control} value={currentId}
          onChange={(e) => setEventId(Number(e.target.value))}>
          {events.map((item) => <option value={item.id} key={item.id}>{item.name} · {states[item.state]}</option>)}
        </select>}
        {canManage && !activeEvent && <form className={panel} onSubmit={(e) => {
          e.preventDefault();
          const fields = new FormData(e.currentTarget);
          action.mutate({ method: 'post', path: '/api/play/events', body: {
            name: fields.get('name'), tables: String(fields.get('tables')).split(',').map((table) => table.trim()),
            goals: Number(fields.get('goals')), target: Number(fields.get('target')), player_ids: selected,
            dispatch_mode: fields.get('regroup') ? 'regroup' : 'immediate',
          } }, { onSuccess: (data) => { setEventId((data as { id: number }).id); setSelected([]); } });
        }}>
          <h2 className="font-semibold">Turnier anlegen</h2>
          <div className="grid gap-2 sm:grid-cols-2">
            <label>Name <input className={`${control} w-full`} name="name" required maxLength={128} /></label>
            <label>Tische (mit Komma trennen) <input className={`${control} w-full`} name="tables" required defaultValue="Table 1, Table 2" /></label>
            <label>Tore zum Sieg <input className={`${control} w-full`} name="goals" type="number" min={1} max={99} defaultValue={5} required /></label>
            <label>Spiele pro Person <input className={`${control} w-full`} name="target" type="number" min={1} max={99} defaultValue={5} required /></label>
          </div>
          <label className="block"><input type="checkbox" name="regroup" /> Auf einen weiteren Tisch warten, wenn sonst dieselben vier Personen spielen würden</label>
          <fieldset>
            <legend>Teilnehmende ({selected.length})</legend>
            <div className="flex flex-wrap gap-2">
              {people.map((p) => <label key={p.id} className={control}><input type="checkbox"
                checked={selected.includes(p.id)} onChange={(e) => setSelected(e.target.checked
                  ? [...selected, p.id] : selected.filter((id) => id !== p.id))} /> {p.name}</label>)}
            </div>
          </fieldset>
          <button className={primary} disabled={selected.length < 4 || action.isPending}>Anlegen</button>
        </form>}
        {!events.length && !canManage && <p>Es gibt noch kein Turnier. <a href="/office">Zur Warteliste</a></p>}
        {event.error && <p role="alert">{event.error.message}</p>}
        {detail && <>
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="mr-auto text-lg font-medium">{detail.name} · {states[detail.state]}</h2>
            <a className={control} href={`/stats/games?event_id=${detail.id}`}>Ergebnisse</a>
            {canManage && controls.map((type) => <button key={type} className={control} disabled={action.isPending}
              onClick={() => type === 'close' ? setConfirmClose(true) : send('post', `/events/${detail.id}/${type}`)}>{labels[type]}</button>)}
          </div>
          <Modal open={confirmClose} onClose={() => setConfirmClose(false)} title="Auslosung beenden?">
            <p>Es werden keine neuen Spiele ausgelost. Laufende Spiele können noch gewertet werden.</p>
            <button type="button" className={control} disabled={action.isPending}
              onClick={() => action.mutate({ method: 'post', path: `/api/play/events/${detail.id}/close` },
                { onSuccess: () => setConfirmClose(false) })}>Auslosung endgültig beenden</button>
            {action.error && <p role="alert">{action.error.message}</p>}
          </Modal>
          {detail.regroup_hold && <div className={panel}>Auslosung wartet auf einen weiteren Tisch. {canManage &&
            <button className={control} disabled={action.isPending}
              onClick={() => send('post', `/events/${detail.id}/draw-now`)}>Jetzt auslosen</button>}</div>}
          {detail.state !== 'finished' && <div className="grid gap-3 sm:grid-cols-2">
            {detail.tables.map((table) => {
              const game = eventGames.find((a) => a.table_name === table);
              return <TableCard key={gameKey(game) ?? table} draftKey={gameKey(game)} held={detail.regroup_hold?.table_name === table} game={game} table={table} users={users} allowed={canManage} />;
            })}
          </div>}
          {detail.state !== 'finished' && <section className={panel}>
            <h3 className="font-semibold">Teilnehmende</h3>
            <ul className="space-y-2">
              {detail.entrants.map((p) => {
                const games = detail.standings.find((row) => row.user_id === p.user_id)?.games ?? 0;
                return <li key={p.user_id} className="flex flex-wrap items-center justify-between gap-2 text-sm">
                  <span>{users[p.user_id]?.name ?? p.user_id} · {games}/{detail.target} · {p.withdrawn ? 'Abgemeldet'
                    : activeIds.has(p.user_id) ? 'Spielt' : games >= detail.target ? 'Fertig' : 'Wartet'}</span>
                  {canManage && detail.state !== 'closing' && <button className={control} disabled={action.isPending}
                    onClick={() => send('put', `/events/${detail.id}/players/${p.user_id}?withdrawn=${!p.withdrawn}`)}>
                    {p.withdrawn ? 'Anmelden' : 'Abmelden'}
                  </button>}
                </li>;
              })}
            </ul>
          </section>}
          <section className={panel}>
            <h3 className="font-semibold">Rangliste</h3>
            <table className="w-full text-left text-sm">
              <thead><tr><th>Platz</th><th>Spieler</th><th>Siege</th><th>Spiele</th><th>Tore ±</th></tr></thead>
              <tbody>{detail.standings.map((row) => <tr className="border-t border-line" key={row.user_id}>
                <td>{row.rank}</td><td>{users[row.user_id]?.name ?? row.user_id}</td>
                <td>{row.wins}</td><td>{row.games}</td><td>{row.goal_difference}</td>
              </tr>)}</tbody>
            </table>
          </section>
        </>}
      </>}
    </div>
  </div>;
}
