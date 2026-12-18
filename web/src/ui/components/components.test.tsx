import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { useState } from "react";
import { describe, expect, it, vi } from "vitest";
import {
  Badge,
  BrandMark,
  Button,
  Card,
  CheckCard,
  Chip,
  Cover,
  coverPaletteIndex,
  DueDateCard,
  EmptyState,
  ErrorCard,
  FilterMenu,
  Fold,
  FormatChip,
  LinkButton,
  Perforation,
  ProgressBar,
  RunPill,
  runStatusLabel,
  SearchField,
  Segmented,
  Sheet,
  Skeleton,
  Stamp,
  Stepper,
  Switch,
  ToastProvider,
  useToast,
  Wordmark,
} from ".";

describe("Fold", () => {
  it("sets the fold size and flap colour, with an optional shadow wrapper", () => {
    const { container } = render(
      <Fold size={18} flapColor="var(--accent)" shadow data-testid="f">
        x
      </Fold>,
    );
    const el = screen.getByTestId("f");
    expect(el.style.getPropertyValue("--fold-size")).toBe("18px");
    expect(el.style.getPropertyValue("--fc")).toBe("var(--accent)");
    expect(container.firstElementChild).not.toBe(el);
  });
});

describe("Button", () => {
  it("renders variants and handles clicks", () => {
    const onClick = vi.fn();
    render(
      <Button variant="primary" onClick={onClick}>
        Check for deals
      </Button>,
    );
    const b = screen.getByRole("button", { name: "Check for deals" });
    expect(b.getAttribute("type")).toBe("button");
    expect(b.getAttribute("data-variant")).toBe("primary");
    fireEvent.click(b);
    expect(onClick).toHaveBeenCalled();
  });

  it("renders external links safely", () => {
    render(<LinkButton href="https://example.com">View deal</LinkButton>);
    const a = screen.getByRole("link", { name: "View deal" });
    expect(a.getAttribute("target")).toBe("_blank");
    expect(a.getAttribute("rel")).toBe("noopener noreferrer");
  });
});

describe("Card", () => {
  it("marks its flap and wraps for the shadow", () => {
    render(
      <Card flap="new" as="article">
        A deal
      </Card>,
    );
    const card = screen.getByRole("article");
    expect(card.getAttribute("data-flap")).toBe("new");
    expect(card.parentElement?.tagName).toBe("DIV");
  });
});

describe("chips, badges and stamps", () => {
  it("labels formats", () => {
    render(
      <>
        <FormatChip format="audiobook" />
        <FormatChip format="ebook" />
      </>,
    );
    expect(screen.getByText("Audiobook")).toBeTruthy();
    expect(screen.getByText("Ebook")).toBeTruthy();
  });

  it("renders tags and counts", () => {
    render(
      <>
        <Badge kind="new" />
        <Badge kind="lowest" />
        <Badge kind="justNow" />
        <Badge kind="count" count={8} label="8 deals" />
      </>,
    );
    expect(screen.getByText("New")).toBeTruthy();
    expect(screen.getByText("Lowest ever")).toBeTruthy();
    expect(screen.getByText("Just now")).toBeTruthy();
    expect(screen.getByLabelText("8 deals").textContent).toBe("8");
  });

  it("renders every stamp preset", () => {
    render(
      <>
        <Stamp kind="discount">72% off</Stamp>
        <Stamp kind="best" />
        <Stamp kind="connected" />
        <Stamp kind="found" />
        <Stamp kind="imported" date="2 Dec 2026" />
      </>,
    );
    for (const t of ["72% off", "Best", "Connected", "Found", "Imported", "2 Dec 2026"]) {
      expect(screen.getByText(t, { exact: false })).toBeTruthy();
    }
  });

  it("toggles a chip's pressed state", () => {
    render(<Chip selected>Muted</Chip>);
    expect(screen.getByRole("button", { name: "Muted" }).getAttribute("aria-pressed")).toBe("true");
  });
});

describe("library touches", () => {
  it("renders the due-date card and a decorative perforation", () => {
    const { container } = render(
      <>
        <DueDateCard heading="Best at" lines={[{ text: "Libro.fm" }, { text: "ends 13 Dec", hot: true }]} />
        <Perforation />
        <Perforation variant="stub" />
      </>,
    );
    expect(screen.getByText("Best at")).toBeTruthy();
    expect(screen.getByText("ends 13 Dec")).toBeTruthy();
    expect(container.querySelectorAll('[aria-hidden="true"]').length).toBe(2);
  });
});

