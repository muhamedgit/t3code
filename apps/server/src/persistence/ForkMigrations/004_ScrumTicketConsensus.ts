import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

// The latest consensus verdict on a ticket, set by a structured comment and cleared by the owner.
// SQLite has no ADD COLUMN IF NOT EXISTS, so check first: a database may already carry the column.
export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const columns = yield* sql<{ readonly name: string }>`
    SELECT name FROM pragma_table_info('scrum_tickets') WHERE name = 'consensus_json'
  `;
  if (columns.length > 0) return;
  yield* sql`ALTER TABLE scrum_tickets ADD COLUMN consensus_json TEXT`;
});
