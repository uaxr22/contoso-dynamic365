import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { DEMO_LEADS, emailFor } from "./demo-data.mjs";

const schema = JSON.parse(readFileSync(new URL("../schema/schema.json", import.meta.url)));
const points = Object.fromEntries(schema.scoringRules.map(([, type, p]) => [type, p]));
const threshold = Number(schema.environmentVariables.find((v) => v.schemaName === "ctso_MqlThreshold").default);
const window = Number(schema.environmentVariables.find((v) => v.schemaName === "ctso_ScoreWindowDays").default);

test("demo leads cover every lifecycle outcome with consistent scores", () => {
  const outcomes = new Set(DEMO_LEADS.map((d) => d.outcome));
  for (const o of ["nurture", "pending", "rejected", "qualified"]) assert.ok(outcomes.has(o), o);
  for (const d of DEMO_LEADS) {
    for (const [type, ago] of d.activities) {
      assert.ok(type in points, `${d.key}: no scoring rule for ${type}`);
      assert.ok(ago < window, `${d.key}: activity outside the scoring window`);
    }
    const score = d.activities.reduce((s, [type]) => s + points[type], 0);
    if (d.outcome === "nurture") assert.ok(score < threshold, `${d.key} should stay below MQL (${score})`);
    else assert.ok(score >= threshold, `${d.key} must reach MQL to get a handoff (${score})`);
  }
});

test("demo emails use the reserved example.com domain and are unique", () => {
  const emails = DEMO_LEADS.map((d) => emailFor(d.key));
  assert.equal(new Set(emails).size, emails.length);
  for (const e of emails) assert.match(e, /@demo\.example\.com$/);
});

test("demo data gives every journey segment at least one member", async () => {
  const { DEMO_LEADS: leads, INDUSTRY: ind } = await import("./demo-data.mjs");
  const seg2 = new Set([ind.DurableManufacturing, ind.Financial, ind.NonDurableRetail]);
  assert.ok(leads.some((d) => d.contact && seg2.has(d.industry) && !d.win), "SEG-02 needs an engaged, not-yet-won contact");
  assert.ok(leads.some((d) => d.win && d.outcome === "qualified"), "SEG-03 needs a won opportunity");
});
