import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { useCallback, useEffect, useRef, useState } from "react";
import { MemoryRouter, useLocation, useNavigate, useSearchParams } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { BookCollection } from "./BookCollection";
import { clearCollectionCache } from "./collectionCache";
import type { PageRequest } from "./types";
import { useCollectionParams } from "./urlState";

interface Item {
  id: string;
  title: string;
}

const ALL: Item[] = Array.from({ length: 252 }, (_, i) => ({ id: `b${i + 1}`, title: `Book ${i + 1}` }));

function fetcher(all = ALL) {
  return vi.fn(async ({ offset, limit }: PageRequest) => ({
    items: all.slice(offset, offset + limit),
    total: all.length,
  }));
}

let lastSearch = "";
let navigateRef: ReturnType<typeof useNavigate> | null = null;
function Probe() {
  const { search } = useLocation();
  const navigate = useNavigate();
  useEffect(() => {
    lastSearch = search;
    navigateRef = navigate;
  });
  return null;
}

/** A screen-like harness: a filter written with setFilters, and one written directly (no page reset). */
function Harness({ fetchPage, mode }: { fetchPage: ReturnType<typeof fetcher>; mode: "paged" | "infinite" }) {
  const { setFilters } = useCollectionParams();
  const [, setSearchParams] = useSearchParams();
  return (
    <>
      <button onClick={() => setFilters({ format: "ebook" })}>filter via setFilters</button>
      <button
        onClick={() =>
          setSearchParams((p) => {
            const n = new URLSearchParams(p);
            n.set("sort", "title");
            return n;
          })
        }
      >
        sort directly
      </button>
      <BookCollection<Item>
        mode={mode}
        label="Books"
        fetchPage={fetchPage}
        getKey={(b) => b.id}
        renderItem={(b, m) => <span data-mode={m}>{b.title}</span>}
      />
      <Probe />
    </>
  );
}

function renderAt(url: string, mode: "paged" | "infinite" = "paged", fetchPage = fetcher()) {
  render(
    <MemoryRouter initialEntries={[url]}>
      <Harness fetchPage={fetchPage} mode={mode} />
    </MemoryRouter>,
  );
  return fetchPage;
}

afterEach(() => clearCollectionCache());

