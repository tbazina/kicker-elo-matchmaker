import { formatTime } from '../utils/date';
import { Link } from 'react-router-dom';

import { useMe } from '../api/hooks';
import type { Match, MatchPlayer, PlayerDisplay, Position, User } from '../api/types';
import Avatar from './Avatar';

const POS_ABBR: Record<Position, string> = {
  attacker: '⚔',
  defender: '🛡',
  singles: '🤺',
};

// Match pitch layout: Team1 has A on top / S on bottom,
// Team2 has S on top / A on bottom (mirrored positions).
function pitchOrder(pos: Position, team: 1 | 2): number {
  if (pos === 'singles') return 0;
  if (team === 1) return pos === 'defender' ? 0 : 1;
  return pos === 'attacker' ? 0 : 1;
}

export default function MatchCard({
  match,
  usersById,
  playerDisplay = {},
  date,
  onCorrect,
  className,
}: {
  match: Match;
  usersById: Record<number, User>;
  playerDisplay?: PlayerDisplay;
  date?: string;
  onCorrect?: () => void;
  className?: string;
}) {
  const me = useMe();
  const meId = me.data?.id ?? null;
  const team1 = match.players
    .filter((p) => p.team === 1)
    .sort((a, b) => pitchOrder(a.position, 1) - pitchOrder(b.position, 1));
  const team2 = match.players
    .filter((p) => p.team === 2)
    .sort((a, b) => pitchOrder(a.position, 2) - pitchOrder(b.position, 2));
  const displayDate = date ?? formatTime(new Date(match.created_at));

  return (
    <div className={`rounded-xl bg-paper p-3 ring-1 ring-line ${className ?? ''}`}>
      <div className="mb-2 flex items-start justify-between gap-2 text-[10px] uppercase tracking-wider text-ink2">
        <span>{match.mode === 'doubles' ? '2v2' : '1v1'}</span>
        <span className="flex min-w-0 items-start gap-2">
          <span className="min-w-0 [overflow-wrap:anywhere]">{[match.event_name, match.table_name, displayDate].filter(Boolean).join(' · ')}</span>
          {onCorrect && (
            <button
              type="button"
              onClick={onCorrect}
              className="shrink-0 rounded px-1 py-0.5 text-[10px] font-medium text-accent hover:bg-accent/10"
            >
              Correct
            </button>
          )}
        </span>
      </div>
      <div className="grid gap-3 sm:grid-cols-2 sm:gap-2">
        {([1, 2] as const).map((team) => {
          const winner = match.winner_team === team;
          return (
            <div key={team} role="group" aria-label={`Team ${team}${winner ? ', winner' : ''}`}
              className={`grid min-w-0 grid-cols-[minmax(0,1fr)_auto] items-center gap-2 ${
                team === 2 ? 'sm:grid-cols-[auto_minmax(0,1fr)]' : ''
              }`}>
              <TeamLine
                players={team === 1 ? team1 : team2}
                usersById={usersById}
                playerDisplay={playerDisplay}
                align={team === 1 ? 'right' : 'left'}
                isWinner={winner}
                meId={meId}
              />
              <span className={`min-w-[2rem] rounded px-1 text-center text-xl font-bold tabular-nums ${
                winner ? 'bg-surface text-ink ring-1 ring-ink2' : 'text-ink2'
              } ${team === 2 ? 'sm:col-start-1 sm:row-start-1' : ''}`}>
                <span className="sr-only">Goals: </span>
                {team === 1 ? match.team1_score : match.team2_score}
              </span>
            </div>
          );
        })}
      </div>
    </div>
  );
}

function TeamLine({
  players,
  usersById,
  playerDisplay,
  align,
  isWinner,
  meId,
}: {
  players: MatchPlayer[];
  usersById: Record<number, User>;
  playerDisplay: PlayerDisplay;
  align: 'left' | 'right';
  isWinner: boolean;
  meId: number | null;
}) {
  return (
    <div
      className={`flex min-w-0 flex-col gap-1 ${align === 'right' ? 'sm:items-end' : 'sm:items-start'}`}
    >
      {players.map((p) => {
        const display = playerDisplay[p.user_id];
        const user = display?.inactive ? undefined : usersById[p.user_id];
        const name = display?.name ?? user?.name ?? 'Player unavailable';
        const delta = p.rating_delta;
        const posLabel = POS_ABBR[p.position];
        const isMe = p.user_id === meId;
        const row = `flex min-w-0 max-w-full items-center gap-1.5 ${
          align === 'right' ? 'sm:flex-row-reverse sm:text-right' : ''
        }`;
        const content = (
          <>
            {(display || user) && <Avatar user={{ name, avatar_url: user?.avatar_url ?? null }}
              size="sm" className={`shrink-0 ${isMe ? 'ring-2 ring-pitch' : ''}`} />}
            <span
              className={`min-w-0 [overflow-wrap:anywhere] text-sm ${isWinner ? 'font-semibold text-ink' : 'text-ink2'} ${isMe ? 'underline decoration-pitch/40 underline-offset-2' : ''}`}
            >
              {name}{display?.inactive && <span className="text-ink2"> · Inactive</span>}
            </span>
            {posLabel && (
              <span className="shrink-0 text-[10px] font-semibold text-ink2" role="img" aria-label={p.position}>{posLabel}</span>
            )}
            <span
              className={`shrink-0 text-[11px] tabular-nums font-medium ${
                delta >= 0 ? 'text-ink' : 'text-ink2'
              }`}
            >
              {delta >= 0 ? '+' : ''}
              {delta.toFixed(0)}
            </span>
          </>
        );
        return !display?.inactive && (user || display)
          ? <Link className={row} key={p.user_id} to={`/stats/users/${p.user_id}`}>{content}</Link>
          : <div className={row} key={p.user_id}>{content}</div>;
      })}
    </div>
  );
}
