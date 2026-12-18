import { render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { describe, expect, it } from "vitest";
import type { RetailerCode, RunWarning } from "../../../engine/api";
import { WARNING_TEXT } from "../../../engine/pipeline/libraries";
import { runErrorText, WarningList, warningText } from "./RunParts";

const warning = (code: string, retailer: RetailerCode | null = "kindle", message = ""): RunWarning => ({ code, message, retailer, at: 0 });

/** Every warning code the engine writes itself (op_warning is text for an op's own code, not a code). */
const ENGINE_WARNINGS = [...Object.keys(WARNING_TEXT).filter((k) => k !== "op_warning"), "fx_unavailable"];

describe("run wording", () => {
  it("has its own words for every warning code the engine can emit", () => {
    const fallbacks = new Set([warningText(warning("something_new"), "Kindle"), warningText(warning("something_new", null), "Check")]);
    for (const code of ENGINE_WARNINGS) {
      for (const retailer of ["kindle", null] as const) {
        const text = warningText(warning(code, retailer), retailer ? "Kindle" : "Check");
        expect(fallbacks.has(text), `${code} (${retailer ?? "run"})`).toBe(false);
      }
    }
  });

  it("links a lapsed Chirp sign-in to Reconnect, and Chirp without a sign-in to Connect", () => {
    render(
      <MemoryRouter>
        <WarningList warnings={[warning("chirp_signin_expired", "chirp"), warning("chirp_anonymous", "chirp"), warning("ownership_unknown", "audible")]} />
      </MemoryRouter>,
    );
    expect(screen.getByRole("link", { name: "Reconnect Chirp" }).getAttribute("href")).toBe("/settings/stores?connect=chirp");
    expect(screen.getByRole("link", { name: "Connect Chirp" }).getAttribute("href")).toBe("/settings/stores?connect=chirp");
    expect(screen.getAllByRole("link")).toHaveLength(2); // Audible is connected; its library just didn't load
  });

  it("offers nothing to a signed-in Chirp whose library didn't load, and names the store, not a sign-in", () => {
    render(
      <MemoryRouter>
        <WarningList warnings={[warning("ownership_unknown", "chirp")]} />
      </MemoryRouter>,
    );
    expect(screen.queryAllByRole("link")).toHaveLength(0);
    expect(screen.getByText(/We couldn’t see which books you own at Chirp/)).toBeTruthy();
  });

  it("names the sign-in, not the store, on an expired sign-in", () => {
    render(
      <MemoryRouter>
        <WarningList warnings={[warning("auth_expired", "audible"), warning("chirp_signin_expired", "chirp")]} />
      </MemoryRouter>,
    );
    expect(screen.getAllByText("Amazon")).toHaveLength(1);
    expect(screen.getAllByText("Chirp")).toHaveLength(1);
    expect(screen.getByRole("link", { name: "Reconnect Amazon" })).toBeTruthy();
  });

  it("words a refused relay as a pause, not a connection problem, as a run error and as a warning", () => {
    const w = { code: "relay_refused", message: "x", retailer: null, at: 0 };
    expect(warningText(w, "Check")).toBe("The relay is turning requests away right now, usually because it reached its monthly budget or saw too many requests in a short time. Try again later.");
    expect(runErrorText("relay_refused")).not.toMatch(/connection/);
  });

  it.each([
    ["nothing_priced", "No store could be checked this time. Deals from your last complete check are still here."],
    ["disabled", "Checks are paused for now. Your list is saved."],
    ["session_invalid", "We couldn’t keep a safe connection to the stores. Reload the page, then try again."],
    ["pipeline_error", "Something went wrong partway through. Deals from your last complete check are still here."],
    ["interrupted", "Stopped when the page closed."],
    ["relay_refused", "The relay is turning requests away right now, usually because it reached its monthly budget or saw too many requests in a short time. Try again later."],
    ["verification_failed", "The quick browser check didn’t finish, so no store was checked. Try again, and if a content blocker is on, let the check through."],
  ])("words the run error %s", (code, text) => {
    expect(runErrorText(code)).toBe(text);
  });
});