describe("BookCollection (paged, desktop)", () => {
  it("fetches the page in the URL and shows the range", async () => {
    const fetchPage = renderAt("/wishlist?page=2&size=24");
    expect(await screen.findByText("Book 25")).toBeTruthy();
    expect(fetchPage).toHaveBeenLastCalledWith({ offset: 24, limit: 24 });
    expect(screen.getAllByText("Showing 25–48 of 252").length).toBeGreaterThan(0);
    expect(screen.getByRole("button", { name: "Page 2" }).getAttribute("aria-current")).toBe("page");
    expect(screen.getByText("Book 25").getAttribute("data-mode")).toBe("grid");
  });

  it("writes page changes to the URL", async () => {
    const fetchPage = renderAt("/wishlist");
    await screen.findByText("Book 1");
    fireEvent.click(screen.getByRole("button", { name: "Next" }));
    expect(await screen.findByText("Book 49")).toBeTruthy();
    expect(lastSearch).toBe("?page=2");
    expect(fetchPage).toHaveBeenLastCalledWith({ offset: 48, limit: 48 });
    fireEvent.click(screen.getByRole("button", { name: "Page 6" }));
    expect(await screen.findByText("Book 252")).toBeTruthy();
    expect(lastSearch).toBe("?page=6");
    expect((screen.getByRole("button", { name: "Next" }) as HTMLButtonElement).disabled).toBe(true);
  });

  it("changes the page size and layout through the URL", async () => {
    renderAt("/wishlist?page=3");
    await screen.findByText("Book 97");
    fireEvent.click(screen.getByRole("radio", { name: "24" }));
    await waitFor(() => expect(lastSearch).toBe("?page=5&size=24"));
    expect(await screen.findByText("Book 97")).toBeTruthy();
    fireEvent.click(screen.getByRole("radio", { name: "List view" }));
    await waitFor(() => expect(lastSearch).toContain("view=list"));
    expect(screen.getByText("Book 97").getAttribute("data-mode")).toBe("list");
  });

  it("resets to page 1 when a filter changes through setFilters", async () => {
    renderAt("/wishlist?page=4");
    await screen.findByText("Book 145");
    fireEvent.click(screen.getByText("filter via setFilters"));
    await waitFor(() => expect(lastSearch).toBe("?format=ebook"));
    expect(await screen.findByText("Book 1")).toBeTruthy();
  });

  it("resets to page 1 when the sort changes some other way, but back/forward keeps the page", async () => {
    renderAt("/wishlist?page=4");
    await screen.findByText("Book 145");
    fireEvent.click(screen.getByText("sort directly"));
    await waitFor(() => expect(lastSearch).toBe("?sort=title"));
    act(() => navigateRef!(-1));
    await waitFor(() => expect(lastSearch).toBe("?page=4"));
    expect(await screen.findByText("Book 145")).toBeTruthy();
  });

  it("moves a page past the end back to the last page", async () => {
    renderAt("/wishlist?page=40");
    await waitFor(() => expect(lastSearch).toBe("?page=6"));
    expect(await screen.findByText("Book 252")).toBeTruthy();
  });

  it("shows the empty and error slots", async () => {
    renderAt("/x", "paged", fetcher([]));
    expect(await screen.findByText("Nothing here yet.")).toBeTruthy();
  });

  it("retries after an error", async () => {
    let fail = true;
    const fetchPage = vi.fn(async ({ offset, limit }: PageRequest) => {
      if (fail) throw new Error("offline");
      return { items: ALL.slice(offset, offset + limit), total: ALL.length };
    });
    render(
      <MemoryRouter initialEntries={["/x"]}>
        <BookCollection<Item>
          mode="paged"
          label="Books"
          fetchPage={fetchPage}
          getKey={(b) => b.id}
          renderItem={(b) => b.title}
          error={(retry) => (
            <button
              onClick={() => {
                fail = false;
                retry();
              }}
            >
              Retry now
            </button>
          )}
        />
      </MemoryRouter>,
    );
    fireEvent.click(await screen.findByText("Retry now"));
    expect(await screen.findByText("Book 1")).toBeTruthy();
  });
});

describe("BookCollection (infinite, phone)", () => {
  it("renders cards from the first page and reports the total", async () => {
    const onTotal = vi.fn();
    const fetchPage = fetcher();
    render(
      <MemoryRouter initialEntries={["/wishlist"]}>
        <BookCollection<Item>
          mode="infinite"
          label="Books"
          fetchPage={fetchPage}
          getKey={(b) => b.id}
          renderItem={(b, m) => <span data-mode={m}>{b.title}</span>}
          onTotal={onTotal}
        />
      </MemoryRouter>,
    );
    const list = await screen.findByRole("list", { name: "Books" });
    expect(within(list).getByText("Book 1").getAttribute("data-mode")).toBe("card");
    expect(fetchPage).toHaveBeenCalledWith({ offset: 0, limit: 48 });
    expect(onTotal).toHaveBeenCalledWith(252);
  });

  it("starts a fresh list when the filters change", async () => {
    const fetchPage = renderAt("/wishlist", "infinite");
    await screen.findByRole("list", { name: "Books" });
    fetchPage.mockClear();
    fireEvent.click(screen.getByText("filter via setFilters"));
    await waitFor(() => expect(fetchPage).toHaveBeenCalledWith({ offset: 0, limit: 48 }));
  });

  it("shows the empty slot", async () => {
    renderAt("/x", "infinite", fetcher([]));
    expect(await screen.findByText("Nothing here yet.")).toBeTruthy();
  });
});

