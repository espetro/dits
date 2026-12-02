import { sql } from "kysely";
import type { Db } from "./db";

/** Child tables first: FK order for `sessions` (events carries no FK but is session scoped). */
const SESSION_CHILD_TABLES = [
  "chunks",
  "documents",
  "reports",
  "tool_states",
  "events",
  "turns",
] as const;

/** Delete one session and everything hanging off it. False when it does not exist. */
export async function deleteSession(db: Db, id: string): Promise<boolean> {
  return db.transaction().execute(async (trx) => {
    for (const table of SESSION_CHILD_TABLES) {
      await trx.deleteFrom(table).where("session_id", "=", id).execute();
    }
    const res = await trx.deleteFrom("sessions").where("id", "=", id).executeTakeFirst();
    return Number(res.numDeletedRows) > 0;
  });
}

/**
 * Bulk delete: one transaction over the id set, idempotent — ids with no
 * session row land in `missing` instead of failing the batch.
 */
export async function deleteSessions(
  db: Db,
  ids: readonly string[],
): Promise<{ deleted: number; missing: string[] }> {
  return db.transaction().execute(async (trx) => {
    const existing = await trx
      .selectFrom("sessions")
      .select("id")
      .where("id", "in", [...ids])
      .execute();
    const found = new Set(existing.map((r) => r.id));
    const present = [...found];
    if (present.length > 0) {
      for (const table of SESSION_CHILD_TABLES) {
        await trx.deleteFrom(table).where("session_id", "in", present).execute();
      }
      await trx.deleteFrom("sessions").where("id", "in", present).execute();
    }
    return {
      deleted: present.length,
      missing: ids.filter((id) => !found.has(id)),
    };
  });
}

/**
 * Wipe every row, then checkpoint the WAL and VACUUM so the file actually
 * shrinks (and deleted interview content is not left in free pages).
 * Returns how many sessions were removed.
 */
export async function deleteAllData(db: Db): Promise<number> {
  const removed = await db.transaction().execute(async (trx) => {
    for (const table of SESSION_CHILD_TABLES) await trx.deleteFrom(table).execute();
    const res = await trx.deleteFrom("sessions").executeTakeFirst();
    return Number(res.numDeletedRows);
  });
  await sql`PRAGMA wal_checkpoint(TRUNCATE)`.execute(db);
  await sql`VACUUM`.execute(db);
  return removed;
}
