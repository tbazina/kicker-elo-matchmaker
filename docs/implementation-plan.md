# Table football implementation plan

## Product decisions

- Use the existing roster, manual lineup builder, and history for 1v1 and 2v2. Launch on a fresh database.
- Run 2v2 tournaments with rotating partners and independent tables. An organizer picks the entrants, table names, goal target, and games per player. Fill free tables automatically until the target is exhausted or the organizer closes the draw. Finish underway games before closing the event.
- Give priority to players with fewer completed or assigned games, then longer waiting time. Randomize ties and draw partners uniformly within each selected group. Across the batch, minimize the largest opponent Elo gap and then total gap, with roles chosen per matchup. Assign those matchups to free tables to minimize total repeat visits.
- Rank individuals by win rate, then average goal difference. Share exact ties and show the games played.
- Offer an optional signed-in office queue alongside manual play. Any signed-in member can check in a roster player. Use the waiting order to select players, send those who remain checked in to the back after playing, and allow pause for manual play.

## Implementation

- Store tournament entrants, assignments, player reservations, draw snapshots, results, and corrections in SQLite with versioned Alembic migrations. Use a single application host.
- Let organizers score tournament games and signed-in office members score the queue. Accept scores where exactly one team reaches the configured total. Confirm doubles roles at scoring time.
- Serialize assignment and result writes before reading shared state. Deduplicate manual submissions by request key and assigned results by assignment. Commit the score, ratings, release, and new draw together.
- Start attacker, defender, and singles Elo at 1600. Use the logistic expectation with a 400-point scale and the average of played roles for a doubles team. Transfer `32 × (outcome − expectation) × (1 + 0.5 × margin / target)` per played role. Preserve scores and before-and-after Elo.
- Record an organizer and reason for corrections or voids. Replay scores in stable historical order without rewriting published draws. Filter results by player, date, game format, tournament, and table.
- Exchange results with a versioned JSON file with stable player keys. Preview one-to-one roster mappings, require an organization with empty history and no active play, and apply the whole file in one transaction. Recompute Elo from the recorded results.
- Keep FastAPI, SQLAlchemy, React, React Query, and npm. Pin Node 24 and use a supported Vite release. Use the locked development dependencies and keep lint versions aligned.
- Keep deployment configuration for a single instance. Publish only original, authorized files under MIT as listed in the [license scope](../LICENSE-SCOPE.md).

## Verification

- Check continuous dispatch, independent tables, uniform pairing, rotation, target limits, early closure, and individual standings. Exercise uncommon roster sizes and multi-table tournaments.
- Check manual and queued office play for both formats. Test retries, overlapping operations using file-backed SQLite, and conflict handling.
- Check margin scaling, zero-sum Elo, corrections, and transfer between fresh organizations. Verify rejection of invalid input and runs against a clean database.
- Pass backend lint and tests and frontend type checking and production build. Smoke-test scoring and queue controls at phone width.
