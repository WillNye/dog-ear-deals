// @vitest-environment node
import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it } from "vitest";
import type { UserConfigFnObject } from "vite";
import config, { assertBuildEnv } from "./vite.config";

const run = config as unknown as UserConfigFnObject;

afterEach(() => {
  delete process.env.VITE_ENGINE;
});

describe("vite config", () => {
  it("refuses to build with VITE_ENGINE=sample, in production and every other mode", () => {
    process.env.VITE_ENGINE = "sample";
    for (const mode of ["production", "e2e"]) {
      expect(() => run({ mode, command: "build" })).toThrow(/VITE_ENGINE=sample.*never ships the sample engine/);
    }
  });

  it("allows VITE_ENGINE=sample on the dev server, and builds without it or with the worker", () => {
    process.env.VITE_ENGINE = "sample";
    expect(() => run({ mode: "development", command: "serve" })).not.toThrow();
    process.env.VITE_ENGINE = "worker";
    expect(() => run({ mode: "production", command: "build" })).not.toThrow();
    delete process.env.VITE_ENGINE;
    expect(() => run({ mode: "production", command: "build" })).not.toThrow();
  });

  it("assertBuildEnv reads the env it is given", () => {
    expect(() => assertBuildEnv("build", { VITE_ENGINE: "sample" })).toThrow();
    expect(() => assertBuildEnv("serve", { VITE_ENGINE: "sample" })).not.toThrow();
    expect(() => assertBuildEnv("build", {})).not.toThrow();
  });

  it("defines the e2e flag from the mode and the version from package.json", async () => {
    const prod = await run({ mode: "production", command: "build" });
    const e2e = await run({ mode: "e2e", command: "build" });
    expect(prod.define?.__DOGEAR_E2E__).toBe("false");
    expect(e2e.define?.__DOGEAR_E2E__).toBe("true");
    expect(prod.define?.__DOGEAR_VERSION__).toMatch(/^"\d+\.\d+\.\d+"$/);
  });

  it("names the page icon in index.html, so browsers don't ask for /favicon.ico (a 404 under the site's base path)", () => {
    const html = readFileSync(new URL("./index.html", import.meta.url), "utf8");
    expect(html).toMatch(/<link rel="icon" type="image\/png" href="\/icons\/icon-192\.png" \/>/);
  });
});
