import { expect, it } from "vitest";
import { sha256Hex } from "./contentHash";

it("hashes body like the proxy expects", async () => {
  expect(await sha256Hex("{}")).toBe(
    "44136fa355b3678a1146ad16f7e8649e94fb4fc21fe77e8310c060f61caaff8a",
  );
});
