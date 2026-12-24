import { FormEvent, useRef, useState } from 'react';

import {
  useChangePassword,
  useDeleteAvatar,
  useMe,
  useUpdateUser,
  useUploadAvatar,
} from '../api/hooks';
import type { Role, User } from '../api/types';
import Avatar from '../match/Avatar';
import Modal from '../components/Modal';

export default function EditUserDialog({
  open,
  onClose,
  user,
  canManage,
  actorRole,
}: {
  open: boolean;
  onClose: () => void;
  user: User;
  canManage: boolean;
  actorRole: Role;
}) {
  return (
    <Modal open={open} onClose={onClose} title="Edit profile">
      <div className="space-y-5">
        <AvatarSection user={user} />
        <NameSection user={user} canEdit={canManage} />
        {canManage && <RoleSection user={user} actorRole={actorRole} />}
        <PasswordSection user={user} requireCurrent={!canManage} />
      </div>
    </Modal>
  );
}

const ROLE_LABEL: Record<string, string> = {
  user: 'Users',
  moderator: 'Moderator',
  admin: 'Admin',
};

function RoleSection({ user, actorRole }: { user: User; actorRole: string }) {
  const me = useMe();
  const update = useUpdateUser();
  const isSelf = me.data?.id === user.id;
  const roles = actorRole === 'admin'
    ? (['user', 'moderator', 'admin'] as const)
    : (['user', 'moderator'] as const);

  function setRole(next: string) {
    if (next === user.role) return;
    if (isSelf && user.role === 'admin' && next !== 'admin') {
      if (!confirm('Remove your own administrator permissions?')) return;
    }
    update.mutate({ id: user.id, role: next as 'admin' | 'moderator' | 'user' });
  }

  return (
    <div>
      <div className="mb-1 text-xs text-ink2">Role</div>
      <div className="flex rounded-lg bg-paper p-0.5 ring-1 ring-line">
        {roles.map((r) => (
          <button
            key={r}
            type="button"
            onClick={() => setRole(r)}
            disabled={update.isPending}
            className={`flex-1 rounded-md py-1.5 text-sm ${
              user.role === r ? 'bg-pitch text-white font-semibold' : 'text-ink2'
            }`}
          >
            {ROLE_LABEL[r]}
          </button>
        ))}
      </div>
    </div>
  );
}

function AvatarSection({ user }: { user: User }) {
  const upload = useUploadAvatar();
  const remove = useDeleteAvatar();
  const inputRef = useRef<HTMLInputElement>(null);
  const [error, setError] = useState<string | null>(null);

  function onPick(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    setError(null);
    upload.mutate(
      { id: user.id, file },
      { onError: (err) => setError(err.message) },
    );
    e.target.value = '';
  }

  function onRemove() {
    setError(null);
    remove.mutate(user.id, { onError: (err) => setError(err.message) });
  }

  return (
    <div>
      <div className="mb-1 text-xs text-ink2">Profile picture</div>
      <div className="flex items-center gap-3">
        <Avatar user={user} size="lg" />
        <div className="flex flex-col gap-2">
          <button
            type="button"
            onClick={() => inputRef.current?.click()}
            disabled={upload.isPending}
            className="rounded-lg bg-pitch px-3 py-1.5 text-sm font-semibold text-white disabled:opacity-50"
          >
            {upload.isPending ? '…' : 'Upload'}
          </button>
          {user.avatar_url && (
            <button
              type="button"
              onClick={onRemove}
              disabled={remove.isPending}
              className="rounded-lg bg-surface px-3 py-1.5 text-sm text-ink2 ring-1 ring-line disabled:opacity-50"
            >
              Remove
            </button>
          )}
        </div>
        <input
          ref={inputRef}
          type="file"
          accept="image/png,image/jpeg,image/webp"
          className="hidden"
          onChange={onPick}
        />
      </div>
      {error && <p className="mt-1 text-xs text-red-600">{error}</p>}
    </div>
  );
}

function NameSection({ user, canEdit }: { user: User; canEdit: boolean }) {
  const [name, setName] = useState(user.name);
  const [error, setError] = useState<string | null>(null);
  const update = useUpdateUser();

  function onSave() {
    if (!canEdit || name.trim() === user.name) return;
    setError(null);
    update.mutate(
      { id: user.id, name: name.trim() },
      { onError: (err) => setError(err.message) },
    );
  }

  return (
    <div>
      <div className="mb-1 text-xs text-ink2">Name</div>
      <div className="flex gap-2">
        <input
          value={name}
          onChange={(e) => setName(e.target.value)}
          disabled={!canEdit}
          className="flex-1 rounded-lg bg-paper px-3 py-2 text-ink outline-none ring-1 ring-line focus:ring-pitch disabled:cursor-not-allowed disabled:bg-surface disabled:text-ink2"
        />
        {canEdit && (
          <button
            type="button"
            onClick={onSave}
            disabled={update.isPending || name.trim() === user.name || !name.trim()}
            className="rounded-lg bg-pitch px-3 text-sm font-semibold text-white disabled:opacity-50"
          >
            {update.isPending ? '…' : 'Save'}
          </button>
        )}
      </div>
      {error && <p className="mt-1 text-xs text-red-600">{error}</p>}
    </div>
  );
}

function PasswordSection({
  user,
  requireCurrent,
}: {
  user: User;
  requireCurrent: boolean;
}) {
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [ok, setOk] = useState(false);
  const change = useChangePassword();

  function onSubmit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setOk(false);
    if (next.length < 8) {
      setError('Password must be at least 8 characters long');
      return;
    }
    change.mutate(
      {
        id: user.id,
        current_password: requireCurrent ? current : undefined,
        new_password: next,
      },
      {
        onSuccess: () => {
          setCurrent('');
          setNext('');
          setOk(true);
        },
        onError: (err) => setError(err.message),
      },
    );
  }

  return (
    <form onSubmit={onSubmit} className="space-y-2">
      <div className="text-xs text-ink2">Change password</div>
      {requireCurrent && (
        <input
          type="password"
          value={current}
          onChange={(e) => setCurrent(e.target.value)}
          placeholder="Current password"
          autoComplete="current-password"
          className="w-full rounded-lg bg-paper px-3 py-2 text-ink outline-none ring-1 ring-line focus:ring-pitch"
        />
      )}
      <input
        type="password"
        value={next}
        onChange={(e) => setNext(e.target.value)}
        placeholder="New password"
        autoComplete="new-password"
        className="w-full rounded-lg bg-paper px-3 py-2 text-ink outline-none ring-1 ring-line focus:ring-pitch"
      />
      {error && <p className="text-xs text-red-600">{error}</p>}
      {ok && <p className="text-xs text-pitch">Password saved.</p>}
      <button
        type="submit"
        disabled={change.isPending || !next}
        className="w-full rounded-lg bg-pitch py-2 text-sm font-semibold text-white disabled:opacity-50"
      >
        {change.isPending ? '…' : 'Change password'}
      </button>
    </form>
  );
}
