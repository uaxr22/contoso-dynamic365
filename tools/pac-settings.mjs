#!/usr/bin/env node
// Converts deploy/settings/<env>.json into a `pac solution import --settings-file` file:
// drops our extra keys and any value still holding a "<placeholder>", so an unset value is
// never written to the target environment.
//   node tools/pac-settings.mjs deploy/settings/test.json out/pac-settings.json
import { readFileSync, writeFileSync } from "node:fs";

const [, , input, output] = process.argv;
if (!input || !output) {
  console.error("Usage: node tools/pac-settings.mjs <settings.json> <out.json>");
  process.exit(2);
}
const set = (v) => v !== undefined && v !== null && v !== "" && !String(v).startsWith("<");
const s = JSON.parse(readFileSync(input, "utf8"));
const out = {
  EnvironmentVariables: (s.EnvironmentVariables ?? []).filter((e) => set(e.Value)),
  ConnectionReferences: (s.ConnectionReferences ?? []).filter((c) => set(c.ConnectionId))
};
writeFileSync(output, JSON.stringify(out, null, 2));
console.log(`Wrote ${output}: ${out.EnvironmentVariables.length} variables, ${out.ConnectionReferences.length} connections`);
