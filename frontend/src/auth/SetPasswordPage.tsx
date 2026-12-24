import { FormEvent, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';

import { usePasswordTokenLookup, useSetPassword } from '../api/hooks';
import Avatar from '../match/Avatar';

export default function SetPasswordPage() {
  const [params] = useSearchParams();
  const token = params.get('token') ?? '';
  const lookup = usePasswordTokenLookup(token || null);
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const setPw = useSetPassword();

  function onSubmit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    if (password.length < 8) {
      setError('Password must be at least 8 characters long');
      return;
    }
    setPw.mutate(
      { token, new_password: password },
      { onError: (err) => setError(err.message) },
    );
  }

  if (!token) {
    return <div className="p-6 text-center text-ink2">The setup link is missing its token.</div>;
  }

  if (setPw.isSuccess) {
    return (
      <div className="flex h-full flex-col items-center justify-center gap-4 px-4 text-center">
        <p className="text-lg">Password saved.</p>
        <Link to="/login" className="rounded-lg bg-pitch px-4 py-2 font-semibold text-white">
          Back to sign-in
        </Link>
      </div>
    );
  }

  return (
    <div className="flex h-full items-center justify-center px-4">
      <form
        onSubmit={onSubmit}
        className="w-full max-w-xs space-y-4 rounded-2xl bg-surface p-6 shadow-lg ring-1 ring-line"
      >
        <h1 className="text-center text-xl font-bold text-pitch">Set your password</h1>

        {lookup.isLoading && (
          <p className="text-center text-sm text-ink2">Loading …</p>
        )}
        {lookup.isError && (
          <p className="text-center text-sm text-red-600">
            This link is invalid or has expired.
          </p>
        )}
        {lookup.data && (
          <div className="flex items-center gap-3 rounded-xl bg-paper p-3 ring-1 ring-line">
            <Avatar user={lookup.data} size="md" />
            <div className="min-w-0 flex-1">
              <div className="truncate text-sm font-semibold">{lookup.data.name}</div>
            </div>
          </div>
        )}

        <input
          type="password"
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          placeholder="New password"
          className="w-full rounded-lg bg-paper px-3 py-2 text-ink outline-none ring-1 ring-line focus:ring-pitch"
          autoFocus
          autoComplete="new-password"
          disabled={!lookup.data}
        />
        {error && <p className="text-sm text-red-600">{error}</p>}
        <button
          type="submit"
          disabled={setPw.isPending || !lookup.data}
          className="w-full rounded-lg bg-pitch py-2 font-semibold text-white disabled:opacity-50"
        >
          {setPw.isPending ? 'Saving …' : 'Save password'}
        </button>
      </form>
    </div>
  );
}
