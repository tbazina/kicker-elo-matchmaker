import { useCallback, useId, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  CartesianGrid,
  Line,
  LineChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';

import { useGlobalStats, useMatches, useUsers } from '../api/hooks';
import type { LeaderboardMode, Match, User } from '../api/types';
import PerformanceReport from './PerformanceReport';
import Avatar from '../match/Avatar';
import { cssVar, useTheme } from '../theme';
import { formatShortDate } from '../utils/date';

function initials(name: string): string {
  const parts = name.trim().split(/\s+/);
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return (parts[0][0] + parts[parts.length - 1][0]).toUpperCase();
}

// Warm/earth palette — only shades of green, orange, beige, brown. No blues.
const LINE_COLORS_LIGHT = [
  '#1a3d2e', // pitch green
  '#d97706', // accent orange
  '#c9a36c', // beige
  '#8b6440', // wood brown
  '#3d6b54', // light pitch
  '#a8581a', // deep orange
  '#7a8c5a', // olive
  '#c97b5b', // terracotta
  '#5b3a1f', // dark wood
  '#a8946c', // tan
];

const LINE_COLORS_DARK = [
  '#4ade80', // brighter green
  '#f59e0b', // accent orange
  '#c9a36c', // beige
  '#a8825a', // lighter wood
  '#6fbb8e', // light pitch
  '#e07e2a', // deep orange
  '#a3b87a', // olive
  '#e09a7d', // terracotta
  '#a8825a', // lighter dark wood
  '#c4b08a', // tan
];

export default function StatsPage() {
  const usersQ = useUsers();
  const matchesQ = useMatches({ limit: 200 });
  const globalQ = useGlobalStats();
  const [chartMode, setChartMode] = useState<LeaderboardMode>('doubles');
  const [chartFullscreen, setChartFullscreen] = useState(false);
  const [highlightedPlayer, setHighlightedPlayer] = useState<number | null>(null);
  const [theme] = useTheme();
  const LINE_COLORS = theme === 'dark' ? LINE_COLORS_DARK : LINE_COLORS_LIGHT;

  const players = useMemo(() => {
    const data = usersQ.data ?? [];
    return [...data].sort((a, b) => {
      const totalA = a.games_attacker + a.games_defender + a.games_singles;
      const totalB = b.games_attacker + b.games_defender + b.games_singles;
      if (totalA !== totalB) return totalB - totalA;
      return a.name.localeCompare(b.name);
    });
  }, [usersQ.data]);

  const activeInMode = useMemo(() => {
    if (chartMode === 'doubles') {
      return players.filter((p) => p.games_attacker + p.games_defender > 0);
    }
    const gamesKey = `games_${chartMode}` as const;
    return players.filter((p) => p[gamesKey] > 0);
  }, [players, chartMode]);

  const colorByUserId = useMemo(() => {
    const m = new Map<number, string>();
    activeInMode.forEach((p, i) => m.set(p.id, LINE_COLORS[i % LINE_COLORS.length]));
    return m;
  }, [activeInMode, LINE_COLORS]);

  const toggleHighlight = useCallback((id: number) => {
    setHighlightedPlayer((prev) => (prev === id ? null : id));
  }, []);

  const chartProps = {
    mode: chartMode,
    activePlayers: activeInMode,
    matches: matchesQ.data?.items ?? [],
    colorByUserId,
    highlightedPlayer,
    onHighlight: toggleHighlight,
  };

  return (
    <div className="mx-auto flex h-full w-full max-w-3xl flex-col">
      {globalQ.data && (
        <div className="grid shrink-0 grid-cols-4 gap-2 px-3 py-3 text-center text-xs">
          <Stat label="Games" value={globalQ.data.total_matches} to="/stats/games" />
          <Stat label="2v2" value={globalQ.data.doubles_matches} to="/stats/games?mode=doubles" />
          <Stat label="1v1" value={globalQ.data.singles_matches} to="/stats/games?mode=singles" />
        </div>
      )}

      <div className="min-h-0 flex-1 overflow-y-auto">
        <PerformanceReport />
        <Leaderboard
          players={players}
          colorByUserId={colorByUserId}
          highlightedPlayer={highlightedPlayer}
          onHighlight={toggleHighlight}
        />
      </div>

      <div className="shrink-0 border-t border-line bg-paper px-3 pb-3 pt-3">
        <div className="mb-2 flex items-center justify-between">
          <div className="flex items-center gap-2">
            <h3 className="text-xs uppercase tracking-wider text-ink2">Elo history</h3>
            <button
              type="button"
              onClick={() => setChartFullscreen(true)}
              className="rounded p-0.5 text-ink2 hover:text-ink"
              aria-label="Full screen"
            >
              <FullscreenIcon />
            </button>
          </div>
          <ModePicker mode={chartMode} onChange={setChartMode} />
        </div>
        <ProgressionChart {...chartProps} fullscreen={false} />
      </div>

      {chartFullscreen && (
        <div className="fixed inset-0 z-50 flex flex-col bg-surface">
          <div className="flex shrink-0 items-center justify-between px-3 pb-2 pt-[max(0.75rem,env(safe-area-inset-top))]">
            <ModePicker mode={chartMode} onChange={setChartMode} />
            <button
              type="button"
              onClick={() => setChartFullscreen(false)}
              className="flex h-8 w-8 items-center justify-center rounded-full text-xl text-ink2 ring-1 ring-line hover:text-ink"
              aria-label="Exit full screen"
            >
              ×
            </button>
          </div>
          <div className="min-h-0 flex-1 px-3 pb-[max(0.75rem,env(safe-area-inset-bottom))]">
            <ProgressionChart {...chartProps} fullscreen={true} />
          </div>
        </div>
      )}
    </div>
  );
}

function FullscreenIcon() {
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      viewBox="0 0 20 20"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.5}
      strokeLinecap="round"
      strokeLinejoin="round"
      className="h-4 w-4"
    >
      <path d="M3 7V3h4M13 3h4v4M17 13v4h-4M7 17H3v-4" />
    </svg>
  );
}

