import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { OpRequest, StreamLine } from "../schema/generated";
import type { OpOptions, Transport } from "../transport/proxyTransport";
import LabPage, { type LabDeps } from "./LabPage";
import { LAB_STORE_KEY, loadLab, saveLab } from "./labStore";

type Script = (req: OpRequest) => StreamLine[];

function fakeTransport(script: Script): Transport & { requests: OpRequest[]; options: (OpOptions | undefined)[] } {
  const requests: OpRequest[] = [];
  const options: (OpOptions | undefined)[] = [];
  return {
    requests,
    options,
    async *op(req: OpRequest, opts?: OpOptions) {
      requests.push(req);
      options.push(opts);
      for (const line of script(req)) yield line;
    },
  };
}

const done: StreamLine = { type: "done", retryAfterMs: null, state: null };
const item = (title: string): StreamLine => ({ type: "item", data: { title } });

function renderLab(transport: Transport, extra: Partial<LabDeps> = {}, path = "/lab") {
  const clipboard = {
    readText: vi.fn(async () => ""),
    writeText: vi.fn<(text: string) => Promise<void>>(async () => undefined),
  };
  render(
    <MemoryRouter initialEntries={[path]}>
      <LabPage deps={{ transport, clipboard, readShareInbox: async () => null, ...extra }} />
    </MemoryRouter>,
  );
  return { clipboard };
}

function section(name: string) {
  return within(screen.getByRole("region", { name }));
}

beforeEach(() => localStorage.clear());
afterEach(() => cleanup());

