import { act, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { DataTopic, EngineApi, EngineEvent, EngineListener, JobSnapshot } from "../../engine/api";
import { useEngineEvents, useEngineRefresh, type EngineRefreshOptions } from "./events";
import { EngineProvider } from "./provider";

function fakeEngine() {
  const listeners = new Map<number, EngineListener>();
  let next = 1;
  const engine = {
    subscribe: vi.fn(async (l: EngineListener) => {
      listeners.set(next, l);
      return next++;
    }),
    unsubscribe: vi.fn(async (id: number) => {
      listeners.delete(id);
    }),
  };
  const emit = (e: EngineEvent) => act(() => listeners.forEach((l) => l(e)));
  return { engine: engine as unknown as EngineApi, raw: engine, listeners, emit };
}

const data = (...topics: DataTopic[]): EngineEvent => ({ type: "data", topics });
const job = (id: string, status: JobSnapshot["status"]): EngineEvent =>
  ({ type: "job", job: { id, status } as JobSnapshot }) as EngineEvent;

let seen: number[] = [];
function Probe({ topics, opts }: { topics: DataTopic[]; opts?: EngineRefreshOptions }) {
  const rev = useEngineRefresh(topics, opts);
  seen.push(rev);
  return <output>{rev}</output>;
}

async function mount(topics: DataTopic[], opts?: EngineRefreshOptions) {
  const f = fakeEngine();
  const view = render(
    <EngineProvider engine={f.engine}>
      <Probe topics={topics} opts={opts} />
    </EngineProvider>,
  );
  await act(async () => {});
  const rev = () => Number(view.container.querySelector("output")!.textContent);
  return { ...f, view, rev };
}

beforeEach(() => {
  vi.useFakeTimers();
  seen = [];
});
afterEach(() => {
  vi.useRealTimers();
});

describe("useEngineRefresh", () => {
  it("bumps on a data event for one of its topics, and ignores the others", async () => {
    const { emit, rev } = await mount(["wishlist", "settings"]);
    expect(rev()).toBe(0);
    emit(data("prices"));
    expect(rev()).toBe(0);
    emit(data("prices", "settings"));
    expect(rev()).toBe(1);
  });

  it("throttles a burst to one bump now and one trailing bump (default 1s)", async () => {
    const { emit, rev } = await mount(["library"]);
    emit(data("library"));
    expect(rev()).toBe(1);
    for (let i = 0; i < 10; i++) {
      act(() => vi.advanceTimersByTime(50));
      emit(data("library"));
    }
    expect(rev()).toBe(1);
    act(() => vi.advanceTimersByTime(499));
    expect(rev()).toBe(1);
    act(() => vi.advanceTimersByTime(1));
    expect(rev()).toBe(2);
    // Nothing more queued.
    act(() => vi.advanceTimersByTime(5000));
    expect(rev()).toBe(2);
    // A quiet period later, the next event lands at once.
    emit(data("library"));
    expect(rev()).toBe(3);
  });

  it("takes a custom throttle window", async () => {
    const { emit, rev } = await mount(["library"], { throttleMs: 250 });
    emit(data("library"));
    emit(data("library"));
    expect(rev()).toBe(1);
    act(() => vi.advanceTimersByTime(250));
    expect(rev()).toBe(2);
  });

  it("with jobEnd, bumps once when a sync or check finishes, not while it runs", async () => {
    const { emit, rev } = await mount(["library"], { jobEnd: true, throttleMs: 0 });
    emit(job("j1", "running"));
    expect(rev()).toBe(0);
    emit(job("j1", "succeeded"));
    expect(rev()).toBe(1);
    emit(job("j1", "succeeded"));
    expect(rev()).toBe(1);
    emit(job("j2", "failed"));
    expect(rev()).toBe(2);
  });

  it("ignores job events without jobEnd", async () => {
    const { emit, rev } = await mount(["library"]);
    emit(job("j1", "succeeded"));
    expect(rev()).toBe(0);
  });

  it("subscribes once across re-renders with new topic arrays, and cleans up on unmount", async () => {
    const { raw, view, emit, listeners, engine } = await mount(["library"]);
    view.rerender(
      <EngineProvider engine={engine}>
        <Probe topics={["library"]} />
      </EngineProvider>,
    );
    await act(async () => {});
    expect(raw.subscribe).toHaveBeenCalledTimes(1);
    emit(data("library"));
    emit(data("library")); // queues a trailing bump
    view.unmount();
    await act(async () => {});
    expect(raw.unsubscribe).toHaveBeenCalledTimes(1);
    expect(listeners.size).toBe(0);
    const count = seen.length;
    act(() => vi.advanceTimersByTime(2000));
    expect(seen.length).toBe(count);
  });
});

describe("useEngineEvents", () => {
  it("delivers every event to the latest listener, and unsubscribes a late subscription after unmount", async () => {
    const f = fakeEngine();
    const got: string[] = [];
    function L({ tag }: { tag: string }) {
      useEngineEvents((e) => got.push(`${tag}:${e.type}`));
      return null;
    }
    const view = render(
      <EngineProvider engine={f.engine}>
        <L tag="a" />
      </EngineProvider>,
    );
    await act(async () => {});
    view.rerender(
      <EngineProvider engine={f.engine}>
        <L tag="b" />
      </EngineProvider>,
    );
    f.emit(data("library"));
    expect(got).toEqual(["b:data"]);
    view.unmount();
    await act(async () => {});
    expect(f.listeners.size).toBe(0);

    // Unmounted before subscribe() answered: the subscription is dropped as soon as it arrives.
    const view2 = render(
      <EngineProvider engine={f.engine}>
        <L tag="c" />
      </EngineProvider>,
    );
    view2.unmount();
    await act(async () => {});
    expect(f.listeners.size).toBe(0);
  });

  it("survives an engine whose subscribe throws", async () => {
    const engine = {
      subscribe: () => {
        throw new Error("no events");
      },
    } as unknown as EngineApi;
    function L() {
      useEngineEvents(() => {});
      return <p>ok</p>;
    }
    const view = render(
      <EngineProvider engine={engine}>
        <L />
      </EngineProvider>,
    );
    await act(async () => {});
    expect(view.container.textContent).toBe("ok");
    view.unmount();
  });
});
