/**
 * Small per-user marks the console keeps for itself: a tip seen, the ground rules saved, where to reach the person.
 * A side table, created when first used, like the layout tables in `lib/db`.
 */

import { getDb } from "@/lib/db";

const ready = globalThis as typeof globalThis & { omaUserMarks?: boolean };

function db() {
  const database = getDb();
  if (!ready.omaUserMarks) {
    database.exec(`
      CREATE TABLE IF NOT EXISTS user_marks (
        user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        mark TEXT NOT NULL CHECK (length(mark) BETWEEN 1 AND 64),
        value TEXT NOT NULL CHECK (length(value) <= 256),
        at INTEGER NOT NULL,
        PRIMARY KEY (user_id, mark)
      ) STRICT;
    `);
    ready.omaUserMarks = true;
  }
  return database;
}

/** Every mark the user has, by name. */
export function readUserMarks(userId: string): Record<string, string> {
  const rows = db().prepare("SELECT mark, value FROM user_marks WHERE user_id = ?").all(userId);
  return Object.fromEntries(rows.map((row) => [String(row.mark), String(row.value)]));
}

export function setUserMark(userId: string, mark: string, value = "1") {
  db().prepare(`
    INSERT INTO user_marks (user_id, mark, value, at) VALUES (?, ?, ?, ?)
    ON CONFLICT (user_id, mark) DO UPDATE SET value = excluded.value, at = excluded.at
  `).run(userId, mark, value, Date.now());
}
