import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import styles from "./BookCollection.module.css";
import { Pagination } from "./Pagination";

describe("Pagination", () => {
  it("folds only the current page; the other page numbers keep a plain, focusable button", () => {
    render(<Pagination page={3} count={26} onPageChange={() => {}} />);
    const current = screen.getByRole("button", { name: "Page 3" });
    expect(current.getAttribute("aria-current")).toBe("page");
    expect(current.className).toContain(styles.pageCurrent);
    for (const n of ["1", "2", "4", "26"]) {
      const b = screen.getByRole("button", { name: `Page ${n}` });
      expect(b.className).toContain(styles.pageBtn);
      expect(b.className).not.toContain(styles.pageCurrent);
      expect(b.hasAttribute("aria-current")).toBe(false);
    }
  });
});
