import { createStore } from 'zustand';
import type { ManualScore, Mode } from '../api/types';

export type SlotKey =
  | 'team1.attacker'
  | 'team1.defender'
  | 'team2.attacker'
  | 'team2.defender'
  | 'team1.singles'
  | 'team2.singles';

export const DOUBLES_SLOTS: SlotKey[] = [
  'team1.attacker',
  'team1.defender',
  'team2.attacker',
  'team2.defender',
];
export const SINGLES_SLOTS: SlotKey[] = ['team1.singles', 'team2.singles'];
export const slotsForMode = (mode: Mode): SlotKey[] =>
  mode === 'doubles'
    ? DOUBLES_SLOTS
    : SINGLES_SLOTS;

export type PendingScore = { score: ManualScore; names: Record<number, string> };

type SaveState =
  | { kind: 'idle' }
  | { kind: 'saving' | 'unconfirmed'; draft: PendingScore; error?: string }
  | { kind: 'saved' | 'rejected'; draft: PendingScore; error?: string; restoreScore: boolean };

interface MatchState {
  save: SaveState;
  beginSave: (draft: PendingScore) => boolean;
  finishSave: (kind: 'saved' | 'unconfirmed' | 'rejected', error?: string) => void;
  takeRejectedScore: () => void;
  retainPlayers: (active: Set<number>) => void;
  mode: Mode;
  slots: Record<SlotKey, number | null>;
  // Per-placed-player arrival sequence (lower = older). Used to pick the
  // eviction victim when a 5th player is tapped into a full lineup.
  arrival: Record<number, number>;
  nextSeq: number;
  // True once the lineup has been full at least once since the last reset.
  // The first time the lineup fills up, arrivals are randomly shuffled so the
  // initial four are evicted in random order rather than placement order.
  settled: boolean;
  // Players removed when switching to a mode with fewer slots, restored when
  // switching back to a mode with more slots.
  sidelined: number[];
  setMode: (mode: Mode) => void;
  place: (slot: SlotKey, userId: number) => void;
  unplace: (slot: SlotKey) => void;
  togglePlayer: (userId: number) => void;
  swap: (a: SlotKey, b: SlotKey) => void;
  reset: () => void;
  setLineup: (assignments: Partial<Record<SlotKey, number>>) => void;
}

const emptySlots: Record<SlotKey, number | null> = {
  'team1.attacker': null,
  'team1.defender': null,
  'team2.attacker': null,
  'team2.defender': null,
  'team1.singles': null,
  'team2.singles': null,
};

export const findSlotOfPlayer = (
  slots: Record<SlotKey, number | null>,
  userId: number,
): SlotKey | null => {
  for (const k of Object.keys(slots) as SlotKey[]) {
    if (slots[k] === userId) return k;
  }
  return null;
};

const firstEmpty = (slots: Record<SlotKey, number | null>, active: SlotKey[]): SlotKey | null => {
  for (const k of active) if (slots[k] === null) return k;
  return null;
};

export const isLineupComplete = (
  slots: Record<SlotKey, number | null>,
  mode: Mode,
): boolean => slotsForMode(mode).every((k) => slots[k] !== null);

function normalize(
  slots: Record<SlotKey, number | null>,
  arrival: Record<number, number>,
  nextSeq: number,
  settled: boolean,
  mode: Mode,
): Pick<MatchState, 'slots' | 'arrival' | 'nextSeq' | 'settled'> {
  if (Object.values(slots).every((v) => v === null)) {
    return { slots, arrival: {}, nextSeq: 0, settled: false };
  }
  if (!settled && isLineupComplete(slots, mode)) {
    const placed = slotsForMode(mode).map((k) => slots[k]!);
    for (let i = placed.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [placed[i], placed[j]] = [placed[j], placed[i]];
    }
    const shuffled: Record<number, number> = {};
    placed.forEach((uid, i) => {
      shuffled[uid] = i;
    });
    return { slots, arrival: shuffled, nextSeq: placed.length, settled: true };
  }
  return { slots, arrival, nextSeq, settled };
}

