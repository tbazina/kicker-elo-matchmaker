// SPDX-FileCopyrightText: 2026 tbazina
// SPDX-License-Identifier: MIT

import { useRef, useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';

import { api, ApiError } from '../api/client';
import type { Match } from '../api/types';
import Modal from '../components/Modal';

type ImportPreview = { count: number; players: { name: string; user_id: number | null }[] };
type Transfer = { type: 'export' } | { type: 'import'; content: unknown };

const button = 'rounded-lg border border-line bg-surface px-3 py-2 text-sm disabled:opacity-50';

export default function ResultTools({ correction, close }: { correction?: Match; close: () => void }) {
  const client = useQueryClient();
  const selection = useRef(0);
  const [preview, setPreview] = useState<{ name: string; content: unknown; report: ImportPreview }>();
  const [error, setError] = useState('');
  const [receipt, setReceipt] = useState('');
  const sayError = (reason: unknown) => setError(reason instanceof ApiError ? reason.message : 'Could not read the results file. Choose a valid JSON file and try again.');
  const refresh = () => Promise.all(['matches', 'users', 'leaderboard', 'user-stats', 'global-stats', 'play', 'performance', 'performance-options'].map((key) =>
    client.invalidateQueries({ queryKey: [key] })));
  const save = useMutation({
    mutationFn: (body: unknown) => api.post(`/api/matches/${correction?.id}/corrections`, body),
    onSuccess: async () => { await refresh(); close(); },
    onError: sayError,
  });
  const transfer = useMutation({
    mutationFn: async (operation: Transfer) => {
      if (operation.type === 'import') {
        const result = await api.post<{ count: number; receipt: string }>(
          '/api/results/import', operation.content,
        );
        setReceipt(`${result.count} ${result.count === 1 ? 'game' : 'games'} imported.`);
        await refresh();
      } else {
        const data = await api.get('/api/results/export');
        const url = URL.createObjectURL(new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' }));
        const a = document.createElement('a');
        a.href = url;
        a.download = 'kicker-results.json';
        a.click();
        setTimeout(() => URL.revokeObjectURL(url), 1000);
      }
    },
    onError: sayError,
  });
  return <Modal open onClose={close} title={correction ? 'Correct result' : 'Transfer results'}>
    {correction ? <form className="space-y-3" onSubmit={(e) => {
      e.preventDefault();
      setError('');
      const data = new FormData(e.currentTarget);
      const voidResult = data.get('void') === 'on';
      save.mutate({ version: correction.version, reason: data.get('reason'), void: voidResult,
        team1_score: Number(data.get('score1')), team2_score: Number(data.get('score2')) });
    }}>
      <div className="grid grid-cols-2 gap-2">
        <label>Team 1 goals <input className={`${button} w-full`} name="score1" type="number" min={0} max={correction.goals_to_win}
          defaultValue={correction.team1_score} required /></label>
        <label>Team 2 goals <input className={`${button} w-full`} name="score2" type="number" min={0} max={correction.goals_to_win}
          defaultValue={correction.team2_score} required /></label>
      </div>
      <label className="block">Reason <textarea className={`${button} w-full`} name="reason" required maxLength={500} /></label>
      <label className="block text-sm"><input type="checkbox" name="void" /> Void result</label>
      <button className={button} disabled={save.isPending}>Save</button>
    </form> : <div className="space-y-3">
      <button className={button} onClick={() => { setError(''); transfer.mutate({ type: 'export' }); }} disabled={transfer.isPending}>Export JSON</button>
      <label className="block">Results file <input type="file" accept=".json,application/json" className="sr-only peer"
        disabled={transfer.isPending}
        onChange={async (e) => {
          const selected = e.target.files?.[0];
          const current = ++selection.current;
          setPreview(undefined); setError(''); setReceipt('');
          if (!selected) return;
          try {
            const content: unknown = JSON.parse(await selected.text());
            if (current !== selection.current) return;
            const report = await api.post<ImportPreview>('/api/results/import/preview', content);
            if (current === selection.current) setPreview({ name: selected.name, content, report });
          } catch (reason) {
            if (current === selection.current) sayError(reason);
          }
        }} /><span className="ml-2 cursor-pointer rounded border border-line px-2 py-1 peer-focus-visible:ring">Choose file</span></label>
      {preview && <div>
        <p>{preview.name} · {preview.report.count} {preview.report.count === 1 ? 'game' : 'games'}</p>
        <ul className="max-h-40 overflow-auto text-sm">{preview.report.players.map((p) =>
          <li key={p.name}>{p.name} · {p.user_id === null ? 'New' : 'Existing'}</li>)}</ul>
        <button className={button} disabled={transfer.isPending || !!receipt}
          onClick={() => { setError(''); transfer.mutate({ type: 'import', content: preview.content }); }}>Import</button>
      </div>}
      {receipt && <p role="status">{receipt}</p>}
    </div>}
    {error && <p role="alert" className="mt-2 text-red-600">{error}</p>}
  </Modal>;
}