describe("BookCollection (infinite) scroll restoration", () => {
  function Screen({ fetchPage }: { fetchPage: ReturnType<typeof fetcher> }) {
    return (
      <BookCollection<Item>
        mode="infinite"
        label="Books"
        fetchPage={fetchPage}
        getKey={(b) => b.id}
        renderItem={(b) => b.title}
      />
    );
  }

  function App({ fetchPage }: { fetchPage: ReturnType<typeof fetcher> }) {
    const { pathname } = useLocation();
    return (
      <>
        {pathname === "/wishlist" ? <Screen fetchPage={fetchPage} /> : <p>Details</p>}
        <Probe />
      </>
    );
  }

  it("reuses loaded items when coming back, and refetches on a fresh visit", async () => {
    const fetchPage = fetcher();
    render(
      <MemoryRouter initialEntries={["/wishlist"]}>
        <App fetchPage={fetchPage} />
      </MemoryRouter>,
    );
    await screen.findByRole("list", { name: "Books" });
    act(() => navigateRef!("/book/b1"));
    await screen.findByText("Details");
    fetchPage.mockClear();
    act(() => navigateRef!(-1));
    expect(await screen.findByRole("list", { name: "Books" })).toBeTruthy();
    expect(fetchPage).not.toHaveBeenCalledWith({ offset: 0, limit: 48 });
    act(() => navigateRef!("/book/b2"));
    await screen.findByText("Details");
    act(() => navigateRef!("/wishlist"));
    await waitFor(() => expect(fetchPage).toHaveBeenCalledWith({ offset: 0, limit: 48 }));
  });
});

describe("BookCollection fix round 1", () => {
  it("does not fetch the stale page when a filter changes without setFilters", async () => {
    const fetchPage = renderAt("/wishlist?page=4");
    await screen.findByText("Book 145");
    fetchPage.mockClear();
    fireEvent.click(screen.getByText("sort directly"));
    await waitFor(() => expect(lastSearch).toBe("?sort=title"));
    expect(await screen.findByText("Book 1")).toBeTruthy();
    expect(fetchPage.mock.calls.map((c) => c[0])).toEqual([{ offset: 0, limit: 48 }]);
  });

  it("shows the loading state, not an empty grid, while an out-of-range page is corrected", async () => {
    let release: (() => void) | null = null;
    const fetchPage = vi.fn(({ offset, limit }: PageRequest) => {
      const result = { items: ALL.slice(offset, offset + limit), total: ALL.length };
      if (offset >= ALL.length) return Promise.resolve(result);
      return new Promise<typeof result>((resolve) => {
        release = () => resolve(result);
      });
    });
    renderAt("/wishlist?page=40", "paged", fetchPage);
    await waitFor(() => expect(lastSearch).toBe("?page=6"));
    expect(screen.queryByRole("list", { name: "Books" })).toBeNull();
    expect(screen.getByRole("status", { name: "Loading books" })).toBeTruthy();
    expect(screen.queryByText(/Showing/)).toBeNull();
    act(() => release!());
    expect(await screen.findByText("Book 252")).toBeTruthy();
  });

  it("hides the toolbar on the empty state", async () => {
    renderAt("/x", "paged", fetcher([]));
    await screen.findByText("Nothing here yet.");
    expect(screen.queryByText("Showing 0 of 0")).toBeNull();
    expect(screen.queryByRole("group", { name: "Layout" })).toBeNull();
  });

  it("ends the phone list when a page comes back empty while the total promised more", async () => {
    const fetchPage = vi.fn(async ({ offset, limit }: PageRequest) => ({
      items: offset === 0 ? ALL.slice(0, limit) : [],
      total: ALL.length,
    }));
    renderAt("/wishlist", "infinite", fetchPage);
    await screen.findByRole("list", { name: "Books" });
    await waitFor(() => expect(fetchPage).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(screen.queryAllByRole("status", { name: "Loading more books" })).toHaveLength(0));
    expect(fetchPage).toHaveBeenCalledTimes(2);
  });

  it("snapshots the scroll position from before the route change, not the clamped one", async () => {
    let list: Element | null = null;
    const desc = Object.getOwnPropertyDescriptor(window, "scrollY");
    // Like a browser: once the tall list leaves the page, the document is short and scrollY is clamped to 0.
    Object.defineProperty(window, "scrollY", {
      configurable: true,
      get: () => (list?.isConnected ? 5000 : 0),
    });
    const scrollTo = vi.spyOn(window, "scrollTo");
    try {
      function App() {
        const { pathname } = useLocation();
        return (
          <>
            {pathname === "/wishlist" ? (
              <BookCollection<Item>
                mode="infinite"
                label="Books"
                fetchPage={fetcher()}
                getKey={(b) => b.id}
                renderItem={(b) => b.title}
              />
            ) : (
              <p>Details</p>
            )}
            <Probe />
          </>
        );
      }
      render(
        <MemoryRouter initialEntries={["/wishlist"]}>
          <App />
        </MemoryRouter>,
      );
      list = await screen.findByRole("list", { name: "Books" });
      act(() => {
        window.dispatchEvent(new Event("scroll"));
      });
      act(() => navigateRef!("/book/b1"));
      await screen.findByText("Details");
      scrollTo.mockClear();
      act(() => navigateRef!(-1));
      await screen.findByRole("list", { name: "Books" });
      expect(scrollTo).toHaveBeenCalledWith(0, 5000);
    } finally {
      scrollTo.mockRestore();
      if (desc) Object.defineProperty(window, "scrollY", desc);
    }
  });
});

