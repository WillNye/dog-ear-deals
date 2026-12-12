import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { useEffect } from "react";
import { MemoryRouter, useLocation, useNavigate, useSearchParams } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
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
