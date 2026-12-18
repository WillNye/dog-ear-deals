import { describe, expect, it } from "vitest";
import { signInFailure } from "./PasswordSheet";

describe("signInFailure", () => {
  it("explains a failed Cloudflare check in plain words, not as the store being down", () => {
    const text = signInFailure("Kobo", "verification_failed");
    expect(text).toMatch(/quick browser check/i);
    expect(text).not.toMatch(/isn’t answering/);
  });
});
