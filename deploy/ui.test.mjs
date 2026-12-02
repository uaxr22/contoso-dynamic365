// node --test deploy/ui.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { DOMParser } from "@xmldom/xmldom";
import {
  stableGuid, addTab, addSectionToFirstTab, addLibraries, addHandler,
  leadFormXml, opportunityFormXml, handoffFormXml, siteMapXml, APP_ENTITIES
} from "./ui.mjs";

// A trimmed main form in the shape Dataverse returns, with an existing Microsoft onload handler.
const FORM = `<form><tabs><tab name="general" id="{11111111-1111-1111-1111-111111111111}"><labels><label description="General" languagecode="1033" /></labels><columns><column width="100%"><sections><section name="general_section" id="{22222222-2222-2222-2222-222222222222}"><labels><label description="General" languagecode="1033" /></labels><rows><row><cell id="{33333333-3333-3333-3333-333333333333}"><control id="subject" classid="{4273EDBD-AC1D-40D3-9FB2-095C621B552D}" datafieldname="subject" /></cell></row></rows></section></sections></column></columns></tab></tabs><header /><events><event name="onload" application="true" active="true"><Handlers><Handler functionName="Mscrm.Lead.onLoad" libraryName="Lead/Lead_main_system_library.js" handlerUniqueId="{44444444-4444-4444-4444-444444444444}" enabled="true" parameters="" passExecutionContext="true" /></Handlers></event></events><formLibraries><Library name="Lead/Lead_main_system_library.js" libraryUniqueId="{55555555-5555-5555-5555-555555555555}" /></formLibraries><DisplayConditions Order="0" FallbackForm="true"><Everyone /></DisplayConditions></form>`;
const BARE = `<form><tabs><tab name="general"><columns><column width="100%"><sections><section name="s1"><rows /></section></sections></column></columns></tab></tabs><DisplayConditions Order="0" FallbackForm="true"><Everyone /></DisplayConditions></form>`;
const VIEW = "66666666-6666-6666-6666-666666666666";

const dom = (xml) => new DOMParser().parseFromString(xml, "text/xml");
const all = (xml, tag) => Array.from(dom(xml).getElementsByTagName(tag));
const order = (xml) => Array.from(dom(xml).documentElement.childNodes).filter((n) => n.nodeType === 1).map((n) => n.nodeName);

test("stable GUIDs are deterministic and well formed", () => {
  assert.equal(stableGuid("a"), stableGuid("a"));
  assert.notEqual(stableGuid("a"), stableGuid("b"));
  assert.match(stableGuid("a"), /^[0-9A-F]{8}-[0-9A-F]{4}-5[0-9A-F]{3}-A[0-9A-F]{3}-[0-9A-F]{12}$/);
});

test("lead form gets the Marketing insights tab, subgrid, libraries and handlers, keeping Microsoft's", () => {
  const xml = leadFormXml(FORM, VIEW);
  assert.ok(all(xml, "tab").some((t) => t.getAttribute("name") === "ctso_marketing"));
  const controls = all(xml, "control").map((c) => c.getAttribute("id"));
  for (const id of ["ctso_engagementscore", "ctso_leadgrade", "ctso_lifecyclestage", "ctso_engagement_subgrid"]) assert.ok(controls.includes(id), id);
  assert.equal(new Set(controls).size, controls.length, "control ids must be unique");
  assert.match(xml, new RegExp(`<ViewId>\\{${VIEW}\\}</ViewId>`));
  const libs = all(xml, "Library").map((l) => l.getAttribute("name"));
  assert.deepEqual(libs, ["Lead/Lead_main_system_library.js", "ctso_/scripts/shared.js", "ctso_/scripts/lead.form.js"]);
  const handlers = all(xml, "Handler").map((h) => h.getAttribute("functionName"));
  assert.ok(handlers.includes("Mscrm.Lead.onLoad"));
  assert.ok(handlers.includes("Contoso.L2R.Lead.onLoad"));
  const onchange = all(xml, "event").find((e) => e.getAttribute("name") === "onchange");
  assert.equal(onchange.getAttribute("attribute"), "ctso_lifecyclestage");
  assert.equal(all(xml, "event").filter((e) => e.getAttribute("name") === "onload").length, 1, "handler joins the existing onload event");
});

test("transforms are idempotent", () => {
  const once = leadFormXml(FORM, VIEW);
  assert.equal(leadFormXml(once, VIEW), once);
  const h = handoffFormXml(BARE);
  assert.equal(handoffFormXml(h), h);
  const o = opportunityFormXml(FORM);
  assert.equal(opportunityFormXml(o), o);
});

test("new events and libraries are placed before DisplayConditions, events first", () => {
  const xml = handoffFormXml(BARE);
  assert.deepEqual(order(xml), ["tabs", "events", "formLibraries", "DisplayConditions"]);
});

test("handoff form gets status, SLA and rejection fields", () => {
  const xml = handoffFormXml(BARE);
  const fields = all(xml, "control").map((c) => c.getAttribute("datafieldname"));
  for (const f of ["ctso_status", "ctso_sladueon", "ctso_rejectionreason", "ctso_rejectionnotes", "ctso_leadid"]) assert.ok(fields.includes(f), f);
  assert.ok(all(xml, "Handler").some((h) => h.getAttribute("functionName") === "Contoso.L2R.Handoff.onStatusChange" && h.parentNode.parentNode.getAttribute("attribute") === "ctso_status"));
});

test("every field the form scripts touch is on its form", () => {
  const lead = all(leadFormXml(FORM, VIEW), "control").map((c) => c.getAttribute("id"));
  for (const id of ["ctso_engagementscore", "ctso_leadgrade", "ctso_mqldate"]) assert.ok(lead.includes(id));
  const handoff = all(handoffFormXml(BARE), "control").map((c) => c.getAttribute("id"));
  for (const id of ["ctso_status", "ctso_sladueon", "ctso_rejectionreason", "ctso_rejectionnotes"]) assert.ok(handoff.includes(id));
  const opp = opportunityFormXml(FORM);
  assert.ok(all(opp, "section").some((s) => s.getAttribute("name") === "ctso_attribution"));
});

test("site map is valid XML and lists every app table", () => {
  const xml = siteMapXml();
  const entities = all(xml, "SubArea").map((s) => s.getAttribute("Entity")).sort();
  assert.deepEqual(entities, [...APP_ENTITIES].sort());
});

test("generic helpers don't duplicate", () => {
  let x = addLibraries(BARE, ["a.js", "a.js"]);
  x = addLibraries(x, ["a.js"]);
  assert.equal(all(x, "Library").length, 1);
  x = addHandler(x, { event: "onload", functionName: "f", libraryName: "a.js" });
  x = addHandler(x, { event: "onload", functionName: "f", libraryName: "a.js" });
  assert.equal(all(x, "Handler").length, 1);
  assert.equal(addTab(x, "general", "<tab name='general' />"), x);
  assert.equal(addSectionToFirstTab(x, "s1", "<section name='s1' />"), x);
});
