import { describe, expect, it } from "vitest";
import type { RunWarning } from "../../../engine/api";
import { chirpWithoutSignIn } from "./progress";

const w = (code: string, retailer: RunWarning["retailer"]): RunWarning => ({ code, message: "", retailer, at: 0 });

describe("chirpWithoutSignIn", () => {
  it("is true when Chirp was checked without a sign-in, as the engine reports it", () => {
    expect(chirpWithoutSignIn([w("chirp_anonymous", "chirp")])).toBe(true);
    expect(chirpWithoutSignIn([w("chirp_signin_expired", "chirp")])).toBe(true);
  });
  it("is false for a signed-in Chirp whose library didn't load: it has a sign-in", () => {
    expect(chirpWithoutSignIn([w("ownership_unknown", "chirp")])).toBe(false);
  });
  it("is false for other stores' ownership warnings and for no warnings", () => {
    expect(chirpWithoutSignIn([w("ownership_unknown", "audible"), w("price_failed", "chirp")])).toBe(false);
    expect(chirpWithoutSignIn([])).toBe(false);
  });
});
