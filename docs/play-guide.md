<!--
SPDX-FileCopyrightText: 2026 tbazina
SPDX-License-Identifier: MIT
-->

# Playing and running tournaments

Sign in and use the bottom navigation to switch between **Game**, **Queue**, **Tournaments**, and **Stats**. An organiser is an admin or moderator. Ask an organiser to add any missing players in the **Admin** screen.

## Office play

**Game** is the manual line-up and scoring screen. Choose 1v1 or 2v2, fill the positions, and check the first-to-N goal target. For doubles, **Balance teams** can suggest a line-up. After play, choose the winning team and enter the losing team's goals, then select **Save**. The winner's score is the goal target. If the score is awaiting confirmation, use **Retry save** to resend it.

For a waiting list, open **Queue**, choose 1v1 or 2v2, check players in, and select **Start queue**. The app assigns a game when the office table and enough waiting players are free. Use **Swap positions** if the players changed roles, enter both teams' goals, and select **Save result**. Players who stay checked in go to the back after playing. Use **Pause queue** before recording a manual game. Score or cancel any game already on the table first.

The office table is named `Table 1`. A tournament using the same physical table should include that name. A tournament can reserve it for a draw, and any office game already there can finish.

## Run a Draw Your Partner tournament

1. Open **Tournaments** and select **New tournament**. Enter the table names, goal target, games per player, and entrants. There must be at least four players. Select **Create**, then **Start** when the group is ready.
2. In **Manual draw**, select **Draw next games** to fill the free tables together. This is the multi-table default. When one table is still playing, wait for it to clear if you want to mix the two groups across tables.
3. Score each game on its table card. For a first-to-5 game, enter a final score such as 5–3. Confirm any position swaps and select **Save result**. Manual mode waits for the next draw command.
4. Use **Add players** for late arrivals. You can enrol someone from the roster or create a passwordless roster entry. **Pause** skips an entrant in upcoming draws, **Resume** brings them back, and **Remove** takes them out of future games. An assigned game can still be scored.
5. Select **End the draw** to stop publishing games and finish the ones already assigned. The standings appear at the top after the tournament finishes. Use **Results** for the game list.

You can change the draw mode while the event is open. **Immediate automatic** fills a free table whenever enough players are available and is the single-table default. **Balanced automatic** may wait for another active table to clear when that could avoid repeated partners or groups, or improve table rotation. It can wait up to one minute, and **Draw now** advances the waiting draw. If the connection drops during a draw, the board checks for the published assignments. Use **Retry draw** when the app offers it and you are ready.

## Read the standings

Players are ranked individually. Both rules show games, wins and losses, win percentage, and average goal difference.

- **Fair DYP** ranks by attendance-adjusted points per game, opponent strength, then average goal difference. One result is **Provisional**. Numbered places start with two results.
- **Win rate** ranks by win percentage, then average goal difference. Setup selects it automatically for one-game tournaments.

Open **Stats** for Elo trends and the **Performance report**. Filter by dates, tournament, format, role, or table. Average opponent Elo uses the opposing players’ ratings in the roles they played before each game. A tournament’s **Results** link opens the same history filtered to that event.

## Manage results and players

Organisers can correct or void an individual score from the game list. Enter a reason so the revision is recorded and Elo can be recalculated. Admins can delete a tournament before it publishes a game, archive a finished tournament, or void its results with a reason. Archive keeps the scores and Elo. Find archived events under **Include archived**. Voiding removes the scores from active history and standings and recalculates Elo.

Deactivating a roster player takes them out of future draws and preserves their name in history. If they have a game assigned, deactivation finishes when that game is scored or cancelled.

Use [results transfer](operations.md#results-transfer) to move scores between installations. Use a [SQLite backup](run-on-debian.md#back-up-the-database-on-another-pc-and-copy-it-here) to restore an event and its active assignments.