function makeMatchStore(scope: string) {
  const storageKey = `kicker:manual-score:${scope}`;
  function persist(draft?: PendingScore) {
    try {
      if (draft) sessionStorage.setItem(storageKey, JSON.stringify(draft));
      else sessionStorage.removeItem(storageKey);
    } catch { /* The tab store still tracks the submission. */ }
  }

  let save: SaveState = { kind: 'idle' };
  try {
    const saved = sessionStorage.getItem(storageKey);
    if (saved) {
      const draft: PendingScore = JSON.parse(saved);
      if (draft?.score?.request_id && Array.isArray(draft.score.players) && draft.names) {
        save = { kind: 'unconfirmed', draft };
      }
    }
  } catch { /* Start with an empty form when there is no readable draft. */ }

  return createStore<MatchState>((set, get) => ({
    save,
    beginSave: (draft) => {
      const current = get().save;
      if (current.kind === 'saving' ||
          (current.kind === 'unconfirmed' && current.draft.score.request_id !== draft.score.request_id)) return false;
      persist(draft);
      set({ save: { kind: 'saving', draft } });
      return true;
    },
    finishSave: (kind, error) => {
      const current = get().save;
      if (current.kind !== 'saving') return;
      const { draft } = current;
      if (kind === 'unconfirmed') {
        set({ save: { kind, draft, error } });
        return;
      }
      persist();
      get().setMode(draft.score.mode);
      get().setLineup(Object.fromEntries(draft.score.players.map(({ team, position, user_id }) =>
        [`team${team}.${position}`, user_id])));
      set({ save: { kind, draft, error, restoreScore: kind === 'rejected' } });
    },
    takeRejectedScore: () => {
      const current = get().save;
      if (current.kind === 'rejected') set({ save: { ...current, restoreScore: false } });
    },
    retainPlayers: (active) => {
      const current = get();
      const availableSlots = Object.entries(current.slots).filter(([, id]) => id !== null && active.has(id));
      const sidelined = current.sidelined.filter((id) => active.has(id));
      if (availableSlots.length !== Object.values(current.slots).filter((id) => id !== null).length) {
        current.setLineup(Object.fromEntries(availableSlots));
      }
      if (sidelined.length !== current.sidelined.length) set({ sidelined });
    },
    mode: 'doubles',
    slots: { ...emptySlots },
    arrival: {},
    nextSeq: 0,
    settled: false,
    sidelined: [],

    setMode: (mode) =>
      set((s) => {
        if (s.mode === mode) return {};

        const oldActive = slotsForMode(s.mode);
        const newActive = slotsForMode(mode);
        const slots = { ...emptySlots };

        // 1) Copy players whose slot key exists in both modes
        for (const k of newActive) {
          if (oldActive.includes(k)) slots[k] = s.slots[k];
        }

        // 2) Gather unplaced players per team
        const placed = new Set(
          newActive.map((k) => slots[k]).filter((v): v is number => v != null),
        );
        const team1Unplaced: number[] = [];
        const team2Unplaced: number[] = [];
        for (const k of oldActive) {
          const uid = s.slots[k];
          if (uid == null || placed.has(uid)) continue;
          if (k.startsWith('team1')) team1Unplaced.push(uid);
          else team2Unplaced.push(uid);
        }
        const shuffle = (arr: number[]) => {
          for (let i = arr.length - 1; i > 0; i--) {
            const j = Math.floor(Math.random() * (i + 1));
            [arr[i], arr[j]] = [arr[j], arr[i]];
          }
        };
        shuffle(team1Unplaced);
        shuffle(team2Unplaced);

        // 3) Fill empty new-mode slots from same-team unplaced players
        for (const k of newActive) {
          if (slots[k] != null) continue;
          const pool = k.startsWith('team1') ? team1Unplaced : team2Unplaced;
          const uid = pool.shift();
          if (uid != null) {
            slots[k] = uid;
            placed.add(uid);
          }
        }

        // 4) Excess unplaced → sidelined
        const newSidelined = [...team1Unplaced, ...team2Unplaced];

        // 5) Restore previously sidelined players into remaining empty slots
        const restorable = s.sidelined.filter((uid) => !placed.has(uid));
        for (const k of newActive) {
          if (slots[k] != null) continue;
          const uid = restorable.shift();
          if (uid == null) break;
          slots[k] = uid;
        }
        newSidelined.push(...restorable);

        // 6) Update arrival tracking
        const arrival = { ...s.arrival };
        let nextSeq = s.nextSeq;
        for (const uid of newSidelined) delete arrival[uid];
        for (const k of newActive) {
          const uid = slots[k];
          if (uid != null && !(uid in arrival)) arrival[uid] = nextSeq++;
        }

        return { mode, sidelined: newSidelined, ...normalize(slots, arrival, nextSeq, false, mode) };
      }),

    place: (slot, userId) =>
      set((s) => {
        const current = findSlotOfPlayer(s.slots, userId);
        const displaced = s.slots[slot];
        const slots = { ...s.slots };
        const arrival = { ...s.arrival };
        let nextSeq = s.nextSeq;

        if (current) slots[current] = null;
        slots[slot] = userId;

        if (displaced !== null && displaced !== userId) delete arrival[displaced];
        if (!(userId in arrival)) arrival[userId] = nextSeq++;

        return normalize(slots, arrival, nextSeq, s.settled, s.mode);
      }),

    unplace: (slot) =>
      set((s) => {
        const uid = s.slots[slot];
        const slots = { ...s.slots, [slot]: null };
        const arrival = { ...s.arrival };
        if (uid !== null) delete arrival[uid];
        return normalize(slots, arrival, s.nextSeq, s.settled, s.mode);
      }),

    togglePlayer: (userId) =>
      set((s) => {
        const current = findSlotOfPlayer(s.slots, userId);
        if (current) {
          const slots = { ...s.slots, [current]: null };
          const arrival = { ...s.arrival };
          delete arrival[userId];
          return normalize(slots, arrival, s.nextSeq, s.settled, s.mode);
        }
        const empty = firstEmpty(s.slots, slotsForMode(s.mode));
        if (empty) {
          const slots = { ...s.slots, [empty]: userId };
          const arrival = { ...s.arrival, [userId]: s.nextSeq };
          return normalize(slots, arrival, s.nextSeq + 1, s.settled, s.mode);
        }
        // Lineup full — evict the player with the oldest arrival.
        const placed = slotsForMode(s.mode).map((k) => s.slots[k]!);
        const victim = placed.reduce(
          (min, uid) => ((s.arrival[uid] ?? 0) < (s.arrival[min] ?? 0) ? uid : min),
          placed[0],
        );
        const victimSlot = findSlotOfPlayer(s.slots, victim)!;
        const slots = { ...s.slots, [victimSlot]: userId };
        const arrival = { ...s.arrival };
        delete arrival[victim];
        arrival[userId] = s.nextSeq;
        return normalize(slots, arrival, s.nextSeq + 1, s.settled, s.mode);
      }),

    swap: (a, b) =>
      set((s) => {
        const slots = { ...s.slots };
        [slots[a], slots[b]] = [slots[b], slots[a]];
        return { slots };
      }),

    reset: () =>
      set(() => ({
        slots: { ...emptySlots },
        arrival: {},
        nextSeq: 0,
        settled: false,
        sidelined: [],
      })),

    setLineup: (assignments) =>
      set((s) => {
        const slots = { ...emptySlots, ...assignments };
        const placedNow = new Set(
          Object.values(slots).filter((v): v is number => typeof v === 'number'),
        );
        const arrival: Record<number, number> = {};
        let nextSeq = s.nextSeq;
        for (const uid of placedNow) {
          arrival[uid] = uid in s.arrival ? s.arrival[uid] : nextSeq++;
        }
        return normalize(slots, arrival, nextSeq, s.settled, s.mode);
      }),
  }));
}

const matchStores = new Map<string, ReturnType<typeof makeMatchStore>>();

export function getMatchStore(scope: string) {
  let store = matchStores.get(scope);
  if (!store) {
    store = makeMatchStore(scope);
    matchStores.set(scope, store);
  }
  return store;
}