function Stat({ label, value, to }: { label: string; value: number; to: string }) {
  return (
    <Link
      to={to}
      className="group relative rounded-lg bg-surface px-2 py-2 ring-1 ring-line transition-colors hover:bg-paper active:bg-paper"
    >
      <div className="text-lg font-semibold tabular-nums">{value}</div>
      <div className="text-[10px] uppercase tracking-wider text-ink2">{label}</div>
      <span className="absolute right-1.5 top-1/2 -translate-y-1/2 text-xs text-ink2/40">›</span>
    </Link>
  );
}

type SortKey = 'doubles' | 'attacker' | 'defender' | 'singles';
type SortDir = 'asc' | 'desc';

function ratingFor(u: User, key: SortKey): number {
  if (key === 'doubles') return (u.rating_attacker + u.rating_defender) / 2;
  if (key === 'attacker') return u.rating_attacker;
  if (key === 'defender') return u.rating_defender;
  return u.rating_singles;
}

function gamesFor(u: User, key: SortKey): number {
  if (key === 'doubles') return u.games_attacker + u.games_defender;
  if (key === 'attacker') return u.games_attacker;
  if (key === 'defender') return u.games_defender;
  return u.games_singles;
}

const GRID = 'grid grid-cols-[1fr_auto_auto_auto_1px_auto] items-center gap-x-1';

