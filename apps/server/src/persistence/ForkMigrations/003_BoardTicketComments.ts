import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

// Comments on scrum tickets. Deleting one only sets deleted_at, so the row stays.
export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  // No CHECK on author_kind: SQLite cannot widen one without rebuilding the table.
  yield* sql`
    CREATE TABLE IF NOT EXISTS board_ticket_comments (
      comment_id TEXT PRIMARY KEY,
      ticket_id TEXT NOT NULL,
      author_kind TEXT NOT NULL,
      author_label TEXT NOT NULL,
      body TEXT NOT NULL,
      consensus_json TEXT,
      created_at TEXT NOT NULL,
      deleted_at TEXT
    )
  `;
  yield* sql`
    CREATE INDEX IF NOT EXISTS idx_board_ticket_comments_ticket
      ON board_ticket_comments (ticket_id, created_at)
  `;
});
