<!--
SPDX-FileCopyrightText: 2026 tbazina
SPDX-License-Identifier: MIT
-->

# Working on Kicker

Kicker is a FastAPI and React app with SQLite storage. The backend owns assignments, scoring, Elo, permissions, and history. The frontend submits actions and displays server state.

- Use the [application rules](docs/implementation-plan.md) for expected behaviour, the [play guide](docs/play-guide.md) for UI flows, and [operations](docs/operations.md) for startup, deployment, and results transfer. Update the relevant guide when behaviour or setup changes. Keep user-facing copy in English.
- Use Python 3.12 and Node.js 24 with the checked-in lockfiles. From `backend`, run `uv sync --locked`, `uv run --locked ruff check .`, and `uv run --locked pytest`.
- From `frontend`, run `npm ci`, `npm run typecheck`, and `npm run build`. Install Chromium with `npx playwright install chromium` and run `npm run test:e2e` with ports 4173 and 8000 free. That command builds the frontend and starts a disposable backend.
- Acquire the SQLite write lock before reading state used to publish assignments, post results, or replay ratings. Keep assignments and retries auditable, and record the actor and reason for scored-result revisions. Test races with independent sessions on file-backed SQLite.
- Use disposable storage for bootstrap, seeding, and transfer checks. Test upgrades on a copy of the database and preserve existing results and assignments. Keep snapshots in the ignored `logs/analysis/` directory, separate from runtime storage.
- Check [License scope](LICENSE-SCOPE.md) before adding notices. Keep credentials, live data, and generated verification output outside the tracked files.
