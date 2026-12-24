# Running Kicker

## Development

For exact install and startup commands on Debian 12, including restored snapshots, see [Run Kicker on Debian 12](run-on-debian.md).

Use Python 3.12, uv, and Node 24. Run these in separate terminals.

```sh
cd backend
mkdir -p storage
uv sync --locked
uv run --locked python -m kicker.bootstrap Admin
uv run --locked uvicorn kicker.main:app --reload
```

```sh
cd frontend
npm ci
npm run dev
```

Open the URL Vite prints. The bootstrap command prompts for the initial password. Add player accounts or passwordless roster entries from the admin screen. The dev helper `./run` is optional and uses Firejail.

## Browser tests

With the Python and frontend lockfiles installed, run `npx playwright install chromium` and `npm run test:e2e` from `frontend`. The tests start a production frontend build on port 4173 and a fresh backend on port 8000, so stop any development server on those ports first. They exercise manual scoring through a local HTTP hostname, queued play, organiser scoring, and import.

## Fresh deployment

Build the frontend with `npm ci` and `npm run build`. Serve its build output with SPA fallback and proxy `/api` to the backend on the same origin. On a single application host, create writable storage for the SQLite file and avatars. Set `KICKER_DATABASE_URL` to the SQLite URL for a fresh database, set `KICKER_STORAGE_DIR`, set a unique `KICKER_SECRET_KEY`, set `KICKER_PUBLIC_BASE_URL` to the deployment origin, and enable `KICKER_COOKIE_SECURE` for HTTPS. If the frontend uses a separate origin, configure `KICKER_CORS_ORIGINS` to match it.

With that environment loaded, run `uv sync --locked --no-dev` and `uv run --locked --no-dev python -m kicker.migrate`. Bootstrap the admin once, then start Uvicorn. The service and migration command use the same environment. Keep the environment file and storage outside build output. Take a consistent SQLite backup using SQLite's backup API or `.backup`, and back up the avatar directory separately. Use the results transfer feature for moving scores between installations.

The manual GitHub Actions deployment uses the production environment. Provide `DEPLOY_HOST`, `DEPLOY_SSH_KEY`, and `DEPLOY_KNOWN_HOSTS` as secrets. Set the optional environment variables `DEPLOY_USER`, `DEPLOY_ROOT`, and `DEPLOY_SERVICE` in GitHub Actions. The default destination is `deploy-kicker` at `/srv/kicker` with service `kicker`. Provision the service, environment, and writable storage before deploying. Expose one service instance.

## Switching an existing installation to the English release

Stop scoring before taking a consistent SQLite backup and a copy of the avatar directory. Store both outside the served application paths. Prepare the English build with a separate, empty database and storage directory. Apply the migrations, bootstrap a new administrator, and recreate the required accounts and roster labels. Check that the match count is zero before accepting the first score. Update the service to use the new storage once the staging checks pass.

Keep the previous build and backup together. If a rollback is needed after scoring starts, stop writes and back up the new database separately before restoring the previous service configuration.

## Shared tables

The office queue uses `Table 1`. Include that exact table name in a tournament if it shares the physical office table. The app reserves that table for one game at a time. Tournament draws prefer tables players have used less when several are free. The next game can reuse the same table when it is the only one available.

## Live scoring and regrouping

Unfinished assigned scores and position changes are stored in the scoring tab. After a connection failure, check the board status, retry the connection, and save the score when ready. Cancelling an assignment saves no result and can immediately start the next draw. Pause drawing first if you need to keep a table free.

Tournament draws start immediately by default. Organizers can enable regrouping at setup. If only a table’s previous four players are ready and another occupied table can supply eligible players, the app holds the free table for the next release. Use **Draw now** to bypass one hold. When a shared office table is held, office play cannot take it.

## Results transfer

From the results page, an organiser can export JSON or choose a JSON file for an import preview. Check the names and game count, then confirm. The destination must have no results or active assignments. Version 2 files identify people by source-scoped player keys, then match their names to the destination roster using SQLite name rules. For example, ASCII case differences match, and Šime and šime remain separate. New names become passwordless roster entries. A retry of the same committed file returns the original receipt.

The version 2 file has a top-level `version` and a `matches` array. Put matches in their original order when timestamps tie. Every match has `mode`, `goals_to_win`, `team1_score`, `team2_score`, a timezone-qualified `created_at`, and `players`. A player entry contains a stable `player_key` unique within the export, `name`, `team` (1 or 2), and `position` (`singles`, `attacker`, or `defender`). A `singles` game has one player per team. A `doubles` game has an attacker and defender per team. Optional `table_name`, `event_name`, and `event_key` identify the setting. Use the same event key and name for games in the same doubles tournament. Use the same player key for each appearance of a player in the export. Version 1 name-only files are accepted when names identify players unambiguously. Score imports rebuild Elo using the destination formula. Do not put accounts, passwords, tokens, or avatar files in a results bundle.
