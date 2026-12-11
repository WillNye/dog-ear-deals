import { describe, expect, it } from "vitest";
import { parseNdjson } from "./ndjson";
import { streamOf } from "./testStreams";

async function collect(it: AsyncIterable<unknown>) {
  const out: unknown[] = [];
  for await (const x of it) out.push(x);
  return out;
}

describe("parseNdjson", () => {
  it("parses lines split across chunks", async () => {
    const out = await collect(parseNdjson(streamOf(['{"a":', '1}\n{"b"', ":2}\n\n", '{"c":3}'])));
    expect(out).toEqual([{ a: 1 }, { b: 2 }, { c: 3 }]);
  });

  it("ends quietly when aborted mid-read", async () => {
    const ac = new AbortController();
    const body = new ReadableStream<Uint8Array>({ start() {} });
    setTimeout(() => ac.abort(), 5);
    expect(await collect(parseNdjson(body, ac.signal))).toEqual([]);
  });
});
