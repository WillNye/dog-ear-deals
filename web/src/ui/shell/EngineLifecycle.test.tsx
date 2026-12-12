import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import type { EngineApi } from "../../engine/api";
import { ToastProvider } from "../components/Toast/Toast";
import { useToast } from "../components/Toast/toastContext";
import { EngineProvider } from "../engine/provider";
import { createSampleEngine } from "../engine/sample";
import { EngineLifecycle, MEMORY_NOTICE } from "./EngineLifecycle";

function renderWith(engine: EngineApi) {
  return render(
    <ToastProvider>
      <EngineProvider engine={engine}>
        <EngineLifecycle />
      </EngineProvider>
    </ToastProvider>,
  );
}

describe("EngineLifecycle", () => {
  it("says once when this browser isn't keeping data", async () => {
    const engine = createSampleEngine({ driver: "memory" });
    const view = renderWith(engine);
    expect(await screen.findByText(MEMORY_NOTICE)).toBeTruthy();
    // A remount (setup → app) for the same engine doesn't say it again.
    view.unmount();
    renderWith(engine);
    await new Promise((r) => setTimeout(r, 20));
    expect(screen.queryAllByText(MEMORY_NOTICE)).toHaveLength(0);
  });

  it("keeps the notice through later toasts until the user dismisses it", async () => {
    let toast!: ReturnType<typeof useToast>;
    function Grab() {
      toast = useToast();
      return null;
    }
    render(
      <ToastProvider>
        <EngineProvider engine={createSampleEngine({ driver: "memory" })}>
          <EngineLifecycle />
          <Grab />
        </EngineProvider>
      </ToastProvider>,
    );
    expect(await screen.findByText(MEMORY_NOTICE)).toBeTruthy();
    act(() => {
      for (let i = 1; i <= 4; i++) toast.show({ message: `Saved ${i}` });
    });
    expect(screen.getByText(MEMORY_NOTICE)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Got it" }));
    expect(screen.queryByText(MEMORY_NOTICE)).toBeNull();
  });

  it("says nothing when data is kept on this device", async () => {
    const engine = createSampleEngine({ driver: "opfs" });
    const status = engine.status.bind(engine);
    let asked = false;
    engine.status = async () => {
      asked = true;
      return status();
    };
    renderWith(engine);
    await waitFor(() => expect(asked).toBe(true));
    await new Promise((r) => setTimeout(r, 20));
    expect(screen.queryByText(MEMORY_NOTICE)).toBeNull();
  });
});