function Leaderboard({
  players,
  colorByUserId,
  highlightedPlayer,
  onHighlight,
}: {
  players: User[];
  colorByUserId: Map<number, string>;
  highlightedPlayer: number | null;
  onHighlight: (id: number) => void;
}) {
  const [sortBy, setSortBy] = useState<SortKey>('doubles');
  const [sortDir, setSortDir] = useState<SortDir>('desc');

  function toggle(key: SortKey) {
    if (key === sortBy) {
      setSortDir((d) => (d === 'asc' ? 'desc' : 'asc'));
    } else {
      setSortBy(key);
      setSortDir('desc');
    }
  }

  const sorted = useMemo(() => {
    return [...players].sort((a, b) => {
      const aRated = gamesFor(a, sortBy) > 0;
      const bRated = gamesFor(b, sortBy) > 0;
      if (aRated !== bRated) return aRated ? -1 : 1;
      const diff = ratingFor(a, sortBy) - ratingFor(b, sortBy);
      const cmp = sortDir === 'asc' ? diff : -diff;
      return cmp !== 0 ? cmp : a.name.localeCompare(b.name);
    });
  }, [players, sortBy, sortDir]);

  if (players.length === 0) {
    return (
      <div className="px-3 pt-2 text-sm text-ink2">No users.</div>
    );
  }
  return (
    <div className="px-3">
      <div className="overflow-hidden rounded-xl bg-surface ring-1 ring-line">
        <div className={`${GRID} border-b border-line bg-paper px-3 py-2 text-[10px] uppercase tracking-wider text-ink2`}>
          <div>Player</div>
          <SortHeader label="Doubles" col="doubles" sortBy={sortBy} sortDir={sortDir} onClick={toggle} />
          <SortHeader label="Attacker" col="attacker" sortBy={sortBy} sortDir={sortDir} onClick={toggle} small />
          <SortHeader label="Defender" col="defender" sortBy={sortBy} sortDir={sortDir} onClick={toggle} small />
          <div className="mx-1 h-4 w-px bg-line" />
          <SortHeader label="Singles" col="singles" sortBy={sortBy} sortDir={sortDir} onClick={toggle} />
        </div>
        {sorted.map((u) => {
          const color = colorByUserId.get(u.id);
          const dimmed = highlightedPlayer !== null && highlightedPlayer !== u.id;
          return (
            <Link
              to={`/stats/users/${u.id}`}
              key={u.id}
              className={`${GRID} border-b border-line px-3 py-2 last:border-b-0 active:bg-paper transition-opacity ${
                dimmed ? 'opacity-30' : ''
              }`}
              onPointerEnter={() => onHighlight(u.id)}
              onPointerLeave={() => onHighlight(u.id)}
            >
              <div className="flex min-w-0 items-center gap-2">
                <Avatar user={u} size="sm" />
                <div
                  className="min-w-0 flex-1 truncate text-sm font-medium"
                  style={color ? { color } : undefined}
                >
                  {u.name}
                </div>
              </div>
              <RatingCell
                rating={(u.rating_attacker + u.rating_defender) / 2}
                games={u.games_attacker + u.games_defender}
              />
              <RatingCell rating={u.rating_attacker} games={u.games_attacker} small />
              <RatingCell rating={u.rating_defender} games={u.games_defender} small />
              <div className="mx-1 h-4 w-px bg-line" />
              <RatingCell rating={u.rating_singles} games={u.games_singles} />
            </Link>
          );
        })}
      </div>
    </div>
  );
}

function SortHeader({
  label,
  col,
  sortBy,
  sortDir,
  onClick,
  small,
}: {
  label: string;
  col: SortKey;
  sortBy: SortKey;
  sortDir: SortDir;
  onClick: (k: SortKey) => void;
  small?: boolean;
}) {
  const active = sortBy === col;
  return (
    <button
      type="button"
      onClick={() => onClick(col)}
      className={`text-right uppercase tracking-wider ${small ? 'w-10 text-[8px]' : 'w-12'} ${
        active ? 'font-semibold text-pitch' : 'text-ink2'
      }`}
    >
      {label}
      <span className="ml-0.5">{active ? (sortDir === 'desc' ? '▼' : '▲') : ''}</span>
    </button>
  );
}

function RatingCell({ rating, games, small }: { rating: number; games: number; small?: boolean }) {
  return (
    <div
      className={`text-right tabular-nums ${small ? 'w-10 text-[11px] opacity-60' : 'w-12'} ${
        games > 0 ? 'font-semibold text-ink' : 'text-ink2'
      }`}
    >
      {Math.round(rating)}
    </div>
  );
}

function ModePicker({
  mode,
  onChange,
}: {
  mode: LeaderboardMode;
  onChange: (m: LeaderboardMode) => void;
}) {
  return (
    <div className="flex rounded-full bg-surface p-0.5 text-xs ring-1 ring-line">
      <span className="flex items-center rounded-full ring-1 ring-ink2/20">
        <button
          onClick={() => onChange('doubles')}
          className={`rounded-full px-3 py-1 ${
            mode === 'doubles' ? 'bg-pitch text-white font-semibold' : 'text-ink2'
          }`}
        >
          Doubles
        </button>
        <span className="mx-0.5 h-3 w-px bg-line" />
        <button
          onClick={() => onChange('attacker')}
          className={`rounded-full px-2 py-1 text-[10px] ${
            mode === 'attacker' ? 'bg-pitch text-white font-semibold' : 'text-ink2'
          }`}
        >
          Attacker
        </button>
        <button
          onClick={() => onChange('defender')}
          className={`rounded-full px-2 py-1 text-[10px] ${
            mode === 'defender' ? 'bg-pitch text-white font-semibold' : 'text-ink2'
          }`}
        >
          Defender
        </button>
      </span>
      <button
        onClick={() => onChange('singles')}
        className={`rounded-full px-3 py-1 ${
          mode === 'singles' ? 'bg-pitch text-white font-semibold' : 'text-ink2'
        }`}
      >
        Singles
      </button>
    </div>
  );
}