describe("RunPill", () => {
  it("labels each state", () => {
    expect(runStatusLabel({ kind: "ready" })).toBe("Ready to check");
    expect(runStatusLabel({ kind: "checking", done: 3, total: 6 })).toBe("Checking… 3 of 6 retailers");
    expect(runStatusLabel({ kind: "next", in: "3h 12m" })).toBe("Next check in 3h 12m");
    expect(runStatusLabel({ kind: "paused" })).toBe("Checks paused");
  });

  it("is a button only when it can open the panel", () => {
    const onClick = vi.fn();
    const { rerender } = render(<RunPill status={{ kind: "ready" }} />);
    expect(screen.queryByRole("button")).toBeNull();
    expect(screen.getByRole("status").textContent).toContain("Ready to check");
    rerender(<RunPill status={{ kind: "checking", done: 1, total: 4 }} onClick={onClick} />);
    fireEvent.click(screen.getByRole("button", { name: /Checking… 1 of 4/ }));
    expect(onClick).toHaveBeenCalled();
  });

  it("can drop the words around the count on a phone, keeping the full name", () => {
    render(<RunPill status={{ kind: "checking", done: 2, total: 6 }} onClick={() => {}} compact />);
    const pill = screen.getByRole("button", { name: "Checking… 2 of 6 retailers" });
    expect(pill.getAttribute("title")).toBe("Checking… 2 of 6 retailers");
    // The words are in their own spans, which the compact pill hides on narrow screens.
    const words = [...pill.querySelectorAll("[data-long]")].map((s) => s.textContent);
    expect(words).toEqual(["Checking… ", " retailers"]);
    expect(pill.textContent).toBe("Checking… 2 of 6 retailers");
  });
});

describe("form controls", () => {
  it("Switch has a label and toggles", () => {
    function S() {
      const [on, setOn] = useState(false);
      return <Switch checked={on} onCheckedChange={setOn} label="Muted only" />;
    }
    render(<S />);
    const sw = screen.getByRole("switch", { name: "Muted only" });
    expect(sw.getAttribute("aria-checked")).toBe("false");
    fireEvent.click(sw);
    expect(sw.getAttribute("aria-checked")).toBe("true");
  });

  it("Segmented keeps one option selected", () => {
    const onChange = vi.fn();
    render(
      <Segmented
        label="Show deals"
        value="all"
        onValueChange={onChange}
        options={[
          { value: "new", label: "New in last check", count: 4 },
          { value: "all", label: "All active", count: 8 },
        ]}
      />,
    );
    fireEvent.click(screen.getByRole("radio", { name: /New in last check/ }));
    expect(onChange).toHaveBeenCalledWith("new");
    onChange.mockClear();
    fireEvent.click(screen.getByRole("radio", { name: /All active/ }));
    expect(onChange).not.toHaveBeenCalled();
  });

  it("Segmented formats counts with thousands separators", () => {
    render(
      <Segmented
        label="Store"
        value="all"
        onValueChange={() => {}}
        options={[
          { value: "all", label: "All", count: 1675 },
          { value: "audible", label: "Audible", count: 1240 },
          { value: "kobo", label: "Kobo", count: 37 },
        ]}
      />,
    );
    expect(screen.getByRole("radio", { name: /All/ }).textContent).toBe("All1,675");
    expect(screen.getByRole("radio", { name: /Audible/ }).textContent).toBe("Audible1,240");
    expect(screen.getByRole("radio", { name: /Kobo/ }).textContent).toBe("Kobo37");
  });

  it("Stepper steps within bounds", () => {
    function S() {
      const [v, setV] = useState(90);
      return <Stepper label="Minimum discount" value={v} onValueChange={setV} min={0} max={95} step={5} format={(n) => `${n}%`} />;
    }
    render(<S />);
    const plus = screen.getByRole("button", { name: "Increase Minimum discount" }) as HTMLButtonElement;
    fireEvent.click(plus);
    expect(screen.getByText("95%")).toBeTruthy();
    expect(plus.disabled).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "Decrease Minimum discount" }));
    expect(screen.getByText("90%")).toBeTruthy();
  });

  it("ProgressBar reports its value", () => {
    render(<ProgressBar label="Importing" value={0.62} />);
    expect(screen.getByRole("progressbar", { name: "Importing" }).getAttribute("aria-valuenow")).toBe("62");
  });

  it("SearchField clears with the button and with Esc", () => {
    const onChange = vi.fn();
    const { rerender } = render(<SearchField value="salt" onValueChange={onChange} />);
    fireEvent.click(screen.getByRole("button", { name: "Clear search" }));
    expect(onChange).toHaveBeenLastCalledWith("");
    rerender(<SearchField value="kobo" onValueChange={onChange} />);
    fireEvent.keyDown(screen.getByRole("searchbox"), { key: "Escape" });
    expect(onChange).toHaveBeenLastCalledWith("");
  });

  it("CheckCard toggles and exposes its state", () => {
    function S() {
      const [on, setOn] = useState(false);
      return <CheckCard checked={on} onCheckedChange={setOn} title="Audible" description="Wishlist" />;
    }
    render(<S />);
    const card = screen.getByRole("checkbox", { name: /Audible/ });
    fireEvent.click(card);
    expect(card.getAttribute("aria-checked")).toBe("true");
  });

  it("FilterMenu opens and picks an option", async () => {
    const onChange = vi.fn();
    render(
      <FilterMenu
        label="Format"
        value=""
        onValueChange={onChange}
        options={[
          { value: "", label: "Any format" },
          { value: "ebook", label: "Ebook" },
        ]}
      />,
    );
    const trigger = screen.getByRole("button", { name: /Format/ });
    trigger.focus();
    fireEvent.keyDown(trigger, { key: "Enter" });
    fireEvent.click(await screen.findByRole("menuitemradio", { name: /Ebook/ }));
    expect(onChange).toHaveBeenCalledWith("ebook");
  });
  it("FilterMenu formats option counts with thousands separators", async () => {
    render(
      <FilterMenu
        label="Source"
        value="all"
        onValueChange={() => {}}
        options={[
          { value: "all", label: "All sources", count: 12500 },
          { value: "x", label: "Goodreads", count: 87 },
        ]}
      />,
    );
    const trigger = screen.getByRole("button", { name: /Source/ });
    trigger.focus();
    fireEvent.keyDown(trigger, { key: "Enter" });
    expect((await screen.findByRole("menuitemradio", { name: /All sources/ })).textContent).toContain("12,500");
  });
});

