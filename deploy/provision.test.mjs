// node --test deploy/
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  columnPayload, tablePayload, relationshipPayload, globalChoicePayload,
  stepPayload, imagePayload, customApiPayload, environmentVariablePayload, columnDrift
} from "./provision.mjs";

const schema = JSON.parse(readFileSync(new URL("../schema/schema.json", import.meta.url)));
const reg = JSON.parse(readFileSync(new URL("./plugin-registration.json", import.meta.url)));
const ids = { pluginTypeId: "p", messageId: "m", filterId: "f" };

test("every column in schema.json builds a typed payload", () => {
  const cols = [...schema.tables.flatMap((t) => t.columns), ...schema.extendColumns];
  for (const c of cols) {
    const p = columnPayload(c, 1033);
    assert.match(p["@odata.type"], /^Microsoft\.Dynamics\.CRM\.\w+AttributeMetadata$/, c.schemaName);
    assert.equal(p.SchemaName, c.schemaName);
  }
});

test("choice columns bind to a declared global choice", () => {
  const declared = new Set(schema.globalChoices.map((c) => c.name));
  const cols = [...schema.tables.flatMap((t) => t.columns), ...schema.extendColumns].filter((c) => c.type === "choice");
  for (const c of cols) assert.ok(declared.has(c.choice), `${c.schemaName} -> ${c.choice}`);
  const id = "11111111-2222-3333-4444-555555555555";
  assert.equal(columnPayload({ ...cols[0], choiceMetadataId: id }, 1033)["GlobalOptionSet@odata.bind"], `/GlobalOptionSetDefinitions(${id})`);
});

test("option values follow the publisher prefix and match the C# constants", () => {
  for (const c of schema.globalChoices) {
    const p = globalChoicePayload(c, 1033);
    for (const o of p.Options) assert.ok(o.Value >= 100000000 && o.Value < 100010000);
  }
  const cs = readFileSync(new URL("../src/Contoso.L2R.Plugins/Common/Schema.cs", import.meta.url), "utf8");
  for (const [value, text] of schema.globalChoices.find((c) => c.name === "ctso_handoffstatus").options) {
    assert.match(cs, new RegExp(`${text}\\s*=\\s*${value}`), `HandoffStatus.${text}`);
  }
});

test("tables carry exactly one primary name column", () => {
  for (const t of schema.tables) {
    const p = tablePayload(t, 1033);
    assert.equal(p.Attributes.filter((a) => a.IsPrimaryName).length, 1);
    assert.ok(["UserOwned", "OrganizationOwned"].includes(p.OwnershipType));
  }
});

test("relationships produce lookups with valid cascade settings", () => {
  for (const r of schema.relationships) {
    const p = relationshipPayload(r, 1033);
    assert.ok(["Restrict", "RemoveLink", "Cascade"].includes(p.CascadeConfiguration.Delete));
    assert.equal(p.Lookup.SchemaName, r.lookup);
  }
});

test("environment variables referenced by C# exist in schema.json", () => {
  const cs = readFileSync(new URL("../src/Contoso.L2R.Plugins/Common/Schema.cs", import.meta.url), "utf8");
  const declared = new Set(schema.environmentVariables.map((v) => v.schemaName));
  for (const m of cs.matchAll(/"(ctso_[A-Z]\w+)"/g)) assert.ok(declared.has(m[1]), m[1]);
  for (const v of schema.environmentVariables) assert.ok(environmentVariablePayload(v).type >= 100000000);
});

test("plug-in steps are valid and reference real classes", () => {
  const src = (f) => readFileSync(new URL(`../src/Contoso.L2R.Plugins/Plugins/${f}`, import.meta.url), "utf8");
  const all = ["ApplyScoringRulePlugin.cs", "RollupLeadScorePlugin.cs", "LeadQualificationGatePlugin.cs",
    "OpportunityAttributionPlugin.cs", "HandoffStatusPlugin.cs", "RecalculateLeadScoreApi.cs", "EscalateHandoffApi.cs"].map(src).join("\n");
  for (const s of reg.steps) {
    const p = stepPayload(s, ids);
    assert.ok([0, 1].includes(p.mode));
    const cls = s.type.split(".").pop();
    assert.match(all, new RegExp(`class ${cls}\\b`), cls);
    for (const img of s.images ?? []) {
      const ip = imagePayload(img, s, "x");
      assert.equal(ip.messagepropertyname, s.message === "Create" ? "Id" : "Target");
      if (s.message === "Create") assert.notEqual(img.type, "Pre", "Create has no pre-image");
      if (s.message === "Delete") assert.notEqual(img.type, "Post", "Delete has no post-image");
    }
  }
});

test("async steps must be post-operation", () => {
  assert.throws(() => stepPayload({ type: "X", message: "Update", entity: "lead", stage: 20, mode: "Async" }, ids));
});