// Number of consecutive matches without playing before a line is faded.
const INACTIVE_GAP = 10;

function ProgressionChart({
  mode,
  activePlayers,
  matches,
  colorByUserId,
  fullscreen,
  highlightedPlayer,
  onHighlight,
}: {
  mode: LeaderboardMode;
  activePlayers: User[];
  matches: Match[];
  colorByUserId: Map<number, string>;
  fullscreen: boolean;
  highlightedPlayer: number | null;
  onHighlight: (id: number) => void;
}) {
  const chartId = useId();

  const data = useMemo(
    () => buildProgressionSeries(mode, activePlayers, matches),
    [mode, activePlayers, matches],
  );

  const { chartData, fadeInfo } = useMemo(() => {
    const playerIds = activePlayers.map((p) => String(p.id));
    const fadeMap = new Map<string, boolean[]>();

    for (const id of playerIds) {
      const fade: boolean[] = [];
      let gap = INACTIVE_GAP;
      for (let i = 0; i < data.length; i++) {
        const changed = i > 0 && data[i][id] !== data[i - 1][id];
        if (changed) gap = 0;
        else gap++;
        fade.push(gap >= INACTIVE_GAP);
      }
      fadeMap.set(id, fade);
    }

    const extended = data.map((point, i) => {
      const row: Record<string, number | string | null> = { ...point };
      for (const id of playerIds) {
        const fade = fadeMap.get(id)!;
        row[`${id}_active`] = fade[i] ? null : (point[id] as number | null);
      }
      return row;
    });

    const info = new Map<string, boolean>();
    for (const id of playerIds) {
      info.set(id, fadeMap.get(id)!.some(Boolean));
    }

    return { chartData: extended, fadeInfo: info };
  }, [data, activePlayers]);

  const xOffsetByUserId = useMemo(() => {
    const offsets = new Map<number, number>();
    if (data.length === 0) return offsets;
    const last = data[data.length - 1];
    const ends = activePlayers
      .map((p) => ({ id: p.id, value: last[String(p.id)] as number | null }))
      .filter((e): e is { id: number; value: number } => typeof e.value === 'number')
      .sort((a, b) => b.value - a.value);
    if (ends.length === 0) return offsets;
    const range = ends[0].value - ends[ends.length - 1].value || 100;
    const clusterGap = Math.max(15, range * 0.08);
    const STEP = 12;
    let i = 0;
    while (i < ends.length) {
      let j = i;
      while (j + 1 < ends.length && ends[j].value - ends[j + 1].value < clusterGap) j++;
      for (let k = i; k <= j; k++) offsets.set(ends[k].id, (k - i) * STEP);
      i = j + 1;
    }
    return offsets;
  }, [data, activePlayers]);

  const sortedPlayers = useMemo(() => {
    if (data.length === 0) return activePlayers;
    const last = data[data.length - 1];
    return [...activePlayers].sort((a, b) => {
      const ra = (last[String(a.id)] as number | null) ?? 0;
      const rb = (last[String(b.id)] as number | null) ?? 0;
      return ra - rb;
    });
  }, [data, activePlayers]);

  if (activePlayers.length === 0) {
    return (
      <div className="flex h-52 items-center justify-center rounded-xl bg-surface text-sm text-ink2 ring-1 ring-line">
        No games in this mode yet.
      </div>
    );
  }

  const lastIdx = data.length - 1;
  const maxOffset = Math.max(0, ...xOffsetByUserId.values());
  const rightMargin = 18 + maxOffset;

  return (
    <div className={`rounded-xl bg-surface p-2 ring-1 ring-line ${fullscreen ? 'h-full' : 'h-56'}`}>
      <ResponsiveContainer width="100%" height="100%">
        <LineChart data={chartData} margin={{ top: 8, right: rightMargin, bottom: 0, left: 0 }}>
          <CartesianGrid stroke={cssVar('line')} />
          <XAxis
            dataKey="idx"
            tick={{ fill: cssVar('ink2'), fontSize: 10 }}
            tickFormatter={(idx) => formatShortDate(data[idx]?.created_at)}
            minTickGap={28}
            axisLine={{ stroke: cssVar('line') }}
            tickLine={{ stroke: cssVar('line') }}
          />
          <YAxis
            domain={['auto', 'auto']}
            width={40}
            tick={{ fill: cssVar('ink2'), fontSize: 11 }}
          />
          <Tooltip
            contentStyle={{
              background: cssVar('surface'),
              border: `1px solid ${cssVar('line')}`,
              color: cssVar('ink'),
            }}
            labelStyle={{ color: cssVar('ink2') }}
            labelFormatter={(idx) => formatShortDate(data[idx as number]?.created_at)}
            formatter={(value, name) => {
              const rawId = String(name).replace(/_active$/, '');
              const p = activePlayers.find((p) => String(p.id) === rawId);
              return [Math.round(Number(value)), p?.name ?? name];
            }}
            itemSorter={(item) => -(Number(item.value) || 0)}
          />
          {/* Ghost lines: full path at reduced opacity — visible where player is inactive */}
          {sortedPlayers.map((p) => {
            const id = String(p.id);
            const color = colorByUserId.get(p.id) ?? '#888';
            const hasInactive = fadeInfo.get(id) ?? false;
            if (!hasInactive) return null;
            const dimmed = highlightedPlayer !== null && highlightedPlayer !== p.id;
            return (
              <Line
                key={`ghost-${p.id}`}
                type="monotone"
                dataKey={id}
                stroke={color}
                strokeWidth={1.5}
                strokeOpacity={dimmed ? 0.05 : 0.2}
                dot={false}
                connectNulls
                isAnimationActive={false}
                tooltipType="none"
              />
            );
          })}
          {/* Active lines: full color, breaks during inactive stretches */}
          {sortedPlayers.map((p) => {
            const id = String(p.id);
            const color = colorByUserId.get(p.id) ?? '#888';
            const hasInactive = fadeInfo.get(id) ?? false;
            const xOffset = xOffsetByUserId.get(p.id) ?? 0;
            const dimmed = highlightedPlayer !== null && highlightedPlayer !== p.id;
            return (
              <Line
                key={`active-${p.id}`}
                type="monotone"
                dataKey={hasInactive ? `${id}_active` : id}
                name={id}
                stroke={color}
                strokeWidth={highlightedPlayer === p.id ? 3.5 : 2}
                strokeOpacity={dimmed ? 0.12 : 1}
                isAnimationActive={false}
                connectNulls={false}
                dot={(props: { cx?: number; cy?: number; index?: number; key?: string }) => {
                  const { cx, cy, index, key } = props;
                  if (index !== lastIdx || cx == null || cy == null) {
                    return <g key={key ?? `dot-${p.id}-${index}`} />;
                  }
                  return (
                    <EndAvatar
                      key={key ?? `end-${p.id}`}
                      cx={cx}
                      cy={cy}
                      color={color}
                      user={p}
                      xOffset={xOffset}
                      dimmed={dimmed}
                      onClick={() => onHighlight(p.id)}
                      clipPrefix={chartId}
                    />
                  );
                }}
              />
            );
          })}
        </LineChart>
      </ResponsiveContainer>
    </div>
  );
}

