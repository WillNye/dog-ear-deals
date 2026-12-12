import { render } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { READING_APPS, StepText, appOf, emptyListText } from ".";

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
});
