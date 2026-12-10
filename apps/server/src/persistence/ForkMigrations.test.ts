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
import Migration004 from "./ForkMigrations/004_ScrumTicketConsensus.ts";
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

const commentsSchema = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const columns = yield* sql<{ readonly name: string }>`
    SELECT name FROM pragma_table_info('board_ticket_comments') ORDER BY cid
  `;
  const indexes = yield* sql<{ readonly name: string }>`
    SELECT name FROM pragma_index_list('board_ticket_comments') WHERE origin = 'c' ORDER BY name
  `;
  const described: Array<readonly [string, ReadonlyArray<string>]> = [];
  for (const { name } of indexes) {
    const keys = yield* sql<{ readonly name: string }>`
      SELECT name FROM pragma_index_info(${name}) ORDER BY seqno
    `;
    described.push([name, keys.map((key) => key.name)]);
  }
  return { columns: columns.map((column) => column.name), indexes: described };
});

// What a build before the fork ledger left behind: 119/120 recorded upstream, no fork ledger.
const makeLegacyDatabase = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* runMigrations();
  yield* sql`DROP TABLE sentinel_sql_migrations`;
  yield* sql`DROP TABLE board_ticket_comments`;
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

const ticketColumns = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const rows = yield* sql<{ readonly name: string }>`
    SELECT name FROM pragma_table_info('scrum_tickets') ORDER BY cid
  `;
  return rows.map((row) => row.name);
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
      // The legacy rows keep their original time; fork migrations after them run as usual.
      const ledger = yield* forkLedger;
      assert.deepStrictEqual(ledger.slice(0, 2), [
        [1, "ScrumBoards", createdAt],
        [2, "ScrumTicketSprintRepair", createdAt],
      ]);
      assert.deepStrictEqual(
        ledger.map(([id, name]) => [id, name] as const),
        forkMigrationManifest,
      );
      assert.deepStrictEqual(yield* ticketTitles, ["Kept"]);

      assert.isFalse(yield* hasPendingMigrations());
      assert.deepStrictEqual(yield* reconcileForkMigrations(), []);
      assert.deepStrictEqual(yield* runMigrations(), []);
      assert.deepStrictEqual(yield* forkLedger, ledger);
    }).pipe(Effect.provide(memory)),
  );

  it.effect("fork 003 adds the comments table on a fresh database", () =>
    Effect.gen(function* () {
      yield* runMigrations();

      assert.deepStrictEqual(yield* commentsSchema, {
        columns: [
          "comment_id",
          "ticket_id",
          "author_kind",
          "author_label",
          "body",
          "consensus_json",
          "created_at",
          "deleted_at",
        ],
        indexes: [["idx_board_ticket_comments_ticket", ["ticket_id", "created_at"]]],
      });
      assert.include(
        (yield* forkLedger).map(([id, name]) => `${id}_${name}`),
        "3_BoardTicketComments",
      );
    }).pipe(Effect.provide(memory)),
  );

  it.effect("fork 003 adds the comments table to a reconciled legacy database, data intact", () =>
    Effect.gen(function* () {
      yield* makeLegacyDatabase;
      assert.deepStrictEqual(yield* commentsSchema, { columns: [], indexes: [] });

      yield* runMigrations();

      assert.deepStrictEqual((yield* commentsSchema).columns.length, 8);
      assert.deepStrictEqual(yield* ticketTitles, ["Kept"]);
      assert.deepStrictEqual(
        (yield* forkLedger).map(([id]) => id),
        forkMigrationManifest.map(([id]) => id),
      );
    }).pipe(Effect.provide(memory)),
  );

  it.effect("fork 004 adds the consensus column on a fresh database", () =>
    Effect.gen(function* () {
      yield* runMigrations();

      assert.include(yield* ticketColumns, "consensus_json");
      assert.include(
        (yield* forkLedger).map(([id, name]) => `${id}_${name}`),
        "4_ScrumTicketConsensus",
      );
    }).pipe(Effect.provide(memory)),
  );

  it.effect("fork 004 adds the consensus column to a database already at fork ids 1-3", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* runMigrations();
      // Put the database back where a build before this migration left it, with a ticket on it.
      yield* sql`ALTER TABLE scrum_tickets DROP COLUMN consensus_json`;
      yield* sql`DELETE FROM sentinel_sql_migrations WHERE migration_id = 4`;
      yield* sql`
        INSERT INTO scrum_boards (board_id, project_id, name, key_prefix, created_at, updated_at)
        VALUES ('board-a', 'project-a', 'Board', 'SEND', ${createdAt}, ${createdAt})
      `;
      yield* sql`
        INSERT INTO scrum_tickets (ticket_id, board_id, ticket_key, title, created_at, updated_at)
        VALUES ('ticket-a', 'board-a', 'SEND-1', 'Kept', ${createdAt}, ${createdAt})
      `;
      assert.notInclude(yield* ticketColumns, "consensus_json");
      assert.deepStrictEqual(
        (yield* forkLedger).map(([id]) => id),
        [1, 2, 3],
      );
      assert.isTrue(yield* hasPendingMigrations());

      yield* runMigrations();

      assert.include(yield* ticketColumns, "consensus_json");
      assert.deepStrictEqual(yield* ticketTitles, ["Kept"]);
      const [row] = yield* sql<{ readonly consensus_json: string | null }>`
        SELECT consensus_json FROM scrum_tickets
      `;
      assert.isNull(row?.consensus_json);
      assert.isFalse(yield* hasPendingMigrations());
    }).pipe(Effect.provide(memory)),
  );

  it.effect("fork 004 is safe to run on a database that already has the column", () =>
    Effect.gen(function* () {
      yield* runMigrations();
      yield* Migration004;
      assert.include(yield* ticketColumns, "consensus_json");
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
