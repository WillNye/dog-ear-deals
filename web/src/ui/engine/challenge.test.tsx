import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { TurnstileSheet } from "../shell/TurnstileSheet";
import { TurnstileChallenge } from "./challenge";

interface RenderOpts {
  sitekey: string;
  callback: (token: string) => void;
  appearance?: string;
  "before-interactive-callback"?: () => void;
  "after-interactive-callback"?: () => void;
}

function fakeTurnstile() {
  const widgets: { el: HTMLElement; opts: RenderOpts }[] = [];
  const api = {
    render: vi.fn((el: HTMLElement, opts: RenderOpts) => {
      widgets.push({ el, opts });
      return `w${widgets.length}`;
    }),
    reset: vi.fn(),
    remove: vi.fn(),
  };
  window.turnstile = api as unknown as typeof window.turnstile;
  return { api, widgets };
}

afterEach(() => {
  delete window.turnstile;
  document.querySelectorAll("[data-turnstile]").forEach((el) => el.remove());
  vi.useRealTimers();
});

describe("Turnstile challenge", () => {
  it("refuses without a site key", async () => {
    await expect(new TurnstileChallenge(() => "").getToken()).rejects.toThrow("turnstile_not_configured");
  });

  it("renders out of sight, interaction-only, and hands out the solved token", async () => {
    const { widgets } = fakeTurnstile();
    const host = new TurnstileChallenge(() => "site-key");
    const token = host.getToken();
    await vi.waitFor(() => expect(widgets).toHaveLength(1));
    expect(widgets[0].opts.sitekey).toBe("site-key");
    expect(widgets[0].opts.appearance).toBe("interaction-only");
    const slot = widgets[0].el;
    expect(slot.style.left).toBe("-10000px");
    expect(slot.style.opacity).toBe("0");
    widgets[0].opts.callback("tok-1");
    await expect(token).resolves.toBe("tok-1");
  });

  it("shows the widget in a sheet only while the challenge needs the person", async () => {
    const { widgets } = fakeTurnstile();
    const host = new TurnstileChallenge(() => "site-key");
    render(<TurnstileSheet challenge={host} />);
    const token = host.getToken();
    await vi.waitFor(() => expect(widgets).toHaveLength(1));
    expect(screen.queryByRole("dialog")).toBeNull();

    act(() => widgets[0].opts["before-interactive-callback"]!());
    expect(await screen.findByRole("dialog", { name: "One quick check" })).toBeTruthy();
    const slot = widgets[0].el;
    expect(slot.style.left).not.toBe("-10000px");
    expect(slot.style.pointerEvents).toBe("auto");

    act(() => widgets[0].opts["after-interactive-callback"]!());
    widgets[0].opts.callback("tok-2");
    await expect(token).resolves.toBe("tok-2");
    await vi.waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(slot.style.left).toBe("-10000px");
  });

  it("keeps the widget reachable by screen readers and keyboard while the sheet is open", async () => {
    const { widgets } = fakeTurnstile();
    const host = new TurnstileChallenge(() => "site-key");
    render(
      <>
        <main>The page</main>
        <TurnstileSheet challenge={host} />
      </>,
    );
    void host.getToken().catch(() => {});
    await vi.waitFor(() => expect(widgets).toHaveLength(1));
    const slot = widgets[0].el;
    // Out of sight, it is out of the accessibility tree too.
    expect(slot.getAttribute("aria-hidden")).toBe("true");
    // The widget's own control (its iframe in a browser).
    const control = document.createElement("input");
    control.setAttribute("aria-label", "Verify you are human");
    slot.appendChild(control);

    act(() => widgets[0].opts["before-interactive-callback"]!());
    const dialog = await screen.findByRole("dialog", { name: "One quick check" });
    await vi.waitFor(() => expect(slot.getAttribute("aria-hidden")).toBeNull());
    // The sheet hides the rest of the page, but not the widget, and reads it as part of the sheet.
    expect(screen.getByText("The page").closest("[aria-hidden=true]")).not.toBeNull();
    expect(slot.closest("[aria-hidden=true]")).toBeNull();
    expect(screen.getByRole("textbox", { name: "Verify you are human" })).toBe(control);
    expect(within(dialog).getByTestId("turnstile-spot").getAttribute("aria-owns")).toBe(slot.id);
    // The sheet's focus trap lets focus into the widget, and leaving it for the sheet doesn't close anything.
    act(() => control.focus());
    expect(document.activeElement).toBe(control);
    expect(screen.getByRole("dialog")).toBe(dialog);
  });

  it("closing the sheet gives up on that token", async () => {
    const { widgets } = fakeTurnstile();
    const host = new TurnstileChallenge(() => "site-key");
    render(<TurnstileSheet challenge={host} />);
    const token = host.getToken();
    await vi.waitFor(() => expect(widgets).toHaveLength(1));
    act(() => widgets[0].opts["before-interactive-callback"]!());
    const dialog = await screen.findByRole("dialog");
    fireEvent.keyDown(dialog, { key: "Escape" });
    await expect(token).rejects.toThrow("turnstile_cancelled");
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("tries the script again on the next request after it failed to load", async () => {
    vi.useFakeTimers();
    const host = new TurnstileChallenge(() => "site-key");
    const first = host.getToken();
    const failed = expect(first).rejects.toThrow("turnstile_unavailable");
    await vi.advanceTimersByTimeAsync(16_000);
    await failed;

    const { widgets } = fakeTurnstile();
    const second = host.getToken();
    await vi.advanceTimersByTimeAsync(0);
    expect(widgets).toHaveLength(1);
    widgets[0].opts.callback("tok-3");
    await expect(second).resolves.toBe("tok-3");
  });
});
