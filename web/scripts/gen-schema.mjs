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

await mkdir(dirname(out), { recursive: true });
await writeFile(out, ts.endsWith("\n") ? ts : `${ts}\n`);
