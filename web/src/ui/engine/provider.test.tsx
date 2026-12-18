import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { defaultEngineKind, EngineProvider, useEngine, type EngineApi } from "./provider";

function Show() {
  const engine = useEngine() as { name?: string } | undefined;
  return <p>{engine?.name ?? "default"}</p>;
}

describe("EngineProvider", () => {
  it("provides an injected engine", () => {
    render(
      <EngineProvider engine={{ name: "fake" } as unknown as EngineApi}>
        <Show />
      </EngineProvider>,
    );
    expect(screen.getByText("fake")).toBeTruthy();
  });

  it("throws when used outside the provider", () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    expect(() => render(<Show />)).toThrow(/EngineProvider/);
    vi.restoreAllMocks();
  });
});

describe("defaultEngineKind", () => {
  const prod = { MODE: "production", DEV: false, PROD: true };
  const dev = { MODE: "development", DEV: true, PROD: false };

  it("runs the real engine worker in production builds, whatever the address says", () => {
    expect(defaultEngineKind(prod, "")).toBe("worker");
    expect(defaultEngineKind(prod, "?sample")).toBe("worker");
    expect(defaultEngineKind({ MODE: "e2e", DEV: false, PROD: true }, "?sample")).toBe("worker");
  });

  it("never runs the sample engine in a production build, even when VITE_ENGINE or the mode asks for it", () => {
    expect(defaultEngineKind({ ...prod, VITE_ENGINE: "sample" }, "?sample")).toBe("worker");
    expect(defaultEngineKind({ MODE: "test", DEV: false, PROD: true }, "")).toBe("worker");
    expect(defaultEngineKind({ MODE: "test", DEV: false, PROD: true, VITE_ENGINE: "sample" }, "?sample")).toBe("worker");
  });

  it("runs the worker on the dev server too, unless the address asks for the sample engine", () => {
    expect(defaultEngineKind(dev, "")).toBe("worker");
    expect(defaultEngineKind(dev, "?sample")).toBe("sample");
    expect(defaultEngineKind(dev, "?x=1&sample=1")).toBe("sample");
  });

  it("keeps the sample engine in tests", () => {
    expect(defaultEngineKind({ MODE: "test", DEV: true, PROD: false }, "")).toBe("sample");
  });

  it("lets VITE_ENGINE choose outside production builds", () => {
    expect(defaultEngineKind({ ...dev, VITE_ENGINE: "sample" }, "")).toBe("sample");
    expect(defaultEngineKind({ MODE: "test", DEV: true, PROD: false, VITE_ENGINE: "worker" }, "")).toBe("worker");
    expect(defaultEngineKind({ ...dev, VITE_ENGINE: "worker" }, "?sample")).toBe("worker");
  });

  it("uses the sample engine in this test run", () => {
    expect(defaultEngineKind()).toBe("sample");
  });
});