describe("BookCollection revision (refresh in place)", () => {
  // A list unmounted by the previous test's cleanup leaves a snapshot behind, and MemoryRouter starts on POP.
  beforeEach(() => clearCollectionCache());
  /** Rows the "engine" serves; tests change them between revisions. */
  let rows: Item[] = [];
  const serve = () =>
    vi.fn(async ({ offset, limit }: PageRequest) => ({ items: rows.slice(offset, offset + limit), total: rows.length }));
  const named = (n: number, tag = "") => Array.from({ length: n }, (_, i) => ({ id: `b${i + 1}`, title: `Book ${i + 1}${tag}` }));

  function Live({
    fetchPage, mode, phonePageSize,
  }: { fetchPage: (r: PageRequest) => Promise<{ items: Item[]; total: number }>; mode: "paged" | "infinite"; phonePageSize?: number }) {
    const [revision, setRevision] = useState(0);
    const { setFilters } = useCollectionParams();
    return (
      <>
        <button onClick={() => setRevision((r) => r + 1)}>bump</button>
        <button onClick={() => setFilters({ format: "ebook" })}>filter via setFilters</button>
        <BookCollection<Item>
          mode={mode}
          phonePageSize={phonePageSize}
          revision={revision}
          label="Books"
          fetchPage={fetchPage}
          getKey={(b) => b.id}
          renderItem={(b) => <span>{b.title}</span>}
        />
        <Probe />
      </>
    );
  }

  function renderLive(url: string, mode: "paged" | "infinite", fetchPage: Parameters<typeof Live>[0]["fetchPage"], phonePageSize?: number) {
    return render(
      <MemoryRouter initialEntries={[url]}>
        <Live fetchPage={fetchPage} mode={mode} phonePageSize={phonePageSize} />
      </MemoryRouter>,
    );
  }

  it("desktop: keeps page 3 and the grid on screen (no skeleton, no dimming) while it refetches", async () => {
    rows = named(252);
    let release: (() => void) | null = null;
    let hold = false;
    const fetchPage = vi.fn(({ offset, limit }: PageRequest) => {
      const result = { items: rows.slice(offset, offset + limit), total: rows.length };
      if (!hold) return Promise.resolve(result);
      return new Promise<typeof result>((resolve) => {
        release = () => resolve({ items: rows.slice(offset, offset + limit), total: rows.length });
      });
    });
    renderLive("/wishlist?page=3", "paged", fetchPage);
    expect(await screen.findByText("Book 97")).toBeTruthy();
    const list = screen.getByRole("list", { name: "Books" });
    fetchPage.mockClear();

    hold = true;
    rows = named(252, " (updated)");
    fireEvent.click(screen.getByText("bump"));
    await waitFor(() => expect(fetchPage).toHaveBeenCalledWith({ offset: 96, limit: 48 }));
    // While the refetch runs: the same list, not busy, no skeleton.
    expect(screen.getByRole("list", { name: "Books" })).toBe(list);
    expect(list.getAttribute("aria-busy")).toBeNull();
    expect(screen.queryByRole("status", { name: "Loading books" })).toBeNull();
    expect(screen.getByText("Book 97")).toBeTruthy();

    act(() => release!());
    expect(await screen.findByText("Book 97 (updated)")).toBeTruthy();
    expect(screen.getByRole("list", { name: "Books" })).toBe(list);
    expect(lastSearch).toBe("?page=3");
    expect(fetchPage).toHaveBeenCalledTimes(1);
  });

  it("desktop: clamps to the last page when the total shrinks below the current page", async () => {
    rows = named(252);
    const fetchPage = serve();
    renderLive("/wishlist?page=5", "paged", fetchPage);
    expect(await screen.findByText("Book 193")).toBeTruthy();
    rows = named(100);
    fireEvent.click(screen.getByText("bump"));
    await waitFor(() => expect(lastSearch).toBe("?page=3"));
    expect(await screen.findByText("Book 97")).toBeTruthy();
    expect(screen.queryByText("Book 193")).toBeNull();
  });

  it("desktop: a filter change after a refresh still goes back to page 1", async () => {
    rows = named(252);
    const fetchPage = serve();
    renderLive("/wishlist?page=3", "paged", fetchPage);
    await screen.findByText("Book 97");
    fireEvent.click(screen.getByText("bump"));
    await waitFor(() => expect(fetchPage).toHaveBeenCalledTimes(2));
    fireEvent.click(screen.getByText("filter via setFilters"));
    await waitFor(() => expect(lastSearch).toBe("?format=ebook"));
    expect(await screen.findByText("Book 1")).toBeTruthy();
  });

  it("phone: keeps the loaded pages, the list element and the scroll position", async () => {
    rows = named(252);
    const fetchPage = serve();
    const desc = Object.getOwnPropertyDescriptor(window, "scrollY");
    const scrollTo = vi.spyOn(window, "scrollTo").mockImplementation(() => {});
    try {
      renderLive("/wishlist", "infinite", fetchPage);
      const list = await screen.findByRole("list", { name: "Books" });
      await waitFor(() => expect(fetchPage).toHaveBeenCalledWith({ offset: 48, limit: 48 }));
      await waitFor(() => expect(screen.queryAllByRole("status", { name: "Loading more books" })).toHaveLength(0));
      const loaded = Math.max(...fetchPage.mock.calls.map(([r]) => r.offset + r.limit));
      // The reader has scrolled down the list.
      Object.defineProperty(window, "scrollY", { configurable: true, get: () => 4200 });
      fetchPage.mockClear();
      scrollTo.mockClear();

      rows = named(252, " (updated)");
      fireEvent.click(screen.getByText("bump"));
      expect(await screen.findByText("Book 1 (updated)")).toBeTruthy();
      await waitFor(() => expect(screen.queryByText("Book 2")).toBeNull());

      // Re-read exactly what was loaded, in windows the engine accepts, without restarting from the first page.
      const calls = fetchPage.mock.calls.map(([r]) => r);
      expect(calls.every((r) => r.limit <= 500)).toBe(true);
      const covered = new Set<number>();
      for (const r of calls) for (let i = r.offset; i < r.offset + r.limit; i++) covered.add(i);
      expect(covered.size).toBe(Math.min(loaded, 252));
      expect(screen.getByRole("list", { name: "Books" })).toBe(list);
      expect(screen.queryByRole("status", { name: "Loading books" })).toBeNull();
      expect(scrollTo).not.toHaveBeenCalled();
    } finally {
      scrollTo.mockRestore();
      if (desc) Object.defineProperty(window, "scrollY", desc);
    }
  });

  it("phone: keeps the first visible row in place when rows arrive above it, but not at the top", async () => {
    rows = named(252);
    const fetchPage = serve();
    const desc = Object.getOwnPropertyDescriptor(window, "scrollY");
    let y = 0;
    Object.defineProperty(window, "scrollY", { configurable: true, get: () => y });
    const scrollTo = vi.spyOn(window, "scrollTo").mockImplementation(() => {});
    try {
      renderLive("/wishlist", "infinite", fetchPage);
      await screen.findByRole("list", { name: "Books" });
      await waitFor(() => expect(screen.queryAllByRole("status", { name: "Loading more books" })).toHaveLength(0));

      // At the top: new books show up above, nothing scrolls.
      scrollTo.mockClear();
      rows = [{ id: "n1", title: "New 1" }, ...rows];
      fireEvent.click(screen.getByText("bump"));
      expect(await screen.findByText("New 1")).toBeTruthy();
      expect(scrollTo).not.toHaveBeenCalled();

      // Deep in the list: two books arrive above, the view follows the row it was on.
      y = 3000;
      act(() => {
        window.dispatchEvent(new Event("scroll"));
      });
      scrollTo.mockClear();
      rows = [{ id: "n2", title: "New 2" }, { id: "n3", title: "New 3" }, ...rows];
      fireEvent.click(screen.getByText("bump"));
      await waitFor(() => expect(scrollTo).toHaveBeenCalled());
      const [x, to] = scrollTo.mock.calls[0] as unknown as [number, number];
      expect(x).toBe(0);
      expect(to).toBeGreaterThan(3000);
    } finally {
      scrollTo.mockRestore();
      if (desc) Object.defineProperty(window, "scrollY", desc);
    }
  });

  it("phone: refreshes an empty list into a filled one", async () => {
    rows = [];
    const fetchPage = serve();
    renderLive("/wishlist", "infinite", fetchPage);
    expect(await screen.findByText("Nothing here yet.")).toBeTruthy();
    rows = named(3);
    fireEvent.click(screen.getByText("bump"));
    expect(await screen.findByText("Book 3")).toBeTruthy();
  });

  it("desktop: refreshes an empty page into a filled one", async () => {
    rows = [];
    const fetchPage = serve();
    renderLive("/wishlist", "paged", fetchPage);
    expect(await screen.findByText("Nothing here yet.")).toBeTruthy();
    rows = named(3);
    fireEvent.click(screen.getByText("bump"));
    expect(await screen.findByText("Book 3")).toBeTruthy();
  });

  it("phone: a filter change starts again at the top", async () => {
    rows = named(252);
    const fetchPage = serve();
    const rect = vi.spyOn(HTMLElement.prototype, "getBoundingClientRect");
    const scrollTo = vi.spyOn(window, "scrollTo").mockImplementation(() => {});
    try {
      renderLive("/wishlist", "infinite", fetchPage);
      await screen.findByRole("list", { name: "Books" });
      // The reader is deep in the list: its top is far above the viewport.
      rect.mockReturnValue({ top: -3000, bottom: 0, left: 0, right: 0, width: 0, height: 0, x: 0, y: -3000, toJSON() {} });
      scrollTo.mockClear();
      fireEvent.click(screen.getByText("filter via setFilters"));
      await waitFor(() => expect(lastSearch).toBe("?format=ebook"));
      expect(scrollTo).toHaveBeenCalledWith(0, 0);
    } finally {
      rect.mockRestore();
      scrollTo.mockRestore();
    }
  });

  /** A fetchPage whose answers the test hands out (or answers at once from `rows` while `auto` is on). */
  function controlled() {
    const held: { req: PageRequest; resolve: (r: { items: Item[]; total: number }) => void; reject: (e: unknown) => void }[] = [];
    const state = { auto: true };
    const fetchPage = vi.fn((req: PageRequest) => {
      if (state.auto) return Promise.resolve({ items: rows.slice(req.offset, req.offset + req.limit), total: rows.length });
      return new Promise<{ items: Item[]; total: number }>((resolve, reject) => held.push({ req, resolve, reject }));
    });
    const answer = (i: number, data: Item[]) =>
      act(async () => held[i].resolve({ items: data.slice(held[i].req.offset, held[i].req.offset + held[i].req.limit), total: data.length }));
    return { fetchPage, held, state, answer };
  }

  it("desktop: a late refresh answer never replaces a newer one", async () => {
    rows = named(60);
    const c = controlled();
    renderLive("/wishlist?page=2&size=24", "paged", c.fetchPage);
    expect(await screen.findByText("Book 25")).toBeTruthy();
    c.state.auto = false;
    fireEvent.click(screen.getByText("bump"));
    await waitFor(() => expect(c.held).toHaveLength(1));
    fireEvent.click(screen.getByText("bump"));
    await waitFor(() => expect(c.held).toHaveLength(2));
    await c.answer(1, named(60, " (B)"));
    expect(await screen.findByText("Book 25 (B)")).toBeTruthy();
    await c.answer(0, named(60, " (A)"));
    await act(async () => {});
    expect(screen.getByText("Book 25 (B)")).toBeTruthy();
    expect(screen.queryByText("Book 25 (A)")).toBeNull();
  });

  it("desktop: a late error from an older fetch never replaces a newer page", async () => {
    rows = named(60);
    const c = controlled();
    c.state.auto = false;
    renderLive("/wishlist", "paged", c.fetchPage);
    await waitFor(() => expect(c.held).toHaveLength(1));
    fireEvent.click(screen.getByText("bump"));
    await waitFor(() => expect(c.held).toHaveLength(2));
    await c.answer(1, named(60, " (new)"));
    expect(await screen.findByText("Book 1 (new)")).toBeTruthy();
    await act(async () => c.held[0].reject(new Error("late")));
    expect(screen.queryByText("We couldn't load these books.")).toBeNull();
    expect(screen.getByText("Book 1 (new)")).toBeTruthy();
  });

  it("phone: a late refresh answer never replaces a newer one", async () => {
    rows = named(10);
    const c = controlled();
    renderLive("/wishlist", "infinite", c.fetchPage);
    expect(await screen.findByText("Book 10")).toBeTruthy();
    c.state.auto = false;
    fireEvent.click(screen.getByText("bump"));
    await waitFor(() => expect(c.held).toHaveLength(1));
    fireEvent.click(screen.getByText("bump"));
    await waitFor(() => expect(c.held).toHaveLength(2));
    await c.answer(1, named(10, " (B)"));
    expect(await screen.findByText("Book 1 (B)")).toBeTruthy();
    await c.answer(0, named(10, " (A)"));
    await act(async () => {});
    expect(screen.getByText("Book 1 (B)")).toBeTruthy();
    expect(screen.queryByText("Book 1 (A)")).toBeNull();
  });

  it("phone: a page load overtaken by a refresh is dropped (answer or error), and loading carries on after", async () => {
    rows = named(100);
    const c = controlled();
    c.state.auto = false;
    renderLive("/wishlist", "infinite", c.fetchPage);
    await waitFor(() => expect(c.held).toHaveLength(1));
    await c.answer(0, rows);
    await screen.findByText("Book 48");
    // The next page is on its way when the data changes.
    await waitFor(() => expect(c.held).toHaveLength(2));
    expect(c.held[1].req).toEqual({ offset: 48, limit: 48 });
    fireEvent.click(screen.getByText("bump"));
    await waitFor(() => expect(c.held).toHaveLength(3));
    rows = named(100, " (new)");
    await c.answer(2, rows);
    expect(await screen.findByText("Book 1 (new)")).toBeTruthy();
    // The overtaken page fails late: no error card, and the next page is asked for again.
    await act(async () => c.held[1].reject(new Error("late")));
    expect(screen.queryByText("We couldn't load more books.")).toBeNull();
    await waitFor(() => expect(c.held).toHaveLength(4));
    expect(c.held[3].req).toEqual({ offset: 48, limit: 48 });
    await c.answer(3, rows);
    expect(await screen.findByText("Book 49 (new)")).toBeTruthy();
    expect(screen.queryByText("Book 49")).toBeNull();
  });

  it("phone: a superseded refresh stops reading", async () => {
    rows = named(600);
    const c = controlled();
    renderLive("/wishlist", "infinite", c.fetchPage, 600);
    await screen.findByRole("list", { name: "Books" });
    await waitFor(() => expect(screen.queryAllByRole("status", { name: "Loading more books" })).toHaveLength(0));
    c.state.auto = false;
    fireEvent.click(screen.getByText("bump"));
    await waitFor(() => expect(c.held).toHaveLength(1));
    await c.answer(0, rows);
    await waitFor(() => expect(c.held).toHaveLength(2));
    // This refresh still has rows left to read after its second window.
    const read = new Set<number>();
    for (const h of c.held) for (let i = h.req.offset; i < h.req.offset + h.req.limit; i++) read.add(i);
    expect(read.size).toBeLessThan(600);
    // A newer refresh starts; the older one's window answers: it reads nothing more.
    fireEvent.click(screen.getByText("bump"));
    await waitFor(() => expect(c.held).toHaveLength(3));
    await c.answer(1, rows);
    await act(async () => {});
    expect(c.held).toHaveLength(3);
  });

  it("phone: a refresh during the very first load reads the first page again", async () => {
    rows = named(5);
    const c = controlled();
    c.state.auto = false;
    renderLive("/wishlist", "infinite", c.fetchPage);
    await waitFor(() => expect(c.held).toHaveLength(1));
    fireEvent.click(screen.getByText("bump"));
    rows = named(5, " (new)");
    await c.answer(0, named(5));
    await waitFor(() => expect(c.held).toHaveLength(2));
    expect(c.held[1].req).toEqual({ offset: 0, limit: 48 });
    await c.answer(1, rows);
    expect(await screen.findByText("Book 1 (new)")).toBeTruthy();
  });

  it("phone: going back to the top happens once per query change, not on a later remount", async () => {
    rows = named(252);
    const fetchPage = serve();
    function Switch() {
      const [mode, setMode] = useState<"paged" | "infinite">("infinite");
      const { setFilters } = useCollectionParams();
      return (
        <>
          <button onClick={() => setFilters({ format: "ebook" })}>filter via setFilters</button>
          <button onClick={() => setMode((m) => (m === "paged" ? "infinite" : "paged"))}>switch</button>
          <BookCollection<Item> mode={mode} label="Books" fetchPage={fetchPage} getKey={(b) => b.id} renderItem={(b) => b.title} />
          <Probe />
        </>
      );
    }
    const rect = vi.spyOn(HTMLElement.prototype, "getBoundingClientRect");
    const scrollTo = vi.spyOn(window, "scrollTo").mockImplementation(() => {});
    try {
      render(
        <MemoryRouter initialEntries={["/wishlist"]}>
          <Switch />
        </MemoryRouter>,
      );
      await screen.findByRole("list", { name: "Books" });
      rect.mockReturnValue({ top: -3000, bottom: 0, left: 0, right: 0, width: 0, height: 0, x: 0, y: -3000, toJSON() {} });
      fireEvent.click(screen.getByText("filter via setFilters"));
      await waitFor(() => expect(scrollTo).toHaveBeenCalledWith(0, 0));
      fireEvent.click(screen.getByText("switch"));
      await screen.findByText("Book 1");
      scrollTo.mockClear();
      fireEvent.click(screen.getByText("switch"));
      await screen.findByRole("list", { name: "Books" });
      expect(scrollTo).not.toHaveBeenCalledWith(0, 0);
    } finally {
      rect.mockRestore();
      scrollTo.mockRestore();
    }
  });

  it.each(["paged", "infinite"] as const)(
    "%s: the first fetch after a filter change uses the new filters, even through a parent's ref",
    async (mode) => {
      rows = named(252);
      const seen: string[] = [];
      function Screen() {
        const [params] = useSearchParams();
        const format = params.get("format") ?? "any";
        // The pattern Lane 3 hit: a stable fetchPage reading filters from a ref a parent effect keeps current.
        const ref = useRef(format);
        useEffect(() => {
          ref.current = format;
        });
        const fetchPage = useCallback(async ({ offset, limit }: PageRequest) => {
          seen.push(ref.current);
          return { items: rows.slice(offset, offset + limit), total: rows.length };
        }, []);
        return <Live fetchPage={fetchPage} mode={mode} />;
      }
      render(
        <MemoryRouter initialEntries={["/wishlist?page=2"]}>
          <Screen />
        </MemoryRouter>,
      );
      await screen.findByRole("list", { name: "Books" });
      seen.length = 0;
      fireEvent.click(screen.getByText("filter via setFilters"));
      await waitFor(() => expect(seen.length).toBeGreaterThan(0));
      expect(seen[0]).toBe("ebook");
      expect(seen.every((f) => f === "ebook")).toBe(true);
    },
  );
});
