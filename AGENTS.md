# Working on Kicker

Kicker is a FastAPI and React app for 1v1 and 2v2 table football. The backend owns scoring, draws, Elo, permissions, and history. The frontend submits actions and displays server state.

- Start with [the implementation plan](docs/implementation-plan.md) for product decisions and [operations](docs/operations.md) for running, deployment, and results transfer.
- Work from the checked-in Python and npm lockfiles. Use Python 3.12 and Node 24.
- From `backend`, run `uv sync --locked`, `uv run --locked ruff check .`, and `uv run --locked pytest`.
- From `frontend`, run `npm ci`, `npm run typecheck`, and `npm run build`. Run `npm run test:e2e` with Playwright Chromium installed and ports 4173 and 8000 free.
- Acquire the SQLite write lock before reading data used to publish assignments, post results, or replay ratings. Test concurrent behavior against a file-backed database with independent sessions.
- Keep draws and scoring auditable. Preserve published assignments and record the actor and reason for scored-result revisions.
- Use temporary databases when validating installation, seeding, and transfer. Production launches with fresh storage and a bootstrapped admin.
- Check [the licensing scope](LICENSE-SCOPE.md) before adding or moving license notices.
