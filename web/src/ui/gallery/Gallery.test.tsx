import { render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { describe, expect, it } from "vitest";
import Gallery from "./Gallery";

describe("Gallery", () => {
  it("shows every component in light and dark, plus the collection demo", async () => {
    render(
      <MemoryRouter initialEntries={["/gallery"]}>
        <Gallery />
      </MemoryRouter>,
    );
    expect(screen.getByRole("heading", { name: "Component gallery" })).toBeTruthy();
    expect(screen.getByRole("heading", { name: "Light" }).closest("[data-theme]")?.getAttribute("data-theme")).toBe("light");
    expect(screen.getByRole("heading", { name: "Dark" }).closest("[data-theme]")?.getAttribute("data-theme")).toBe("dark");
    expect(screen.getAllByRole("heading", { name: "Stamps" })).toHaveLength(2);
    expect(await screen.findByText(/BookCollection · 1,240 books/, {}, { timeout: 3000 })).toBeTruthy();
  });
});
