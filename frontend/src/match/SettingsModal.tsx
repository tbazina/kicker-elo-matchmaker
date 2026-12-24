
import { useUpdateSettings } from '../api/hooks';
import type { Mode } from '../api/types';
import Modal from '../components/Modal';
import { useTheme } from '../theme';

function NumberStepper({
  value,
  onChange,
  min,
  max,
  step = 1,
}: {
  value: number | null;
  onChange: (n: number) => void;
  min: number;
  max: number;
  step?: number;
}) {
  const clamp = (n: number) => Math.max(min, Math.min(max, n));
  return (
    <div className="flex items-center justify-center gap-3">
      <button
        type="button"
        disabled={value === null || value <= min}
        onClick={() => { if (value !== null) onChange(clamp(value - step)); }}
        className="h-10 w-10 rounded-lg bg-paper text-2xl ring-1 ring-line disabled:opacity-50"
        aria-label="Decrease"
      >
        −
      </button>
      <input
        type="number"
        inputMode="numeric"
        min={min}
        max={max}
        aria-label="Goals to win"
        value={value ?? ''}
        onChange={(event) => {
          const n = event.target.valueAsNumber;
          if (Number.isInteger(n)) onChange(clamp(n));
        }}
        className="h-10 w-20 rounded-lg bg-paper text-center text-xl outline-none ring-1 ring-line focus:ring-rail"
      />
      <button
        type="button"
        disabled={value === null || value >= max}
        onClick={() => { if (value !== null) onChange(clamp(value + step)); }}
        className="h-10 w-10 rounded-lg bg-paper text-2xl ring-1 ring-line disabled:opacity-50"
        aria-label="Increase"
      >
        +
      </button>
    </div>
  );
}

export default function SettingsModal({
  open,
  onClose,
  canSaveDefault,
  goalsToWin,
  defaultTarget,
  hasGoalOverride,
  setGoalsToWin,
  mode,
  setMode,
}: {
  open: boolean;
  onClose: () => void;
  canSaveDefault: boolean;
  goalsToWin: number | null;
  defaultTarget: number | null;
  hasGoalOverride: boolean;
  setGoalsToWin: (n: number | null) => void;
  mode: Mode;
  setMode: (m: Mode) => void;
}) {
  const [theme, setTheme] = useTheme();

  return (
    <Modal open={open} onClose={onClose} title="Game settings">
      <div className="mb-4">
        <span className="mb-1 block text-sm text-ink2">Mode</span>
        <div className="flex rounded-lg bg-paper p-0.5 ring-1 ring-line">
          <button
            type="button"
            onClick={() => setMode('doubles')}
            className={`flex-1 rounded-md py-2 text-sm ${
              mode === 'doubles' ? 'bg-pitch text-white font-semibold' : 'text-ink2'
            }`}
          >
            2v2
          </button>
          <button
            type="button"
            onClick={() => setMode('singles')}
            className={`flex-1 rounded-md py-2 text-sm ${
              mode === 'singles' ? 'bg-pitch text-white font-semibold' : 'text-ink2'
            }`}
          >
            1v1
          </button>
        </div>
      </div>

      <div className="mb-4">
        <span className="mb-1 block text-sm text-ink2">Goals to win</span>
        <NumberStepper value={goalsToWin} onChange={setGoalsToWin} min={1} max={99} />
        {hasGoalOverride && <button type="button" className="mt-2 text-sm underline"
          onClick={() => setGoalsToWin(null)}>Use organisation default</button>}
      </div>

      <div className="mb-4">
        <span className="mb-1 block text-sm text-ink2">Appearance</span>
        <div className="flex rounded-lg bg-paper p-0.5 ring-1 ring-line">
          <button
            type="button"
            onClick={() => setTheme('light')}
            className={`flex-1 rounded-md py-2 text-sm ${
              theme === 'light' ? 'bg-pitch text-white font-semibold' : 'text-ink2'
            }`}
          >
            Light
          </button>
          <button
            type="button"
            onClick={() => setTheme('dark')}
            className={`flex-1 rounded-md py-2 text-sm ${
              theme === 'dark' ? 'bg-pitch text-white font-semibold' : 'text-ink2'
            }`}
          >
            Dark
          </button>
        </div>
      </div>

      {canSaveDefault && (
        <AdminSettings
          goalsToWin={goalsToWin}
          savedGoalsToWin={defaultTarget}
        />
      )}
    </Modal>
  );
}

function AdminSettings({
  goalsToWin,
  savedGoalsToWin,
}: {
  goalsToWin: number | null;
  savedGoalsToWin: number | null;
}) {
  const update = useUpdateSettings();

  const goalsChanged = savedGoalsToWin !== goalsToWin;

  function save() {
    if (goalsToWin === null) return;
    update.mutate({
      default_goals_to_win: goalsToWin,
    });
  }

  return (
    <div className="-mx-5 -mb-[calc(env(safe-area-inset-bottom)+1.25rem)] mt-4 rounded-b-2xl bg-accent/10 px-5 pb-[calc(env(safe-area-inset-bottom)+1.25rem)] pt-4 ring-1 ring-inset ring-accent/20 sm:rounded-b-2xl">
      <div className="mb-3 text-[10px] font-bold uppercase tracking-wider text-accent">
        Admin
      </div>
      <button
        onClick={save}
        disabled={update.isPending || goalsToWin === null || !goalsChanged}
        className="w-full rounded-lg bg-accent py-2 text-sm font-medium text-white disabled:opacity-50"
      >
        {update.isPending ? 'Saving…' : 'Save settings'}
      </button>
    </div>
  );
}