function EndAvatar({
  cx,
  cy,
  color,
  user,
  xOffset,
  dimmed,
  onClick,
  clipPrefix,
}: {
  cx: number;
  cy: number;
  color: string;
  user: User;
  xOffset: number;
  dimmed?: boolean;
  onClick?: () => void;
  clipPrefix?: string;
}) {
  const r = 10;
  const x = cx + 6 + xOffset;
  const opacity = dimmed ? 0.2 : 1;
  if (user.avatar_url) {
    const clipId = `${clipPrefix ?? ''}end-avatar-clip-${user.id}`;
    return (
      <g opacity={opacity} onClick={onClick} cursor="pointer">
        <defs>
          <clipPath id={clipId}>
            <circle cx={x} cy={cy} r={r} />
          </clipPath>
        </defs>
        <image
          href={user.avatar_url}
          x={x - r}
          y={cy - r}
          width={r * 2}
          height={r * 2}
          clipPath={`url(#${clipId})`}
          preserveAspectRatio="xMidYMid slice"
        />
        <circle cx={x} cy={cy} r={r} fill="none" stroke={color} strokeWidth={1.5} />
      </g>
    );
  }
  return (
    <g opacity={opacity} onClick={onClick} cursor="pointer">
      <circle cx={x} cy={cy} r={r} fill={cssVar('surface')} stroke={color} strokeWidth={1.5} />
      <text
        x={x}
        y={cy}
        textAnchor="middle"
        dy="0.34em"
        fontSize={9}
        fontWeight={700}
        fill={color}
      >
        {initials(user.name)}
      </text>
    </g>
  );
}

