<!--
SPDX-FileCopyrightText: 2026 tbazina
SPDX-License-Identifier: MIT
-->

# Running Kicker

## Development

For exact install and startup commands on Debian 12, including restored snapshots, see [Run Kicker on Debian 12](run-on-debian.md).

Use Python 3.12, uv, and Node.js 24. From `backend`, run `uv sync --locked` and create the writable `storage` directory. Run `uv run --locked python -m kicker.bootstrap Admin` once for a fresh database. Start the API with `uv run --locked uvicorn kicker.main:app --reload --reload-dir src`. In another terminal, run `npm ci` and `npm run dev` from `frontend`. Open the URL printed by Vite and stop each terminal with **Ctrl+C**.

The backend reads `backend/.env` when launched from `backend`. See [the environment example](../backend/.env.example) for local values. Sign-in is required by default. The optional public demo mode allows anonymous score entry and reads. Leave it disabled for an office or tournament installation. The optional `./run` helper uses Firejail and expects Node.js 24 inside its sandbox.

## Browser tests

Install the locked dependencies first. Run `npx playwright install chromium` from `frontend`, then `npm run test:e2e`. On Linux CI, `npx playwright install --with-deps chromium` also installs the browser's system libraries. The suite builds the frontend on port 4173 and boots a disposable backend on port 8000. Stop local services on those ports before running it.

## Fresh deployment

Build the frontend with `npm ci` and `npm run build`. Serve its build output with SPA fallback and proxy `/api` to the backend on the same origin. On a single application host, create writable storage for the SQLite file and avatars. Set `KICKER_DATABASE_URL` to the SQLite URL for that installation and set `KICKER_STORAGE_DIR`. Configure a unique `KICKER_SECRET_KEY` and set `KICKER_PUBLIC_BASE_URL` to the deployment origin. For HTTPS, set `KICKER_COOKIE_SECURE=true`. Set `KICKER_CORS_ORIGINS` to a JSON list of the allowed frontend origins. Keep service credentials and the environment file outside served directories.

With that environment loaded, run `uv sync --locked --no-dev` and `uv run --locked --no-dev python -m kicker.migrate`. Bootstrap the admin once, then start Uvicorn. The service and migration command use the same environment. Keep the environment file and storage outside build output. Take a consistent SQLite backup using SQLite's backup API or `.backup`, and back up the avatar directory separately. Use the results transfer feature for moving scores between installations.

The manual GitHub Actions deployment uses the production environment. Provide `DEPLOY_HOST`, `DEPLOY_SSH_KEY`, and `DEPLOY_KNOWN_HOSTS` as secrets. Set the optional environment variables `DEPLOY_USER`, `DEPLOY_ROOT`, and `DEPLOY_SERVICE` in GitHub Actions. The default destination is `deploy-kicker` at `/srv/kicker` with service `kicker`. Provision the service, environment, and writable storage before deploying. The workflow ships the scoped license notices alongside the build and restarts the single backend service.

## Live tournament play

See the [play guide](play-guide.md) for running the office queue, setting up tournaments, scoring, draw recovery, and reading standings.

## Upgrading an existing tournament database

1. Stop play and keep the current build, service configuration, a consistent SQLite backup, and the matching avatar files. The [Debian guide](run-on-debian.md#back-up-the-database-on-another-pc-and-copy-it-here) shows how to create and check a SQLite snapshot.
2. Stage the new build with a copy of the database and a separate storage directory. For databases with a supported Alembic revision, run `uv run --locked python -m kicker.migrate` or start the backend to apply migrations. Sign in with an existing admin account. Verify the scores, ratings, standings, and any active assignments before upgrading the live installation.
3. If startup requests a fresh database, keep the old backup and start with separate empty storage. Bootstrap an admin in that new database. If the source installation can export compatible results, use results transfer to bring those scores across.
4. To roll back, first stop writes and back up the upgraded database, including any later scores. Restore the matching pre-upgrade build, environment, and data together.

Tournament databases keep the settings for their published games. An organiser can select a new draw mode for future assignments.

## Results transfer

History and Performance use the same table picker. Capitalisation differences in saved table names are included under the same table.

From the results page, an organiser can export JSON or choose a JSON file for an import preview. Export uses all current results in the organisation. An organisation with zero exportable results shows **No results to export**. Check the names and game count, then confirm. The destination organisation must have no recorded results, active assignments, or open tournament. Version 2 files identify people by source-scoped player keys, then match their names to the destination roster using SQLite name rules. For example, ASCII case differences match, and Šime and šime remain separate. New names become passwordless roster entries. A retry of the same committed file returns the original receipt. Export writes version 3 when Fair DYP or archived event metadata is needed and version 2 otherwise.

The version 2 file has a top-level `version` and a `matches` array. Put matches in their original order when timestamps tie. Every match has `mode`, `goals_to_win`, `team1_score`, `team2_score`, a timezone-qualified `created_at`, and `players`. A player entry contains a stable `player_key` unique within the export, `name`, `team` (1 or 2), and `position` (`singles`, `attacker`, or `defender`). A `singles` game has one player per team. A `doubles` game has an attacker and defender per team. Optional `table_name`, `event_name`, and `event_key` identify the setting. Use the same event key and name for games in the same doubles tournament. Use the same player key for each appearance of a player in the export. Version 1 name-only files are accepted when names identify players unambiguously. Score imports rebuild Elo using the destination formula. Do not put accounts, passwords, tokens, or avatar files in a results bundle.

Version 3 adds an `events` object keyed by the match `event_key`. Each entry records `ranking_rule`, `archived`, and `attendance_field` as a list of player keys and names. That field preserves the reference group used to calculate Fair DYP points, including starters with zero results. An export of a running event uses the attendance field at export time. Imports reopen the scores as finished tournament history. Use the full SQLite backup to restore a live event and its assignments.