const cleanupSheets = () => cleanup();

describe("Sheet", () => {
  it("opens as a named dialog and closes on Esc", async () => {
    function S() {
      const [open, setOpen] = useState(false);
      return (
        <Sheet open={open} onOpenChange={setOpen} title="Deal details" trigger={<Button>Open</Button>}>
          Body
        </Sheet>
      );
    }
    render(<S />);
    fireEvent.click(screen.getByRole("button", { name: "Open" }));
    const dialog = await screen.findByRole("dialog", { name: "Deal details" });
    expect(dialog.textContent).toContain("Body");
    fireEvent.keyDown(dialog, { key: "Escape" });
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("returns focus to what opened it when there is no trigger", async () => {
    function S() {
      const [open, setOpen] = useState(false);
      return (
        <>
          <Button onClick={() => setOpen(true)}>Remove</Button>
          <Sheet open={open} onOpenChange={setOpen} title="Remove this list">
            Body
          </Sheet>
        </>
      );
    }
    render(<S />);
    const opener = screen.getByRole("button", { name: "Remove" });
    opener.focus();
    fireEvent.click(opener);
    const dialog = await screen.findByRole("dialog", { name: "Remove this list" });
    await vi.waitFor(() => expect(dialog.contains(document.activeElement)).toBe(true));
    fireEvent.keyDown(dialog, { key: "Escape" });
    await vi.waitFor(() => expect(document.activeElement).toBe(opener));
  });

  it("returns focus when it unmounts open, like a route sheet", async () => {
    function S() {
      const [shown, setShown] = useState(false);
      return (
        <>
          <a href="#book" onClick={(e) => (e.preventDefault(), setShown(true))}>
            Open the book
          </a>
          {shown && (
            <Sheet open onOpenChange={(o) => !o && setShown(false)} title="Book details" hideTitle>
              Body
            </Sheet>
          )}
        </>
      );
    }
    render(<S />);
    const link = screen.getByRole("link", { name: "Open the book" });
    link.focus();
    fireEvent.click(link);
    const dialog = await screen.findByRole("dialog", { name: "Book details" });
    fireEvent.keyDown(dialog, { key: "Escape" });
    await vi.waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await vi.waitFor(() => expect(document.activeElement).toBe(link));
  });

  it("floats the close button when there's no visible title or description", async () => {
    render(
      <Sheet open onOpenChange={() => {}} title="Book details" hideTitle>
        Body
      </Sheet>,
    );
    const close = await screen.findByRole("button", { name: "Close" });
    expect(close.parentElement!.className).toMatch(/headerFloat/);
    cleanupSheets();
    render(
      <Sheet open onOpenChange={() => {}} title="Remove this list">
        Body
      </Sheet>,
    );
    expect((await screen.findByRole("button", { name: "Close" })).parentElement!.className).not.toMatch(/headerFloat/);
  });

  it("lets a toast's action be used without closing the sheet", async () => {
    const undo = vi.fn();
    function S() {
      const toast = useToast();
      const [open, setOpen] = useState(true);
      return (
        <Sheet open={open} onOpenChange={setOpen} title="Book details">
          <Button onClick={() => toast.show({ message: "Stopped watching", action: { label: "Undo", onAction: undo } })}>Mute</Button>
        </Sheet>
      );
    }
    render(
      <ToastProvider>
        <S />
      </ToastProvider>,
    );
    fireEvent.click(await screen.findByRole("button", { name: "Mute" }));
    const action = await screen.findByRole("button", { name: "Undo" });
    fireEvent.pointerDown(action);
    fireEvent.click(action);
    expect(undo).toHaveBeenCalled();
    expect(screen.getByRole("dialog", { name: "Book details" })).toBeTruthy();
  });
});

describe("Cover", () => {
  it("picks a deterministic palette from the title", () => {
    expect(coverPaletteIndex("The Quiet Orchard")).toBe(coverPaletteIndex("  the quiet orchard "));
    const seen = new Set(Array.from({ length: 40 }, (_, i) => coverPaletteIndex(`Book ${i}`)));
    expect(seen.size).toBeGreaterThan(4);
    const { container } = render(<Cover title="Salt & Static" author="J. R. Whitlock" />);
    expect(container.textContent).toContain("Salt & Static");
    expect(container.firstElementChild?.getAttribute("data-palette")).toBe(String(coverPaletteIndex("Salt & Static")));
  });

  it("uses the image, falling back when it fails", () => {
    const { container } = render(<Cover title="X" imageUrl="https://img.example/x.jpg" alt="Cover of X" />);
    const img = container.querySelector("img")!;
    expect(screen.getByRole("img", { name: "Cover of X" })).toBeTruthy();
    fireEvent.error(img);
    expect(container.querySelector("img")).toBeNull();
    expect(container.textContent).toContain("X");
  });
});

describe("states", () => {
  it("Skeleton announces loading", () => {
    render(<Skeleton count={2} label="Loading deals" />);
    expect(screen.getByRole("status", { name: "Loading deals" })).toBeTruthy();
  });

  it("EmptyState shows the title, copy and actions", () => {
    render(
      <EmptyState title="Your TBR is playing hard to get." actions={<Button>Add books</Button>}>
        None on sale today.
      </EmptyState>,
    );
    expect(screen.getByRole("heading", { name: "Your TBR is playing hard to get." })).toBeTruthy();
    expect(screen.getByText("None on sale today.")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Add books" })).toBeTruthy();
  });

  it("ErrorCard is an alert", () => {
    render(<ErrorCard title="Kobo didn't answer this time.">Retrying soon.</ErrorCard>);
    expect(screen.getByRole("alert").textContent).toContain("Kobo didn't answer");
  });
});

describe("Toast", () => {
  it("shows a toast with an action and dismisses it", () => {
    vi.useFakeTimers();
    const onUndo = vi.fn();
    function Trigger() {
      const toast = useToast();
      return <Button onClick={() => toast.show({ message: "Removed", action: { label: "Undo", onAction: onUndo } })}>Go</Button>;
    }
    render(
      <ToastProvider>
        <Trigger />
      </ToastProvider>,
    );
    fireEvent.click(screen.getByRole("button", { name: "Go" }));
    expect(screen.getByText("Removed")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Undo" }));
    expect(onUndo).toHaveBeenCalled();
    expect(screen.queryByText("Removed")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Go" }));
    act(() => vi.advanceTimersByTime(5100));
    expect(screen.queryByText("Removed")).toBeNull();
    vi.useRealTimers();
  });

  it("keeps a pinned toast however many come after it, until it is dismissed", () => {
    let toast!: ReturnType<typeof useToast>;
    function Grab() {
      toast = useToast();
      return null;
    }
    render(
      <ToastProvider>
        <Grab />
      </ToastProvider>,
    );
    act(() => toast.show({ message: "Pinned notice", tone: "warn", duration: 0, pinned: true, action: { label: "Got it", onAction: () => {} } }));
    act(() => {
      for (let i = 1; i <= 5; i++) toast.show({ message: `Later ${i}` });
    });
    expect(screen.getByText("Pinned notice")).toBeTruthy();
    // Unpinned toasts still keep to three on screen.
    expect(screen.queryByText("Later 2")).toBeNull();
    expect(screen.getByText("Later 5")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Got it" }));
    expect(screen.queryByText("Pinned notice")).toBeNull();
    cleanup();
  });

  it("useToast throws outside the provider", () => {
    function Bad() {
      useToast();
      return null;
    }
    vi.spyOn(console, "error").mockImplementation(() => {});
    expect(() => render(<Bad />)).toThrow(/ToastProvider/);
    vi.restoreAllMocks();
  });
});

describe("Brand", () => {
  it("renders the wordmark text with a decorative mark", () => {
    const { container } = render(
      <>
        <Wordmark />
        <BrandMark />
      </>,
    );
    expect(container.textContent).toContain("dog-ear deals");
    expect(container.querySelectorAll('svg[aria-hidden="true"]').length).toBe(2);
  });
});
