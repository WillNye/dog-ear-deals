// @vitest-environment node
import { describe, expect, it } from "vitest";
import type { LibraryExportKind } from "../codes";
import { loadGolden } from "../testing/golden";
import type { BookKey } from "../types";
import { parseExport } from "./exports";

describe("golden: library_export", () => {
  for (const c of loadGolden<[{ kind: LibraryExportKind; csv: string }], BookKey[]>("library_export").cases) {
    it(c.id, () => {
      const [{ kind, csv }] = c.args;
      const r = parseExport(csv);
      expect(r.ok).toBe(true);
      if (!r.ok) return;
      expect(r.parsed.kind).toBe(kind);
      // Decision 3: rows with an empty normalized title or blank authors are skipped. The only allowed adjustment.
      expect(r.parsed.toRead).toEqual(c.expected.filter((e) => e.title !== "" && e.authors.trim() !== ""));
    });
  }
});
