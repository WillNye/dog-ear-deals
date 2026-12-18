import { fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter, Route, Routes, useLocation } from "react-router-dom";
import type { ReactNode } from "react";
import { describe, expect, it, vi } from "vitest";
import { Badge } from "../Badge/Badge";
import { BookCard } from "./BookCard";

function Where() {
  const loc = useLocation();
  const bg = (loc.state as { backgroundLocation?: { pathname: string } } | null)?.backgroundLocation;
  return <p data-testid="where">{`${loc.pathname}|${bg?.pathname ?? ""}`}</p>;
}

function inRouter(ui: ReactNode) {
  return render(
    <MemoryRouter initialEntries={["/deals"]}>
      <Routes>
        <Route
          path="*"
          element={
            <>
              {ui}
              <Where />
            </>
          }
        />
      </Routes>
    </MemoryRouter>,
  );
}

describe("BookCard", () => {
  it("shows the card layout: cover, format, badges, title, authors, price with stamp and list price", () => {
    inRouter(
      <BookCard
        fold="new"
        title="The Lighthouse Cartographer"
        authors={["Mara Ellison", "Ines Duarte"]}
        format="audiobook"
        badges={<Badge kind="new" />}
        price={{ amount: "$4.99", list: "$17.99", discount: "72% off" }}
      />,
    );
    const card = screen.getByRole("article");
    expect(card.getAttribute("data-fold")).toBe("new");
    expect(screen.getByRole("heading", { level: 3, name: "The Lighthouse Cartographer" })).toBeTruthy();
    expect(screen.getByText("Mara Ellison, Ines Duarte", { selector: "p" })).toBeTruthy();
    expect(screen.getByText("Audiobook")).toBeTruthy();
    expect(screen.getByText("New")).toBeTruthy();
    expect(screen.getByText("$4.99")).toBeTruthy();
    expect(screen.getByText("72% off")).toBeTruthy();
    expect(card.querySelector("s")?.textContent).toBe("List price $17.99");
  });

  it("writes a converted price as ≈ amount (original)", () => {
    inRouter(<BookCard title="The Quiet Orchard" authors="Hana Sato" price={{ amount: "£6.30", original: "$7.99" }} />);
    const amount = screen.getByText(/£6.30/);
    expect(amount.textContent).toBe("≈ £6.30($7.99)");
  });

  it("opens book details as a sheet over the current screen", () => {
    inRouter(<BookCard title="Salt & Static" authors="J. R. Whitlock" bookKey="b 7" />);
    fireEvent.click(screen.getByRole("link", { name: "Salt & Static" }));
    expect(screen.getByTestId("where").textContent).toBe("/book/b%207|/deals");
  });

  it("opens book details on the card's format when given one", () => {
    inRouter(<BookCard title="Salt & Static" authors="J. R. Whitlock" bookKey="b7" format="audiobook" linkFormat="audiobook" />);
    expect(screen.getByRole("link", { name: "Salt & Static" }).getAttribute("href")).toBe("/book/b7?format=audiobook");
  });

  it("calls onOpen and keeps footer controls separately clickable", () => {
    const onOpen = vi.fn();
    const onMute = vi.fn();
    inRouter(
      <BookCard
        title="Hollow Crown of Winter"
        authors="Callum Reyes"
        onOpen={onOpen}
        footer={
          <>
            <span>on Kindle</span>
            <button onClick={onMute}>Mute</button>
          </>
        }
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Hollow Crown of Winter" }));
    expect(onOpen).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole("button", { name: "Mute" }));
    expect(onMute).toHaveBeenCalledTimes(1);
    expect(onOpen).toHaveBeenCalledTimes(1);
  });

  it.each(["grid", "list"] as const)("renders the %s mode", (mode) => {
    inRouter(
      <BookCard
        mode={mode}
        fold="active"
        muted
        title="Notes from the Last Ferry"
        authors="Priya Raman"
        format="ebook"
        meta="On 2 of your lists"
        price={{ amount: "$5.95" }}
      />,
    );
    const card = screen.getByRole("article");
    expect(card.getAttribute("data-fold")).toBe("active");
    expect(screen.getByRole("heading", { name: "Notes from the Last Ferry" })).toBeTruthy();
    expect(screen.getByText("On 2 of your lists")).toBeTruthy();
    expect(screen.getByText("$5.95")).toBeTruthy();
    expect(screen.getByText("Ebook")).toBeTruthy();
  });

  it.each(["card", "grid", "list"] as const)("mutes the cover in %s mode only when the book is muted", (mode) => {
    const { container, rerender } = inRouter(
      <BookCard mode={mode} muted title="Notes from the Last Ferry" authors="Priya Raman" />,
    );
    expect(container.querySelector("[data-palette]")?.getAttribute("data-muted")).toBe("true");
    rerender(
      <MemoryRouter initialEntries={["/deals"]}>
        <BookCard mode={mode} title="Notes from the Last Ferry" authors="Priya Raman" />
      </MemoryRouter>,
    );
    expect(container.querySelector("[data-palette]")?.hasAttribute("data-muted")).toBe(false);
  });
});
