// @vitest-environment node
import { describe, expect, it } from "vitest";
import { openTestDatabase } from "../db/testing/testDb";
import { PREVIEW_TTL_MS, createExportService } from "./exports";
import { T0, fixedClock, makeServiceEnv } from "./testing/fakes";

/** A StoryGraph export: core tells it apart from a plain spreadsheet by a StoryGraph-only column (ISBN/UID). */
const sg = (rows: [string, string, string][]) =>
  "Title,Authors,ISBN/UID,Read Status\n" + rows.map(([t, a, status]) => [t, a, "", status].join(",")).join("\n");

describe("export service", () => {
  it("every import adds a new export, even of the same kind and whatever the choice", async () => {
    const db = await openTestDatabase({ now: () => T0 });
    const x = createExportService(makeServiceEnv(db));
    const p1 = await x.previewExport({ name: "a.csv", text: sg([["Salt Road", "Ines Varga", "to-read"]]) });
    if (!p1.ok) throw new Error();
    expect(p1).toMatchObject({ kind: "storygraph", suggestedName: "StoryGraph", sameKind: [] });
    expect(await x.commitExport(p1.previewId)).toMatchObject({ ok: true, diff: null, totals: { tbr: 1 } });
    const p2 = await x.previewExport({ name: "b.csv", text: sg([["Other", "Z", "to-read"]]) });
    if (!p2.ok) throw new Error();
    expect(p2.sameKind).toEqual([]);
    const first = (await x.listExports())[0];
    expect(await x.commitExport(p2.previewId, { mode: "replace", exportId: first.id })).toMatchObject({
      ok: true, diff: null, export: { displayName: "StoryGraph · 2" },
    });
    expect((await x.listExports()).map((e) => e.displayName)).toEqual(["StoryGraph", "StoryGraph · 2"]);
    expect(db.exports.toRead(first.id)).toEqual([{ title: "Salt Road", authors: "Ines Varga" }]); // untouched
  });

  it("updateExport swaps only that export's rows and returns the diff (read books drop out)", async () => {
    const db = await openTestDatabase({ now: () => T0 });
    const x = createExportService(makeServiceEnv(db));
    const p = await x.previewExport({ name: "a.csv", text: sg([["One", "A", "to-read"], ["Two", "B", "to-read"]]) });
    if (!p.ok) throw new Error();
    const first = await x.commitExport(p.previewId);
    if (!first.ok) throw new Error();
    const r = await x.updateExport(first.export.id, { name: "a2.csv", text: sg([["One", "A", "read"], ["Three", "C", "to-read"]]) });
    expect(r).toMatchObject({ ok: true, diff: { added: 1, removedAsRead: 1, removedOther: 1, unchanged: 0 }, totals: { tbr: 1 } });
  });

  it("previews expire after 10 minutes", async () => {
    const clock = fixedClock();
    const db = await openTestDatabase({ now: clock.now });
    const x = createExportService(makeServiceEnv(db, { now: clock.now }));
    const p = await x.previewExport({ name: "a.csv", text: sg([["One", "A", "to-read"]]) });
    if (!p.ok) throw new Error();
    clock.advance(PREVIEW_TTL_MS + 1);
    expect(await x.commitExport(p.previewId)).toEqual({ ok: false, error: "preview_expired" });
  });

  it("updateExport refuses another kind; remove previews and removes", async () => {
    const db = await openTestDatabase({ now: () => T0 });
    const x = createExportService(makeServiceEnv(db));
    const p = await x.previewExport({ name: "a.csv", text: sg([["One", "A", "to-read"]]) });
    if (!p.ok) throw new Error();
    const r = await x.commitExport(p.previewId);
    if (!r.ok) throw new Error();
    expect(await x.updateExport(r.export.id, { name: "g.csv", text: "Title,Author,Exclusive Shelf\nOne,A,to-read" })).toEqual({ ok: false, error: "kind_mismatch" });
    expect(await x.previewRemoveExport(r.export.id)).toMatchObject({ exportId: r.export.id, leaveTbr: 1 });
    expect(await x.removeExport(r.export.id)).toMatchObject({ tbr: 0 });
    await expect(x.renameExport(r.export.id, "x")).rejects.toThrow(/^not_found/);
  });

  it("previewRemoveExport of an unknown export is not_found", async () => {
    const db = await openTestDatabase({ now: () => T0 });
    const x = createExportService(makeServiceEnv(db));
    await expect(x.previewRemoveExport(99)).rejects.toThrow(/^not_found/);
  });

  it("reports parse errors and a missing export", async () => {
    const db = await openTestDatabase({ now: () => T0 });
    const x = createExportService(makeServiceEnv(db));
    expect(await x.previewExport({ name: "e.csv", text: "" })).toMatchObject({ ok: false, error: "empty" });
    expect(await x.updateExport(99, { name: "a.csv", text: sg([["One", "A", "to-read"]]) })).toEqual({ ok: false, error: "not_found" });
    expect(await x.commitExport("nope")).toEqual({ ok: false, error: "preview_expired" });
  });
});
