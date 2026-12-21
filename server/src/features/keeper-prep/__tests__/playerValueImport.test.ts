import { describe, it, expect, vi, beforeEach, afterAll } from "vitest";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// Real xlsx library: this test exists to catch a library upgrade that can no
// longer open an uploaded workbook from disk.
const tx = { playerValue: { deleteMany: vi.fn(), createMany: vi.fn() } };
vi.mock("../../../db/prisma.js", () => ({
  prisma: {
    player: { findMany: vi.fn() },
    playerAlias: { findMany: vi.fn() },
    $transaction: vi.fn(async (fn: (t: typeof tx) => unknown) => fn(tx)),
  },
}));
vi.mock("../../../lib/logger.js", () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));

import * as XLSX from "xlsx";
import { prisma } from "../../../db/prisma.js";
import { PlayerValueService } from "../services/playerValueService.js";

const m = prisma as any;
const dir = mkdtempSync(join(tmpdir(), "pv-import-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

function workbookFile(name: string, rows: Record<string, unknown>[]): string {
  const x: any = (XLSX as any).utils ? XLSX : (XLSX as any).default;
  const wb = x.utils.book_new();
  x.utils.book_append_sheet(wb, x.utils.json_to_sheet(rows), "Values");
  const path = join(dir, name);
  writeFileSync(path, x.write(wb, { type: "buffer", bookType: "xlsx" }));
  return path;
}

beforeEach(() => {
  vi.clearAllMocks();
  m.player.findMany.mockResolvedValue([{ id: 7, name: "Juan Soto", mlbId: 665742 }]);
  m.playerAlias.findMany.mockResolvedValue([]);
});

describe("PlayerValueService.importFromFile — Excel upload", () => {
  it("reads an .xlsx file from disk and stores its rows", async () => {
    const path = workbookFile("values.xlsx", [
      { Player: "Juan Soto", $: 42, Pos: "OF" },
      { Player: "Nobody Known", $: 3, Pos: "P" },
    ]);
    const result = await new PlayerValueService().importFromFile(20, path);
    expect(result).toMatchObject({ total: 2, matched: 1, unmatched: 1, unmatchedNames: ["Nobody Known"] });
    expect(tx.playerValue.createMany.mock.calls[0][0].data[0]).toMatchObject({
      leagueId: 20, playerId: 7, playerName: "Juan Soto", value: 42, position: "OF",
    });
  });

  it("reads an upload saved without a file extension (multer temp name)", async () => {
    const path = workbookFile("3f9a0c1e", [{ Player: "Juan Soto", $: 40 }]);
    const result = await new PlayerValueService().importFromFile(20, path);
    expect(result).toMatchObject({ total: 1, matched: 1 });
  });
});
