import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

// Vitest runs from web/ (the package root).
const css = readFileSync(resolve(process.cwd(), "src/ui/tokens.css"), "utf8");

function declarations(block: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const m of block.matchAll(/(--[\w-]+)\s*:\s*([^;]+);/g)) out[m[1]] = m[2].trim();
  return out;
}

function blockAfter(marker: string): string {
  const start = css.indexOf("{", css.indexOf(marker)) + 1;
  return css.slice(start, css.indexOf("}", start));
}

describe("tokens.css", () => {
  it("writes the dark palette identically for [data-theme=dark] and the prefers-color-scheme fallback", () => {
    const manual = declarations(blockAfter('[data-theme="dark"] {'));
    const system = declarations(blockAfter(':root:not([data-theme="light"])'));
    expect(Object.keys(manual).length).toBeGreaterThan(30);
    expect(system).toEqual(manual);
  });

  it("gives every light token a dark value", () => {
    const light = declarations(blockAfter('[data-theme="light"] {'));
    const dark = declarations(blockAfter('[data-theme="dark"] {'));
    const lightOnly = Object.keys(light).filter((k) => !(k in dark) && !["--card-shadow"].includes(k));
    expect(lightOnly).toEqual([]);
  });
});
