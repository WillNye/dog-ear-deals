import { render, screen, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { OriginChips } from "./OriginChips";

describe("OriginChips", () => {
  it("lists every origin and adds the Chirp note only for Chirp wishlist books", () => {
    const { rerender } = render(
      <OriginChips
        exportKinds={new Map([[3, "custom"]])}
        origins={[
          { origin: "export:3", kind: "export", label: "Spreadsheet" },
          { origin: "retailer:chirp", kind: "retailer", label: "Chirp wishlist" },
        ]}
      />,
    );
    const list = screen.getByRole("list", { name: "On your lists" });
    expect(within(list).getAllByRole("listitem").map((li) => li.textContent)).toEqual(["Spreadsheet", "Chirp wishlist"]);
    expect(screen.getByText("Chirp imports only books on sale.")).toBeTruthy();

    rerender(<OriginChips exportKinds={new Map()} origins={[{ origin: "retailer:audible", kind: "retailer", label: "Audible wishlist" }]} />);
    expect(screen.queryByText("Chirp imports only books on sale.")).toBeNull();
  });
});
