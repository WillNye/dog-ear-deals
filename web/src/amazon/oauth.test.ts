import { describe, expect, it } from "vitest";
import golden from "./fixtures/oauth_golden.json";
import pythonLocales from "./fixtures/amazon_locales.json";
import {
  AMAZON_LOCALES,
  buildClientId,
  buildDeviceSerial,
  buildOAuthUrl,
  createCodeVerifier,
  extractAuthCode,
  s256Challenge,
} from "./oauth";

describe("Amazon OAuth", () => {
  it("buildOAuthUrl matches the Python golden URL exactly", async () => {
    const url = await buildOAuthUrl({ locale: "us", codeVerifier: golden.verifier, serial: golden.serial });
    expect(url).toBe(golden.url);
  });

  it("buildClientId matches golden", () => {
    expect(buildClientId(golden.serial)).toBe(golden.clientId);
  });

  it("createCodeVerifier is 43 base64url chars", () => {
    const v = createCodeVerifier();
    expect(v).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(createCodeVerifier()).not.toBe(v);
  });

  it("s256Challenge is the unpadded base64url SHA-256 of the verifier", async () => {
    const challenge = new URL(golden.url).searchParams.get("openid.oa2.code_challenge");
    expect(await s256Challenge(golden.verifier)).toBe(challenge);
  });

  it("buildDeviceSerial is 32 uppercase hex chars", () => {
    expect(buildDeviceSerial()).toMatch(/^[0-9A-F]{32}$/);
  });

  it("extractAuthCode finds the code inside shared text", () => {
    expect(
      extractAuthCode(
        "Page not found https://www.amazon.com/ap/maplanding?openid.oa2.authorization_code=ANabc&x=1",
      ),
    ).toBe("ANabc");
  });

  it("extractAuthCode returns null without maplanding", () => {
    expect(extractAuthCode("https://www.amazon.com/ap/signin?openid.oa2.authorization_code=ANabc")).toBeNull();
    expect(extractAuthCode("")).toBeNull();
  });

  it("extractAuthCode returns null when maplanding has no code", () => {
    expect(extractAuthCode("https://www.amazon.co.uk/ap/maplanding?x=1")).toBeNull();
  });

  it("AMAZON_LOCALES equals the proxy's Python table (no br)", () => {
    expect(AMAZON_LOCALES).toEqual(pythonLocales);
    expect(Object.keys(AMAZON_LOCALES)).not.toContain("br");
  });
});
