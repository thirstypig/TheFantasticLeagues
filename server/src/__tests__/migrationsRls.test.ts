import { describe, it, expect } from "vitest";
import { readdirSync, readFileSync, existsSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

// Every table keeps row-level security on. 20261220000000 turned it on for every
// table that existed then; each later migration must turn it on for the tables it
// creates.
const MIGRATIONS = join(dirname(fileURLToPath(import.meta.url)), "../../../prisma/migrations");
const RLS_BASELINE = "20261220000000_enable_row_level_security";

const later = readdirSync(MIGRATIONS)
  .filter((d) => /^\d{14}_/.test(d) && d > RLS_BASELINE)
  .sort();

describe("migrations keep row-level security on", () => {
  it("has the baseline migration that enables RLS on every existing table", () => {
    const sql = readFileSync(join(MIGRATIONS, RLS_BASELINE, "migration.sql"), "utf8");
    expect(sql).toMatch(/FROM pg_tables WHERE schemaname = 'public'/);
    expect(sql).toMatch(/ENABLE ROW LEVEL SECURITY/);
  });

  it.each(later.length ? later : ["(none yet)"])("%s enables RLS on each table it creates", (dir) => {
    if (dir === "(none yet)") return;
    const file = join(MIGRATIONS, dir, "migration.sql");
    if (!existsSync(file)) return;
    const sql = readFileSync(file, "utf8");
    const created = [...sql.matchAll(/CREATE TABLE (?:IF NOT EXISTS )?(?:"?public"?\.)?"([^"]+)"/g)].map((m) => m[1]);
    const missing = created.filter(
      (t) => !new RegExp(`ALTER TABLE (?:"?public"?\\.)?"${t}" ENABLE ROW LEVEL SECURITY`).test(sql),
    );
    expect(missing, `add: ALTER TABLE "<name>" ENABLE ROW LEVEL SECURITY;`).toEqual([]);
  });
});
