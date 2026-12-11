import { readFile, writeFile, mkdir } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { compile } from "json-schema-to-typescript";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const schema = JSON.parse(await readFile(resolve(root, "schemas/proxy.schema.json"), "utf8"));
const out = resolve(root, "web/src/schema/generated.ts");

const ts = await compile(schema, "ProxySchema", {
  unreachableDefinitions: true,
  bannerComment: "// Generated from schemas/proxy.schema.json. Do not edit.",
  additionalProperties: false,
  format: true,
});

// An empty interface accepts any non-nullish value (@typescript-eslint/no-empty-object-type). Arg models with no
// fields mean "an empty object", which is Record<string, never>.
const typed = ts.replace(/^export interface (\w+) \{\}$/gm, "export type $1 = Record<string, never>;");

await mkdir(dirname(out), { recursive: true });
await writeFile(out, typed.endsWith("\n") ? typed : `${typed}\n`);
