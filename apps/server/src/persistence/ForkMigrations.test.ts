import { assert, describe, it } from "@effect/vitest";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

import {
  forkMigrationManifest,
  reconcileForkMigrations,
  reconciledForkHistory,
} from "./ForkMigrations.ts";
import Migration001 from "./ForkMigrations/001_ScrumBoards.ts";
import Migration002 from "./ForkMigrations/002_ScrumTicketSprintRepair.ts";
import { hasPendingMigrations, migrationManifest, runMigrations } from "./Migrations.ts";

const upstreamHead = Math.max(...migrationManifest.map(([id]) => id));
const memory = NodeSqliteClient.layer({ filename: ":memory:" });
const createdAt = "2026-11-26 10:00:00";

const upstreamLedger = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const rows = yield* sql<{ readonly migration_id: number; readonly name: string }>`
    SELECT migration_id, name FROM effect_sql_migrations ORDER BY migration_id
  `;
  return rows.map((row) => [row.migration_id, row.name] as const);
});

const forkLedger = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const rows = yield* sql<{
    readonly migration_id: number;
    readonly name: string;
    readonly created_at: string;
  }>`SELECT migration_id, name, created_at FROM sentinel_sql_migrations ORDER BY migration_id`;
  return rows.map((row) => [row.migration_id, row.name, row.created_at] as const);
});

const scrumTables = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const rows = yield* sql<{ readonly name: string }>`
    SELECT name FROM sqlite_master WHERE type = 'table' AND name LIKE 'scrum_%' ORDER BY name
  `;
  return rows.map((row) => row.name);
});

// What a build before the fork ledger left behind: 119/120 recorded upstream, no fork ledger.
const makeLegacyDatabase = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* runMigrations();
  yield* sql`DROP TABLE sentinel_sql_migrations`;
  yield* sql`
    INSERT INTO effect_sql_migrations (migration_id, name, created_at)
    VALUES (119, 'ScrumBoards', ${createdAt}), (120, 'ScrumTicketSprintRepair', ${createdAt})
  `;
  yield* sql`
    INSERT INTO scrum_boards (board_id, project_id, name, key_prefix, created_at, updated_at)
    VALUES ('board-a', 'project-a', 'Board', 'SEND', ${createdAt}, ${createdAt})
  `;
  yield* sql`
    INSERT INTO scrum_tickets (ticket_id, board_id, ticket_key, title, created_at, updated_at)
    VALUES ('ticket-a', 'board-a', 'SEND-1', 'Kept', ${createdAt}, ${createdAt})
  `;
});

const ticketTitles = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const rows = yield* sql<{ readonly title: string }>`SELECT title FROM scrum_tickets`;
  return rows.map((row) => row.title);
});

