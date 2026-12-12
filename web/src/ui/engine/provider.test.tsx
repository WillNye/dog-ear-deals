import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { EngineProvider, useEngine, type EngineApi } from "./provider";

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