describe("LabPage", () => {
  it("shows the unencrypted-storage warning", () => {
    renderLab(fakeTransport(() => [done]));
    expect(
      screen.getByText("Lab only — tokens stored unencrypted on this device; use Forget everything when done"),
    ).toBeTruthy();
  });

  it("runs chirp.library and shows the live count, tallies and final status", async () => {
    const t = fakeTransport(() => [
      item("A"),
      item("B"),
      { type: "checkpoint", cursor: "c1" },
      { type: "heartbeat" },
      done,
    ]);
    renderLab(t);
    const chirp = within(screen.getByRole("group", { name: "Chirp library" }));
    fireEvent.click(chirp.getByRole("button", { name: "Run" }));
    expect(await chirp.findByText("done")).toBeTruthy();
    expect(chirp.getByText("2 items")).toBeTruthy();
    expect(chirp.getByText(/checkpoints 1/)).toBeTruthy();
    expect(chirp.getByText(/heartbeats 1/)).toBeTruthy();
    expect(t.requests[0]).toMatchObject({ op: "chirp.library", v: 1, args: {} });
    expect(t.options[0]?.idempotent).not.toBe(false); // library runs may be resumed and continued
    expect(loadLab().results.at(-1)).toMatchObject({ op: "chirp.library", status: "done", items: 2 });
  });

  it("saves a tokens line to labStore immediately and sends stored tokens with the op", async () => {
    saveLab({ tokens: { chirp: { token: "chirp-old-token" } }, results: [] });
    const t = fakeTransport(() => [
      { type: "tokens", provider: "chirp", tokens: { token: "chirp-rotated-token" } },
      done,
    ]);
    renderLab(t);
    const chirp = within(screen.getByRole("group", { name: "Chirp library" }));
    fireEvent.click(chirp.getByRole("button", { name: "Run" }));
    expect(await chirp.findByText("done")).toBeTruthy();
    expect(t.requests[0].tokens).toEqual({ chirp: { token: "chirp-old-token" } });
    expect(loadLab().tokens.chirp).toEqual({ token: "chirp-rotated-token" });
  });

  it("signs in to Chirp, clears the password, and never stores it or the email", async () => {
    const t = fakeTransport(() => [{ type: "tokens", provider: "chirp", tokens: { token: "chirp-secret-token" } }, done]);
    renderLab(t);
    const s = section("Chirp / Libro.fm");
    const form = within(s.getByRole("form", { name: "Chirp sign-in" }));
    fireEvent.change(form.getByLabelText("Email"), { target: { value: "reader@example.com" } });
    const password = form.getByLabelText("Password") as HTMLInputElement;
    fireEvent.change(password, { target: { value: "hunter2-pass" } });
    fireEvent.click(form.getByRole("button", { name: "Sign in" }));
    expect(password.value).toBe("");
    await waitFor(() => expect(loadLab().tokens.chirp).toEqual({ token: "chirp-secret-token" }));
    expect(t.requests[0]).toMatchObject({
      op: "chirp.signIn",
      args: { email: "reader@example.com", password: "hunter2-pass" },
    });
    expect(t.options[0]?.idempotent).toBe(false); // a sign-in is never replayed
    const raw = localStorage.getItem(LAB_STORE_KEY) ?? "";
    expect(raw).not.toContain("hunter2-pass");
    expect(raw).not.toContain("reader@example.com");
  });

  it("export JSON contains no tokens, codes, verifier, serial, email or password", async () => {
    const t = fakeTransport((req) =>
      req.op === "chirp.signIn"
        ? [{ type: "tokens", provider: "chirp", tokens: { token: "chirp-secret-token" } }, done]
        : [item("A"), { type: "tokens", provider: "chirp", tokens: { token: "chirp-rotated-token" } }, done],
    );
    saveLab({
      pendingAmazon: { verifier: "VERIFIER-SECRET-0123456789", serial: "ABCDEF0123456789ABCDEF0123456789", locale: "us", startedAt: Date.now() },
      tokens: { kobo: { accessToken: "kobo-access-secret", userEmail: "kobo-user@example.com" } },
      results: [],
    });
    const { clipboard } = renderLab(t);
    const form = within(screen.getByRole("form", { name: "Chirp sign-in" }));
    fireEvent.change(form.getByLabelText("Email"), { target: { value: "reader@example.com" } });
    fireEvent.change(form.getByLabelText("Password"), { target: { value: "hunter2-pass" } });
    fireEvent.click(form.getByRole("button", { name: "Sign in" }));
    await waitFor(() => expect(loadLab().tokens.chirp).toEqual({ token: "chirp-secret-token" }));
    const chirp = within(screen.getByRole("group", { name: "Chirp library" }));
    fireEvent.click(chirp.getByRole("button", { name: "Run" }));
    expect(await chirp.findByText("done")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Export results" }));
    await waitFor(() => expect(clipboard.writeText).toHaveBeenCalledTimes(1));
    const exported = clipboard.writeText.mock.calls[0][0];
    const parsed = JSON.parse(exported) as { userAgent: string; results: { op: string }[] };
    expect(parsed.userAgent).toBe(navigator.userAgent);
    expect(parsed.results.map((r) => r.op)).toEqual(["chirp.signIn", "chirp.library"]);
    for (const secret of [
      "chirp-secret-token",
      "chirp-rotated-token",
      "kobo-access-secret",
      "kobo-user@example.com",
      "reader@example.com",
      "hunter2-pass",
      "VERIFIER-SECRET-0123456789",
      "ABCDEF0123456789ABCDEF0123456789",
    ]) {
      expect(exported).not.toContain(secret);
    }
  });

  it("Continue reads the clipboard, registers Amazon and clears the pending sign-in", async () => {
    const t = fakeTransport(() => [
      { type: "tokens", provider: "amazon", tokens: { accessToken: "amzn-access", locale: "uk" } },
      done,
    ]);
    saveLab({
      pendingAmazon: { verifier: "V".repeat(43), serial: "0123456789ABCDEF0123456789ABCDEF", locale: "uk", startedAt: Date.now() },
      tokens: {},
      results: [],
    });
    const { clipboard } = renderLab(t);
    clipboard.readText.mockResolvedValue("https://www.amazon.co.uk/ap/maplanding?openid.oa2.authorization_code=ANcode1");
    fireEvent.click(section("Amazon").getByRole("button", { name: "Continue" }));
    await waitFor(() => expect(loadLab().tokens.amazon).toMatchObject({ accessToken: "amzn-access" }));
    expect(t.requests[0]).toEqual({
      op: "amazon.register",
      v: 1,
      locale: "uk",
      args: { code: "ANcode1", codeVerifier: "V".repeat(43), serial: "0123456789ABCDEF0123456789ABCDEF" },
    });
    expect(t.options[0]?.idempotent).toBe(false); // the code is single-use: never replayed
    expect(loadLab().pendingAmazon).toBeUndefined();
  });

  it("an expired pending Amazon sign-in shows a clear message and is cleared", async () => {
    const t = fakeTransport(() => [done]);
    saveLab({
      pendingAmazon: { verifier: "V".repeat(43), serial: "0123456789ABCDEF0123456789ABCDEF", locale: "us", startedAt: 1_000 },
      tokens: {},
      results: [],
    });
    const { clipboard } = renderLab(t, { now: () => 1_000 + 15 * 60 * 1000 + 1 });
    clipboard.readText.mockResolvedValue("https://www.amazon.com/ap/maplanding?openid.oa2.authorization_code=ANx");
    fireEvent.click(section("Amazon").getByRole("button", { name: "Continue" }));
    expect(await screen.findByText(/sign-in expired after 15 minutes/i)).toBeTruthy();
    expect(t.requests).toHaveLength(0);
    expect(loadLab().pendingAmazon).toBeUndefined();
  });

  it("opening with ?share=1 reads the share inbox and registers", async () => {
    const t = fakeTransport(() => [{ type: "tokens", provider: "amazon", tokens: { accessToken: "a" } }, done]);
    saveLab({
      pendingAmazon: { verifier: "W".repeat(43), serial: "0123456789ABCDEF0123456789ABCDEF", locale: "us", startedAt: Date.now() },
      tokens: {},
      results: [],
    });
    const readShareInbox = vi.fn(async () => "Page not found https://www.amazon.com/ap/maplanding?openid.oa2.authorization_code=ANshared");
    renderLab(t, { readShareInbox }, "/lab?share=1");
    await waitFor(() => expect(loadLab().tokens.amazon).toEqual({ accessToken: "a" }));
    expect(readShareInbox).toHaveBeenCalledTimes(1);
    expect(t.requests[0].args).toMatchObject({ code: "ANshared" });
  });

  it("Forget everything clears the stored lab state", async () => {
    saveLab({ tokens: { chirp: { token: "x" } }, results: [] });
    renderLab(fakeTransport(() => [done]));
    fireEvent.click(screen.getByRole("button", { name: "Forget everything" }));
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Yes, forget everything" }));
    });
    expect(localStorage.getItem(LAB_STORE_KEY)).toBeNull();
  });
});