describe("fork migrations ledger", () => {
  it.effect("a fresh database stops upstream at its own head and records the fork on its own", () =>
    Effect.gen(function* () {
      yield* runMigrations();

      const upstream = yield* upstreamLedger;
      assert.strictEqual(Math.max(...upstream.map(([id]) => id)), upstreamHead);
      assert.deepStrictEqual(upstream, migrationManifest);
      assert.deepStrictEqual(
        (yield* forkLedger).map(([id, name]) => [id, name]),
        forkMigrationManifest.map(([id, name]) => [id, name]),
      );
      assert.deepStrictEqual(yield* scrumTables, [
        "scrum_boards",
        "scrum_sprints",
        "scrum_tickets",
      ]);
      assert.isFalse(yield* hasPendingMigrations());
    }).pipe(Effect.provide(memory)),
  );

  it.effect("reconciles a legacy database with its data intact, then is a no-op", () =>
    Effect.gen(function* () {
      yield* makeLegacyDatabase;
      assert.isTrue(yield* hasPendingMigrations());

      assert.deepStrictEqual(yield* runMigrations(), []);

      assert.deepStrictEqual(yield* upstreamLedger, migrationManifest);
      assert.deepStrictEqual(yield* forkLedger, [
        [1, "ScrumBoards", createdAt],
        [2, "ScrumTicketSprintRepair", createdAt],
      ]);
      assert.deepStrictEqual(yield* ticketTitles, ["Kept"]);

      assert.isFalse(yield* hasPendingMigrations());
      assert.deepStrictEqual(yield* reconcileForkMigrations(), []);
      assert.deepStrictEqual(yield* runMigrations(), []);
      assert.deepStrictEqual(yield* forkLedger, [
        [1, "ScrumBoards", createdAt],
        [2, "ScrumTicketSprintRepair", createdAt],
      ]);
    }).pipe(Effect.provide(memory)),
  );

  it.effect("leaves upstream's own ids 119-133 alone and does not refuse to start", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* runMigrations();
      const fixtures = Array.from(
        { length: 15 },
        (_, index) => [119 + index, `Upstream${index}`] as const,
      );
      for (const [id, name] of fixtures) {
        yield* sql`INSERT INTO effect_sql_migrations (migration_id, name) VALUES (${id}, ${name})`;
      }
      const before = yield* upstreamLedger;
      const forkBefore = yield* forkLedger;
      assert.isFalse(yield* hasPendingMigrations());

      assert.deepStrictEqual(yield* runMigrations(), []);

      assert.deepStrictEqual(yield* upstreamLedger, before);
      assert.deepStrictEqual(yield* forkLedger, forkBefore);
    }).pipe(Effect.provide(memory)),
  );

  it.effect("moves a legacy row only when both id and name match", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* runMigrations();
      yield* sql`DROP TABLE sentinel_sql_migrations`;
      yield* sql`
        INSERT INTO effect_sql_migrations (migration_id, name, created_at)
        VALUES (119, 'UpstreamMigration', ${createdAt}), (120, 'ScrumTicketSprintRepair', ${createdAt})
      `;

      assert.deepStrictEqual(yield* reconcileForkMigrations(), ["120_ScrumTicketSprintRepair"]);

      const upstream = yield* upstreamLedger;
      assert.deepStrictEqual(upstream.slice(-1), [[119, "UpstreamMigration"]]);
      assert.deepStrictEqual(yield* forkLedger, [[2, "ScrumTicketSprintRepair", createdAt]]);
    }).pipe(Effect.provide(memory)),
  );

  it.effect("survives an older build replaying 119/120 on a reconciled database", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* makeLegacyDatabase;
      yield* runMigrations();
      const reconciled = yield* forkLedger;

      // An older build sees upstream head 118, so it runs both fork migrations again and records them.
      yield* Migration001;
      yield* Migration002;
      yield* sql`
        INSERT INTO effect_sql_migrations (migration_id, name)
        VALUES (119, 'ScrumBoards'), (120, 'ScrumTicketSprintRepair')
      `;
      assert.deepStrictEqual(yield* ticketTitles, ["Kept"]);
      assert.isTrue(yield* hasPendingMigrations());

      assert.deepStrictEqual(yield* runMigrations(), []);

      assert.deepStrictEqual(yield* upstreamLedger, migrationManifest);
      assert.deepStrictEqual(yield* forkLedger, reconciled);
      assert.deepStrictEqual(yield* ticketTitles, ["Kept"]);
    }).pipe(Effect.provide(memory)),
  );
});

describe("reconciledForkHistory", () => {
  it("drops only the legacy fork rows", () => {
    const recorded = [
      { id: 118, name: "WorkflowPools" },
      { id: 119, name: "ScrumBoards" },
      { id: 120, name: "ScrumTicketSprintRepair" },
    ];
    assert.deepStrictEqual(reconciledForkHistory(recorded), [{ id: 118, name: "WorkflowPools" }]);
  });

  it("keeps upstream rows that reuse the legacy ids", () => {
    const upstream = [
      { id: 119, name: "UpstreamMigration" },
      { id: 120, name: "ScrumBoards" },
      { id: 121, name: "ScrumTicketSprintRepair" },
    ];
    assert.deepStrictEqual(reconciledForkHistory(upstream), upstream);
  });
});