test("custom API payload matches the plug-in contract", () => {
  const p = customApiPayload(reg.customApis.find((a) => a.uniqueName === "ctso_RecalculateLeadScore"), "p");
  assert.equal(p.uniquename, "ctso_RecalculateLeadScore");
  assert.equal(p.bindingtype, 0);
  assert.deepEqual(p.CustomAPIRequestParameters.map((r) => [r.uniquename, r.type]), [["LeadId", 12]]);
  assert.deepEqual(p.CustomAPIResponseProperties.map((r) => r.uniquename), ["NewScore", "PreviousScore", "BecameMql"]);
});

// ---- deployment builders ----
import {
  pluginAssemblyPayload, pluginTypePayload, webResourcePayload, resolveFlowPlaceholders, flowPayload, PLUGIN_TYPES
} from "./provision.mjs";
import { readdirSync } from "node:fs";

test("assembly payload is sandboxed, database-stored and needs full identity", () => {
  const p = pluginAssemblyPayload({ name: "Contoso.L2R.Plugins", version: "1.0.0.0", culture: "neutral", publicKeyToken: "ABCDEF0123456789" }, "AAA=");
  assert.equal(p.isolationmode, 2);
  assert.equal(p.sourcetype, 0);
  assert.equal(p.publickeytoken, "abcdef0123456789");
  assert.throws(() => pluginAssemblyPayload({ name: "x" }, "AAA="));
});

test("every registered step and Custom API uses a type the assembly stage creates", () => {
  const known = new Set(PLUGIN_TYPES);
  for (const s of reg.steps) assert.ok(known.has(s.type), s.type);
  for (const a of reg.customApis) assert.ok(known.has(a.pluginType), a.pluginType);
  const p = pluginTypePayload(PLUGIN_TYPES[0], "asm");
  assert.equal(p["pluginassemblyid@odata.bind"], "/pluginassemblies(asm)");
  assert.equal(pluginTypePayload("A.B.Wf", "asm", "Contoso L2R").workflowactivitygroupname, "Contoso L2R");
});

test("web resources are scripts under the ctso_/scripts/ path", () => {
  const files = readdirSync(new URL("../src/WebResources/scripts/", import.meta.url)).filter((f) => f.endsWith(".js"));
  assert.equal(files.length, 4);
  for (const f of files) {
    const p = webResourcePayload(f, "AA==");
    assert.equal(p.webresourcetype, 3);
    assert.match(p.name, /^ctso_\/scripts\/[\w.]+\.js$/);
  }
});

test("flow placeholders resolve from settings, and placeholders in settings are ignored", () => {
  const flow = JSON.parse(readFileSync(new URL("../flows/OpportunityWonOnboarding.json", import.meta.url)));
  const unresolved = resolveFlowPlaceholders(flow, { CustomerOnboardingStarted: "<set me>" });
  assert.equal(unresolved.unresolved.length, 1);
  const resolved = resolveFlowPlaceholders(flow, { CustomerOnboardingStarted: "msdynmkt_customeronboardingstarted_42" });
  assert.equal(resolved.unresolved.length, 0);
  assert.match(JSON.stringify(resolved.flow), /msdynmkt_customeronboardingstarted_42/);
});

test("every flow becomes a modern-flow workflow row with valid clientdata", () => {
  for (const f of readdirSync(new URL("../flows/", import.meta.url))) {
    const flow = JSON.parse(readFileSync(new URL(`../flows/${f}`, import.meta.url)));
    const p = flowPayload(flow);
    assert.equal(p.category, 5);
    const data = JSON.parse(p.clientdata);
    assert.ok(data.properties.definition.triggers, f);
    assert.ok(Object.keys(data.properties.connectionReferences).length > 0, f);
  }
});

test("every settings file covers every environment variable", () => {
  const names = schema.environmentVariables.map((v) => v.schemaName).sort();
  for (const env of ["dev", "test", "uat", "prod"]) {
    const s = JSON.parse(readFileSync(new URL(`./settings/${env}.json`, import.meta.url)));
    assert.deepEqual(s.EnvironmentVariables.map((v) => v.SchemaName).sort(), names, env);
  }
});

test("Custom API privileges use the table's schema-name casing", () => {
  const schemaNames = new Set(schema.tables.map((t) => t.schemaName));
  for (const api of reg.customApis) {
    if (!api.executePrivilege) continue;
    const m = api.executePrivilege.match(/^prv(?:Read|Write|Create|Delete|Append|AppendTo|Assign|Share)(.+)$/);
    assert.ok(m && schemaNames.has(m[1]), `${api.executePrivilege} must end with a table SchemaName`);
  }
});

test("columnDrift only reports a field-security change, keeping the attribute type", () => {
  const live = { "@odata.context": "x", "@odata.type": "#Microsoft.Dynamics.CRM.IntegerAttributeMetadata", MetadataId: "m", LogicalName: "ctso_engagementscore", IsSecured: true };
  const change = columnDrift(live, { schemaName: "ctso_EngagementScore" });
  assert.equal(change.IsSecured, false);
  assert.equal(change["@odata.type"], "#Microsoft.Dynamics.CRM.IntegerAttributeMetadata");
  assert.equal(change["@odata.context"], undefined);
  assert.equal(columnDrift({ ...live, IsSecured: false }, { schemaName: "x" }), null);
  assert.equal(columnDrift(live, { schemaName: "x", secured: true }), null);
});
