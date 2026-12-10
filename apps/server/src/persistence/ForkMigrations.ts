import * as Effect from "effect/Effect";
import * as Migrator from "effect/sql/Migrator";
import * as SqlClient from "effect/sql/SqlClient";

import Migration001 from "./ForkMigrations/001_ScrumBoards.ts";
import Migration002 from "./ForkMigrations/002_ScrumTicketSprintRepair.ts";
import Migration003 from "./ForkMigrations/003_BoardTicketComments.ts";
import Migration004 from "./ForkMigrations/004_ScrumTicketConsensus.ts";

// Fork migrations keep their own ledger so they never compete with upstream's ids.
const FORK_MIGRATIONS_TABLE = "sentinel_sql_migrations";

const forkMigrationEntries = [
  [1, "ScrumBoards", Migration001],
  [2, "ScrumTicketSprintRepair", Migration002],
  [3, "BoardTicketComments", Migration003],
  [4, "ScrumTicketConsensus", Migration004],
] as const;

export const forkMigrationManifest = forkMigrationEntries.map(([id, name]) => [id, name] as const);

const latestForkMigrationId = Math.max(...forkMigrationEntries.map(([id]) => id));

// Builds that predate the fork ledger recorded these in the upstream ledger as 119 and 120.
const LEGACY_FORK_MIGRATIONS = [
  { legacyId: 119, forkId: 1, name: "ScrumBoards" },
  { legacyId: 120, forkId: 2, name: "ScrumTicketSprintRepair" },
] as const;

const isLegacyForkRow = (row: { readonly id: number; readonly name: string }) =>
  LEGACY_FORK_MIGRATIONS.some(({ legacyId, name }) => row.id === legacyId && row.name === name);

/** The upstream history without legacy fork rows, as startup's reconcile leaves it. A row with a
 * legacy id but another name belongs to upstream and stays. */
export function reconciledForkHistory<Row extends { readonly id: number; readonly name: string }>(
  recorded: ReadonlyArray<Row>,
): ReadonlyArray<Row> {
  return recorded.filter((row) => !isLegacyForkRow(row));
}

const makeForkLoader = (throughId?: number) =>
  Migrator.fromRecord(
    Object.fromEntries(
      forkMigrationEntries
        .filter(([id]) => throughId === undefined || id <= throughId)
        .map(([id, name, migration]) => [`${id}_${name}`, migration]),
    ),
  );

const tableExists = Effect.fn("ForkMigrations.tableExists")(function* (table: string) {
  const sql = yield* SqlClient.SqlClient;
  const rows = yield* sql`SELECT name FROM sqlite_master WHERE type = 'table' AND name = ${table}`;
  return rows.length > 0;
});

const legacyRows = Effect.fn("ForkMigrations.legacyRows")(function* () {
  const sql = yield* SqlClient.SqlClient;
  if (!(yield* tableExists("effect_sql_migrations"))) return [];
  const rows = yield* sql<{
    readonly migration_id: number;
    readonly name: string;
    readonly created_at: string;
  }>`SELECT migration_id, name, created_at FROM effect_sql_migrations WHERE migration_id >= 119`;
  return rows.filter((row) => isLegacyForkRow({ id: row.migration_id, name: row.name }));
});

/** True when legacy fork rows still sit in the upstream ledger, or a fork migration has not run. */
export const hasPendingForkMigrations = Effect.fn("hasPendingForkMigrations")(function* () {
  const sql = yield* SqlClient.SqlClient;
  if ((yield* legacyRows()).length > 0) return true;
  if (!(yield* tableExists(FORK_MIGRATIONS_TABLE))) return true;
  const [latest] = yield* sql<{
    readonly id: number | null;
  }>`SELECT MAX(migration_id) AS id FROM ${sql(FORK_MIGRATIONS_TABLE)}`;
  return (latest?.id ?? 0) < latestForkMigrationId;
});

/** Moves fork migrations that an older build recorded as upstream 119/120 onto the fork ledger.
 * Only a row matching both id and name moves, so upstream's own 119+ stay untouched. */
export const reconcileForkMigrations = Effect.fn("reconcileForkMigrations")(function* () {
  const sql = yield* SqlClient.SqlClient;
  return yield* sql.withTransaction(
    Effect.gen(function* () {
      const legacy = yield* legacyRows();
      if (legacy.length === 0) return [];
      // Same shape the Migrator creates, so its later CREATE IF NOT EXISTS is a no-op.
      yield* sql`
        CREATE TABLE IF NOT EXISTS ${sql(FORK_MIGRATIONS_TABLE)} (
          migration_id integer PRIMARY KEY NOT NULL,
          created_at datetime NOT NULL DEFAULT current_timestamp,
          name VARCHAR(255) NOT NULL
        )
      `;
      for (const row of legacy) {
        const forkId = LEGACY_FORK_MIGRATIONS.find(
          ({ legacyId }) => legacyId === row.migration_id,
        )!.forkId;
        // An older build run on a reconciled database re-records 119/120; keep the earlier row.
        yield* sql`
          INSERT OR IGNORE INTO ${sql(FORK_MIGRATIONS_TABLE)} (migration_id, name, created_at)
          VALUES (${forkId}, ${row.name}, ${row.created_at})
        `;
        yield* sql`
          DELETE FROM effect_sql_migrations WHERE migration_id = ${row.migration_id} AND name = ${row.name}
        `;
      }
      return legacy.map((row) => `${row.migration_id}_${row.name}`);
    }),
  );
});

const runFork = Migrator.make({});

export interface RunForkMigrationsOptions {
  readonly toMigrationInclusive?: number | undefined;
}

export const runForkMigrations = Effect.fn("runForkMigrations")(function* ({
  toMigrationInclusive,
}: RunForkMigrationsOptions = {}) {
  return yield* runFork({
    loader: makeForkLoader(toMigrationInclusive),
    table: FORK_MIGRATIONS_TABLE,
  });
});