type ProgressionPoint = {
  idx: number;
  created_at: string;
  [userId: string]: number | string | null;
};

function buildProgressionSeries(
  mode: LeaderboardMode,
  activePlayers: User[],
  matches: Match[],
): ProgressionPoint[] {
  if (activePlayers.length === 0) return [];
  if (mode === 'doubles') return buildDoublesAverageSeries(activePlayers, matches);

  const relevant = matches
    .filter((m) =>
      mode === 'singles' ? m.mode === 'singles' : m.mode === 'doubles',
    )
    .sort((a, b) => a.created_at.localeCompare(b.created_at));

  const current: Record<string, number> = {};
  for (const p of activePlayers) {
    current[String(p.id)] =
      mode === 'attacker'
        ? p.rating_attacker
        : mode === 'defender'
          ? p.rating_defender
          : p.rating_singles;
  }
  const startingRating: Record<string, number> = { ...current };
  for (const m of [...relevant].reverse()) {
    for (const mp of m.players) {
      if (mp.position !== mode) continue;
      const k = String(mp.user_id);
      if (k in startingRating) startingRating[k] = mp.rating_before;
    }
  }

  const initial: Record<string, number | null> = {};
  for (const k of Object.keys(startingRating)) initial[k] = startingRating[k];

  const firstDate = relevant[0]?.created_at ?? '';
  const data: ProgressionPoint[] = [
    { idx: 0, created_at: firstDate, ...initial },
  ];
  const running = { ...initial };
  let idx = 1;
  for (const m of relevant) {
    for (const mp of m.players) {
      if (mp.position !== mode) continue;
      const k = String(mp.user_id);
      if (k in running) running[k] = mp.rating_after;
    }
    data.push({ idx, created_at: m.created_at, ...running });
    idx++;
  }

  return data;
}

function buildDoublesAverageSeries(activePlayers: User[], matches: Match[]): ProgressionPoint[] {
  const relevant = matches
    .filter((m) => m.mode === 'doubles')
    .sort((a, b) => a.created_at.localeCompare(b.created_at));

  const att: Record<string, number> = {};
  const def: Record<string, number> = {};
  for (const p of activePlayers) {
    att[String(p.id)] = p.rating_attacker;
    def[String(p.id)] = p.rating_defender;
  }
  for (const m of [...relevant].reverse()) {
    for (const mp of m.players) {
      const k = String(mp.user_id);
      if (!(k in att)) continue;
      if (mp.position === 'attacker') att[k] = mp.rating_before;
      else if (mp.position === 'defender') def[k] = mp.rating_before;
    }
  }

  const avg = (): Record<string, number | null> => {
    const out: Record<string, number | null> = {};
    for (const k of Object.keys(att)) out[k] = (att[k] + def[k]) / 2;
    return out;
  };

  const firstDate = relevant[0]?.created_at ?? '';
  const data: ProgressionPoint[] = [{ idx: 0, created_at: firstDate, ...avg() }];
  let idx = 1;
  for (const m of relevant) {
    for (const mp of m.players) {
      const k = String(mp.user_id);
      if (!(k in att)) continue;
      if (mp.position === 'attacker') att[k] = mp.rating_after;
      else if (mp.position === 'defender') def[k] = mp.rating_after;
    }
    data.push({ idx, created_at: m.created_at, ...avg() });
    idx++;
  }
  return data;
}
