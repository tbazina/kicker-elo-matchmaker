# Kicker

Kicker tracks table football results with separate Elo ratings for attacker, defender, and singles. Use it for an office table or a multi-table Draw Your Partner tournament.

- **Game** records a first-to-N result from a manually selected 1v1 or 2v2 line-up. The doubles balance helper suggests close matchups.
- **Queue** checks players in and draws the next game when the office table is free.
- **Tournaments** rotates partners and tables, accepts late arrivals, and ranks individual players. Multi-table events start with Manual Draw selected. Organisers can also use Balanced or Immediate Automatic.
- **Stats** shows Elo trends, filtered game history, and performance by player, role, tournament, and table.

## Get started

Use Python 3.12 with uv, and Node.js 24 with npm. Follow the [Debian setup guide](docs/run-on-debian.md) for installs, fresh or restored databases, and running the backend and frontend. Open the Vite URL after both servers start.

- [Play guide](docs/play-guide.md) for players and organisers
- [Operations](docs/operations.md) for deployment, backups, upgrades, and results transfer
- [Application rules](docs/implementation-plan.md) and [contributor instructions](AGENTS.md) for development

## License

The MIT grant covers the original fork files listed in [License scope](LICENSE-SCOPE.md). That list identifies the files covered by the [MIT notice](LICENSES/MIT.txt).
