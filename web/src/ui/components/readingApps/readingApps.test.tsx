import { render } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import type { ParseExportError } from "../../../engine/api";
import { READING_APPS, StepText, appOf, emptyListText, parseErrorText } from ".";

describe("reading apps guide", () => {
  it("draws arrows that stay with the label after them, and says 'then'", () => {
    const { container } = render(<StepText step="Open Goodreads → **My Books** → **Import and export**." />);
    expect(container.textContent).toBe("Open Goodreads →then My Books →then Import and export.");
    expect([...container.querySelectorAll("b")].map((b) => b.textContent)).toEqual(["My Books", "Import and export"]);
    // Each "→ Label" run is one unbreakable piece.
    const runs = [...container.querySelectorAll("b")].map((b) => b.parentElement!);
    expect(runs.every((r) => r.textContent!.startsWith("→"))).toBe(true);
  });

  it("asks for a Title and an Author column in a spreadsheet", () => {
    expect(appOf("custom").steps[0]).toContain("**Title** and an **Author** column");
    expect(READING_APPS.map((a) => a.kind)).toEqual(["storygraph", "goodreads", "hardcover", "custom"]);
  });

  it("says which shelf is empty, and offers to carry on only where setup can", () => {
    expect(emptyListText("goodreads", { skippable: true })).toEqual({
      title: "Want to Read is empty",
      body: "Your Goodreads file opened, but Want to Read is empty. Try another file, or carry on without it.",
    });
    expect(emptyListText("storygraph").body).toBe("Your StoryGraph file opened, but your to-read shelf is empty. Try another file.");
  });

  it("words every parse error the engine can return, including a quote that never closes", () => {
    const fallback = parseErrorText("something_new");
    const codes: Record<ParseExportError, true> = { not_csv: true, empty: true, missing_columns: true, unterminated_quote: true };
    for (const code of Object.keys(codes)) expect(parseErrorText(code), code).not.toEqual(fallback);
    expect(parseErrorText("unterminated_quote")).toEqual({
      title: "We couldn’t read that file",
      body: "A quote mark in it never closes, so the rows after it can’t be read. Export the file again from your reading app, then choose the new one.",
    });
  });
});
