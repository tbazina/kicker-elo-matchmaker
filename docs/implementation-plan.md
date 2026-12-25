<!--
SPDX-FileCopyrightText: 2026 tbazina
SPDX-License-Identifier: MIT
-->

# Application rules and verification

## Play and standings

- **Game** records manual 1v1 and 2v2 play. The signed-in office **Queue** draws for `Table 1` in waiting order. A checked-in player goes to the back after playing. A tournament can share the office table through that same name.
- Tournaments use 2v2 Draw Your Partner with independent tables. Multi-table setup selects Manual Draw. Single-table setup selects Immediate Automatic. Balanced Automatic can hold a draw for up to 60 seconds when a second table finishing could improve the draw. The server processes deadlines without browser polling. Organisers can switch modes for future games.
- The scheduler fills available slots together and prioritises fewer scored or assigned games. It can seat one player with one extra game per batch for better rotation and gives the displaced player priority in the next feasible draw. It favours fresh groups and partners, rotates tables, and considers opponent repeats. It screens very uneven games using role Elo and uses seeded choices for comparable draws. Small searches are exhaustive and larger searches are bounded.
- Organisers can add players during play. Scheduling gives late arrivals gradual catch-up priority, while actual results count toward the match target and standings. Pausing an entrant, removing an entrant, or deferring roster deactivation leaves an assigned result scoreable.
- Fair DYP sorts by attendance-adjusted points per game, average Buchholz 1, then average goal difference. Wins are worth two points and numbered places require two results. Once the active original starters average four games, the attendance threshold is 75% of their mean count. Each fractional game below that threshold costs the field’s pooled points per game before the player’s points are divided by games played. The original starters used for this calculation are recorded at completion. Win Rate sorts by win percentage then average goal difference, and is required for a one-game target. Exact ties share a place.
- An admin can delete an unused tournament, archive or restore a finished tournament, or void a finished tournament’s results with a reason. Archive preserves Elo. Voiding triggers a replay from the remaining results.

## Data and application boundaries

- FastAPI owns scores, assignments, ratings, and permissions. React submits actions and displays server state. SQLite stores results, role-specific Elo, tournaments, reservations, revisions, and draw audit snapshots. Alembic updates the schema. Deploy one backend instance.
- The server acquires the SQLite write lock before reading data used to schedule or score. Committing a score updates ratings, releases the reservation, and evaluates the next draw. Manual scores use request keys and assigned scores use assignment IDs. A keyed draw returns its assignment IDs, and the board can check for a receipt even after those games have cleared. The organiser decides when to retry an unconfirmed draw.
- A valid result has exactly one side at the goal target. Ratings start at 1600 for each role. A doubles team’s rating is the mean of the ratings in the roles played. Each played role receives a signed transfer using a logistic expectation on a 400-point scale and `32 × (outcome − expectation) × (1 + 0.5 × margin / target)`. Corrections keep the actor and reason, replay eligible results in stable order, and preserve the original draw.
- History and Performance use the same case-insensitive table identity and preserve recorded table labels. Performance aggregates qualifying results with date, tournament, role, format, and table filters. Opponent Elo uses the opponent’s rating in the roles played before each game.
- Portable results use stable player and event keys. Version 3 can carry ranking rules, archive status, and the Fair DYP attendance field. Imports validate the whole file and rebuild Elo from scores. See [Operations](operations.md#results-transfer) for file formats and destination requirements.

## Verification

- Use the locked checks in [AGENTS.md](../AGENTS.md). Cover fresh bootstrap, migrations on a snapshot copy, concurrent assignment and scoring operations, and lost responses. Check 1v1 and 2v2 office play, unequal tournament finish times, late arrivals, paused entrants, both rankings, score corrections, and transfer.
- Review scoring and finished standings at phone and desktop widths. The documentation refresh passed 116 backend tests and 19 Chromium tests, along with lint, type checking, and the production build. The Debian startup and shutdown workflow passed with both fresh storage and a copy of the tournament database.
- The live tournament pilot is pending. Compare match counts, repeat partnerships, quartet streaks, and table switches when it takes place.
- Use [License scope](../LICENSE-SCOPE.md) to verify notices when adding or moving files.
