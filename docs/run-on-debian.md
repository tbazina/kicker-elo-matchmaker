<!--
SPDX-FileCopyrightText: 2026 tbazina
SPDX-License-Identifier: MIT
-->

# Run Kicker on Debian 12

These commands are for a Debian 12 (Bookworm), x86-64 workstation with a restored checkout or a local copy of the repository. The development setup was verified with Python 3.12.15, uv 0.14.0, and Node.js 24.24.0.

If you restored a snapshot, use the restored repository directory. It can contain local changes and new files that are absent from a fresh clone. The commands below assume `~/git/kicker-elo-matchmaker`. Substitute your actual path in both terminals if needed.

## 1. Install the tools

Install the basic packages if they are missing. Debian’s Node.js and npm can bootstrap the separate Node.js 24 installation.

```bash
sudo apt update
sudo apt install -y ca-certificates curl git nodejs npm
```

Install uv and Node.js 24 for your user account. If an install already reports the required version, reuse it.

```bash
curl -LsSf https://astral.sh/uv/0.14.0/install.sh | sh
npm install --prefix "$HOME/.local/kicker-node" node@24.24.0

export PATH="$HOME/.local/kicker-node/node_modules/.bin:$HOME/.local/bin:$PATH"

uv python install 3.12.15
uv --version
node --version
npm --version
```

Check that `node --version` reports `v24.x` before installing the frontend dependencies. The regular setup below does not require Firejail. The optional `./run` helper does.

See the [uv installation guide](https://docs.astral.sh/uv/getting-started/installation/) and [Python installation guide](https://docs.astral.sh/uv/guides/install-python/).

## 2. Prepare and start the backend

In terminal 1:

```bash
export PATH="$HOME/.local/bin:$PATH"
cd "$HOME/git/kicker-elo-matchmaker/backend"

mkdir -p storage
uv sync --locked --python 3.12.15
```

For optional local configuration, copy `.env.example` to `.env` in `backend` and adjust it before starting. The defaults also work for local development.

**If you’re starting with an empty database**, create the first admin once. Enter a password of at least 12 characters when prompted.

```bash
uv run --locked python -m kicker.bootstrap Admin
```

**If you restored an existing Kicker database**, keep the matching avatar files and `backend/.env` if present. Make a consistent SQLite backup before starting the backend, since startup applies migrations. Test the restored database in separate storage before switching the running installation. Skip bootstrap and sign in with the existing admin credentials.

- The default database is `backend/storage/kicker.db` and the default avatar directory is `backend/storage/avatars/`.
- If the restored configuration points elsewhere, verify that `KICKER_DATABASE_URL` and `KICKER_STORAGE_DIR` refer to the restored paths on this machine.
- If startup reports that it needs a fresh database, keep the old database and use separate fresh storage. See [operations and results transfer](operations.md) for moving history between installations.

Start the backend and leave the terminal running.

```bash
uv run --locked uvicorn kicker.main:app \
  --host 127.0.0.1 --port 8000 --reload --reload-dir src
```

## 3. Start the frontend

In terminal 2:

```bash
export PATH="$HOME/.local/kicker-node/node_modules/.bin:$PATH"
cd "$HOME/git/kicker-elo-matchmaker/frontend"

npm ci
npm run dev -- --host 127.0.0.1 --port 5173 --strictPort
```

Open [http://localhost:5173](http://localhost:5173). Sign in as `Admin` if you created a fresh database. Use the existing account if you restored a database. Stop the servers with **Ctrl+C** in each terminal.

To check that the frontend can reach the backend through its proxy, run this while both servers are running.

```bash
curl --fail --silent --show-error http://localhost:5173/api/config
```

## Access from another device on the LAN

Keep the backend listening on `127.0.0.1:8000`. In terminal 2, replace the frontend start command with:

```bash
npm run dev -- --host 0.0.0.0 --port 5173 --strictPort
```

Open `http://<server-LAN-IP>:5173` on the other device. If you send password setup links, set `KICKER_PUBLIC_BASE_URL` to that same LAN URL in the backend environment before starting the backend. Replace the example address with the actual address.

```bash
export KICKER_PUBLIC_BASE_URL=http://192.168.1.50:5173
```

For plain HTTP on the LAN, set `KICKER_COOKIE_SECURE=false` in the local backend environment. Keep `KICKER_PUBLIC_MODE=false` to require sign-in. Use this setup on a trusted local network. For a permanent HTTPS service, see [fresh deployment](operations.md#fresh-deployment).

## Back up the database on another PC and copy it here

On the PC running Kicker, install the SQLite command-line tool if needed.

```bash
sudo apt install -y sqlite3
```

In a terminal on that PC, create a timestamped backup and check it. If the backend sets a custom `KICKER_DATABASE_URL`, use the SQLite file it points to in place of `storage/kicker.db`.

```bash
cd "$HOME/git/kicker-elo-matchmaker/backend"

snapshot="$HOME/kicker-analysis-$(date +%Y%m%d-%H%M%S).db"
sqlite3 -readonly storage/kicker.db ".backup '$snapshot'"
sqlite3 -readonly "$snapshot" 'PRAGMA quick_check;'
printf '%s\n' "$snapshot"
```

The check should print `ok`. SQLite creates a consistent backup even while Kicker is running. Transfer the resulting snapshot file. For a full restore, also copy the avatar directory and retain the settings needed to locate the restored storage. Keep the snapshot and any credentials outside Git.

On the PC where you want to analyse the backup, create the destination directory.

```bash
mkdir -p "$HOME/git/kicker-elo-matchmaker/logs/analysis"
```

If that PC accepts SSH connections, run this from the same terminal where you created the backup. Replace `USER` and `DESTINATION_IP` with the destination login name and LAN address.

```bash
scp "$snapshot" "USER@DESTINATION_IP:git/kicker-elo-matchmaker/logs/analysis/"
```

You can also use a USB drive or file manager to copy the snapshot into `~/git/kicker-elo-matchmaker/logs/analysis/`. Git ignores this directory, and the copy stays separate from the database used to run Kicker.
