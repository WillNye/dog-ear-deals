import { describe, expect, it } from "vitest";
import { parseNdjson } from "./ndjson";
import { streamOf } from "../test/streams";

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

  it("handles multi-byte UTF-8 split across chunks and CRLF", async () => {
    const raw = new TextEncoder().encode('{"t":"café 📖"}\r\n{"n":1}\r\n');
    const chunks: Uint8Array[] = [];
    for (let i = 0; i < raw.length; i += 1) chunks.push(raw.slice(i, i + 1)); // every byte its own chunk
    const body = new ReadableStream<Uint8Array>({
      start(c) {
        for (const ch of chunks) c.enqueue(ch);
        c.close();
      },
    });
    expect(await collect(parseNdjson(body))).toEqual([{ t: "café 📖" }, { n: 1 }]);
  });
});
