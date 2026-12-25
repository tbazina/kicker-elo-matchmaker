# Table football implementation plan

## Product decisions

- Use the existing roster, manual lineup builder, and history for 1v1 and 2v2. Launch on a fresh database.
- Run 2v2 tournaments with rotating partners and independent tables. New multi-table events use Manual Draw by default. Single-table events default to Immediate Automatic. Balanced Automatic offers up to 60 seconds to wait for a better draw. Organisers can change modes during an event and close the draw while underway games finish.
- Draw all available tables together. Prioritise fewer scored or assigned games, allow one one-game substitution for better rotation, and prioritise the displaced player at the next feasible draw. Prefer fresh quartets and partners, different tables, and fewer repeat opponents. Use role Elo to rule out extreme gaps when a feasible draw is closer. Seed the remaining choices and record the draw inputs.
- Let organisers add roster players or new passwordless entrants during a tournament. Late arrivals start with zero results and get gradually increasing scheduling priority. Pausing or removing an entrant affects future draws. A roster deactivation waits for a published game to finish if necessary.
- Select Fair DYP or Win Rate before play. Fair DYP ranks by attendance-adjusted points per game, average Buchholz 1, and average goal difference. Numbered Fair DYP places start after two results. Win Rate sorts by win percentage then average goal difference. Show match counts, W–L, and goals with the selected rule.
- Admins can delete an unused event, archive a finished event, or void a finished event's scores with a reason. Archive is reversible. Voiding preserves score revisions and removes the event's effect from Elo and standings.
- Offer an optional signed-in office queue alongside manual play. Any signed-in member can check in a roster player. Use the waiting order to select players, send those who remain checked in to the back after playing, and allow pause for manual play.

## Implementation

- Store tournament entrants, assignments, player reservations, draw snapshots, results, and corrections in SQLite with versioned Alembic migrations. Use a single application host.
- Let organisers score tournament games and signed-in office members score the queue. Accept scores where exactly one team reaches the configured total. Confirm doubles roles at scoring time.
- Serialize assignment and result writes before reading shared state. Deduplicate manual submissions by request key and assigned results by assignment. Commit the score, ratings, release, and new draw together.
- Start attacker, defender, and singles Elo at 1600. Use the logistic expectation with a 400-point scale and the average of played roles for a doubles team. Transfer `32 × (outcome − expectation) × (1 + 0.5 × margin / target)` per played role. Preserve scores and before-and-after Elo.
- Record an organiser and reason for corrections or voids. Replay scores in stable historical order without rewriting published draws. Filter results by player, date, game format, tournament, and table.
- Exchange results with a versioned JSON file with stable player and event keys. Include the ranking rule and attendance field for Fair DYP and archived results. Preview roster mappings, require an organisation with empty history and no active play, and apply the whole file in one transaction. Recompute Elo from the recorded results.
- Aggregate performance from matching results on the server. Filter by dates, tournament, role, format and table. Use opposing roles' recorded pre-game Elo for strength of schedule. Expose goal totals, match counts and rotation details.
- Keep FastAPI, SQLAlchemy, React, React Query, and npm. Pin Node 24 and use a supported Vite release. Use the locked development dependencies and keep lint versions aligned.
- Keep deployment configuration for a single instance. Publish only original, authorized files under MIT as listed in the [license scope](../LICENSE-SCOPE.md).

## Verification

- Check Manual, Balanced and Immediate dispatch, independent tables, partner and table rotation, match-count limits and both standings rules. Replay anonymised 10-player scenarios and compare repeat partnerships, quartet streaks, table switches, and match counts at the next live pilot.
- Migrate a copy of the tournament database before upgrading an installation. Verify scores, roles, Elo, historical standings and published assignments against the backup.
- Check manual and queued office play for both formats. Test retries, overlapping operations using file-backed SQLite, and conflict handling.
- Check margin scaling, zero-sum Elo, corrections, and transfer between fresh organizations. Verify rejection of invalid input and runs against a clean database.
- Pass backend lint and tests and frontend type checking and production build. Smoke-test scoring and queue controls at phone width.
