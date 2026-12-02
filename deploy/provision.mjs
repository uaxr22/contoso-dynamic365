#!/usr/bin/env node
/**
 * Provisions the Contoso L2R Dataverse schema and registrations from declarative JSON,
 * using the Dataverse Web API. Idempotent: anything that already exists is skipped.
 *
 *   node deploy/provision.mjs --url https://contoso-dev.crm11.dynamics.com \
 *        [--settings deploy/settings/dev.json] [--assembly <dll> --assembly-info <json>] \
 *        [--only solution,schema,assembly,plugins,webresources,settings,flows,data] [--dry-run]
 *
 * Auth: client credentials when DATAVERSE_CLIENT_ID, DATAVERSE_CLIENT_SECRET and DATAVERSE_TENANT_ID
 * are set (CI); otherwise `az account get-access-token` (run `az login` first).
 * Every component is created inside the ContosoL2R solution, so the pipeline can export it as managed.
 */
import { readFileSync, readdirSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { deployUi } from "./ui.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const API = "/api/data/v9.2/";

// ---------- pure payload builders (unit-tested) ----------

const ZERO_ID = "00000000-0000-0000-0000-000000000000";

export const label = (text, lang = 1033) => ({
  "@odata.type": "Microsoft.Dynamics.CRM.Label",
  LocalizedLabels: [{ "@odata.type": "Microsoft.Dynamics.CRM.LocalizedLabel", Label: text, LanguageCode: lang }]
});

const required = (isRequired) => ({
  Value: isRequired ? "ApplicationRequired" : "None",
  CanBeChanged: true,
  ManagedPropertyLogicalName: "canmodifyrequirementlevelsettings"
});

export function globalChoicePayload(choice, lang) {
  return {
    "@odata.type": "Microsoft.Dynamics.CRM.OptionSetMetadata",
    Name: choice.name,
    DisplayName: label(choice.displayName, lang),
    OptionSetType: "Picklist",
    IsGlobal: true,
    Options: choice.options.map(([value, text]) => ({ Value: value, Label: label(text, lang) }))
  };
}

export function columnPayload(col, lang) {
  const base = {
    SchemaName: col.schemaName,
    DisplayName: label(col.displayName, lang),
    RequiredLevel: required(!!col.required),
    IsSecured: !!col.secured
  };
  switch (col.type) {
    case "string":
      return { "@odata.type": "Microsoft.Dynamics.CRM.StringAttributeMetadata", ...base, MaxLength: col.maxLength ?? 100, FormatName: { Value: "Text" } };
    case "memo":
      return { "@odata.type": "Microsoft.Dynamics.CRM.MemoAttributeMetadata", ...base, MaxLength: col.maxLength ?? 2000, Format: "TextArea" };
    case "integer":
      return { "@odata.type": "Microsoft.Dynamics.CRM.IntegerAttributeMetadata", ...base, MinValue: col.min ?? -2147483648, MaxValue: col.max ?? 2147483647, Format: "None" };
    case "datetime":
      return {
        "@odata.type": "Microsoft.Dynamics.CRM.DateTimeAttributeMetadata", ...base,
        Format: col.dateOnly ? "DateOnly" : "DateAndTime",
        DateTimeBehavior: { Value: col.dateOnly ? "DateOnly" : "UserLocal" }
      };
    case "boolean":
      return {
        "@odata.type": "Microsoft.Dynamics.CRM.BooleanAttributeMetadata", ...base,
        DefaultValue: !!col.default,
        OptionSet: {
          "@odata.type": "Microsoft.Dynamics.CRM.BooleanOptionSetMetadata",
          TrueOption: { Value: 1, Label: label("Yes", lang) },
          FalseOption: { Value: 0, Label: label("No", lang) }
        }
      };
    case "choice":
      return {
        "@odata.type": "Microsoft.Dynamics.CRM.PicklistAttributeMetadata", ...base,
        // Dataverse binds a global choice by its MetadataId, not its name.
        "GlobalOptionSet@odata.bind": `/GlobalOptionSetDefinitions(${col.choiceMetadataId ?? ZERO_ID})`
      };
    default:
      throw new Error(`Unsupported column type '${col.type}' on ${col.schemaName}`);
  }
}

export function tablePayload(table, lang) {
  return {
    "@odata.type": "Microsoft.Dynamics.CRM.EntityMetadata",
    SchemaName: table.schemaName,
    DisplayName: label(table.displayName, lang),
    DisplayCollectionName: label(table.pluralName, lang),
    Description: label(table.description, lang),
    OwnershipType: table.ownership,
    IsActivity: false,
    HasActivities: false,
    HasNotes: true,
    ChangeTrackingEnabled: true,
    Attributes: [{
      ...columnPayload({ type: "string", ...table.primaryName, required: true }, lang),
      IsPrimaryName: true
    }]
  };
}

export function relationshipPayload(rel, lang) {
  const cascade = (del) => ({
    Assign: "NoCascade", Share: "NoCascade", Unshare: "NoCascade", Reparent: "NoCascade",
    Merge: rel.referenced === "lead" || rel.referenced === "contact" ? "Cascade" : "NoCascade",
    Delete: del
  });
  return {
    "@odata.type": "Microsoft.Dynamics.CRM.OneToManyRelationshipMetadata",
    SchemaName: rel.schemaName,
    ReferencedEntity: rel.referenced,
    ReferencingEntity: rel.referencing,
    CascadeConfiguration: cascade(rel.delete),
    Lookup: {
      "@odata.type": "Microsoft.Dynamics.CRM.LookupAttributeMetadata",
      AttributeType: "Lookup",
      AttributeTypeName: { Value: "LookupType" },
      SchemaName: rel.lookup,
      DisplayName: label(rel.lookupDisplayName, lang),
      RequiredLevel: required(false)
    }
  };
}

const ENV_TYPES = { String: 100000000, Number: 100000001, Boolean: 100000002, JSON: 100000003 };
export function environmentVariablePayload(v) {
  if (!(v.type in ENV_TYPES)) throw new Error(`Unknown environment variable type ${v.type}`);
  return { schemaname: v.schemaName, displayname: v.displayName, type: ENV_TYPES[v.type], defaultvalue: v.default };
}

const STAGES = new Set([10, 20, 40]);
const IMAGE_TYPES = { Pre: 0, Post: 1, Both: 2 };
export function stepPayload(step, ids) {
  if (!STAGES.has(step.stage)) throw new Error(`Invalid stage ${step.stage} for ${step.type}`);
  if (step.mode === "Async" && step.stage !== 40) throw new Error(`Async steps must be post-operation: ${step.type}`);
  return {
    name: `${step.type}: ${step.message} of ${step.entity} (${step.stage}, ${step.mode})`,
    stage: step.stage,
    mode: step.mode === "Async" ? 1 : 0,
    rank: step.rank ?? 1,
    supporteddeployment: 0,
    asyncautodelete: step.mode === "Async",
    filteringattributes: step.filteringAttributes ?? null,
    "plugintypeid@odata.bind": `/plugintypes(${ids.pluginTypeId})`,
    "sdkmessageid@odata.bind": `/sdkmessages(${ids.messageId})`,
    "sdkmessagefilterid@odata.bind": `/sdkmessagefilters(${ids.filterId})`
  };
}

export function imagePayload(image, step, stepId) {
  // Create post-images read the new id; Update/Delete images read the Target.
  const prop = step.message === "Create" ? "Id" : "Target";
  return {
    name: image.name,
    entityalias: image.name,
    imagetype: IMAGE_TYPES[image.type],
    messagepropertyname: prop,
    attributes: image.attributes,
    "sdkmessageprocessingstepid@odata.bind": `/sdkmessageprocessingsteps(${stepId})`
  };
}

const API_TYPES = { Boolean: 0, DateTime: 1, Decimal: 2, Entity: 3, EntityCollection: 4, EntityReference: 5, Float: 6, Integer: 7, Money: 8, Picklist: 9, String: 10, StringArray: 11, Guid: 12 };
export function customApiPayload(api, pluginTypeId) {
  const t = (name) => {
    if (!(name in API_TYPES)) throw new Error(`Unknown Custom API type ${name}`);
    return API_TYPES[name];
  };
  return {
    uniquename: api.uniqueName,
    name: api.uniqueName,
    displayname: api.displayName,
    description: api.description || api.displayName,
    bindingtype: api.bindingType === "Global" ? 0 : 1,
    isfunction: !!api.isFunction,
    allowedcustomprocessingsteptype: 0,
    executeprivilegename: api.executePrivilege ?? null,
    "PluginTypeId@odata.bind": `/plugintypes(${pluginTypeId})`,
    CustomAPIRequestParameters: api.request.map((p) => ({
      uniquename: p.uniqueName, name: `${api.uniqueName}.${p.uniqueName}`, displayname: p.uniqueName,
      description: p.description || p.uniqueName, type: t(p.type), isoptional: !!p.optional
    })),
    CustomAPIResponseProperties: api.response.map((p) => ({
      uniquename: p.uniqueName, name: `${api.uniqueName}.${p.uniqueName}`, displayname: p.uniqueName,
      description: p.description || p.uniqueName, type: t(p.type)
    }))
  };
}

export const PLUGIN_TYPES = [
  "Contoso.L2R.Plugins.ApplyScoringRulePlugin",
  "Contoso.L2R.Plugins.RollupLeadScorePlugin",
  "Contoso.L2R.Plugins.LeadQualificationGatePlugin",
  "Contoso.L2R.Plugins.OpportunityAttributionPlugin",
  "Contoso.L2R.Plugins.HandoffStatusPlugin",
  "Contoso.L2R.Plugins.HandoffJourneyTriggerPlugin",
  "Contoso.L2R.Plugins.RecalculateLeadScoreApi",
  "Contoso.L2R.Plugins.EscalateHandoffApi"
];

export function pluginAssemblyPayload(info, contentBase64) {
  for (const k of ["name", "version", "culture", "publicKeyToken"]) {
    if (!info[k]) throw new Error(`assembly info is missing '${k}'`);
  }
  return {
    name: info.name, version: info.version, culture: info.culture || "neutral",
    publickeytoken: info.publicKeyToken.toLowerCase(),
    isolationmode: 2,   // Sandbox
    sourcetype: 0,      // Database
    content: contentBase64
  };
}

export function pluginTypePayload(typeName, assemblyId, workflowGroup) {
  const short = typeName.split(".").pop();
  const p = {
    typename: typeName, name: typeName, friendlyname: short,
    "pluginassemblyid@odata.bind": `/pluginassemblies(${assemblyId})`
  };
  if (workflowGroup) { p.workflowactivitygroupname = workflowGroup; p.name = short; }
  return p;
}

export function webResourcePayload(fileName, contentBase64) {
  return {
    name: `ctso_/scripts/${fileName}`,
    displayname: `Contoso L2R - ${fileName}`,
    webresourcetype: 3, // Script (JScript)
    content: contentBase64
  };
}

/** Returns the attribute definition to PUT when the live column's field security differs from the schema, else null. */
export function columnDrift(existing, col) {
  const want = !!col.secured;
  if (!existing || existing.IsSecured === undefined || existing.IsSecured === want) return null;
  const body = Object.fromEntries(Object.entries(existing).filter(([k]) => k === "@odata.type" || !k.startsWith("@")));
  body.IsSecured = want;
  return body;
}

/** Replaces environment-specific placeholders (custom trigger action names) in a flow definition. */
export function resolveFlowPlaceholders(flowJson, triggerActions = {}) {
  let text = JSON.stringify(flowJson);
  const map = {
    "msdynmkt_customeronboardingstarted_REPLACE_WITH_SUFFIX": triggerActions.CustomerOnboardingStarted,
    "msdynmkt_engagementcaptured_REPLACE_WITH_SUFFIX": triggerActions.EngagementCaptured,
    "msdynmkt_leadengagementcaptured_REPLACE_WITH_SUFFIX": triggerActions.LeadEngagementCaptured
  };
  const unresolved = [];
  for (const [placeholder, value] of Object.entries(map)) {
    if (!text.includes(placeholder)) continue;
    if (value && !String(value).startsWith("<")) text = text.split(placeholder).join(value);
    else unresolved.push(placeholder);
  }
  return { flow: JSON.parse(text), unresolved };
}

export function flowPayload(flowJson) {
  return {
    name: flowJson.name,
    description: flowJson.description,
    category: 5,          // Modern flow
    type: 1,              // Definition
    primaryentity: "none",
    clientdata: JSON.stringify({ properties: flowJson.properties, schemaVersion: flowJson.schemaVersion || "1.0.0.0" })
  };
}

// ---------- Web API client ----------

async function getToken(baseUrl) {
  const { DATAVERSE_CLIENT_ID: id, DATAVERSE_CLIENT_SECRET: secret, DATAVERSE_TENANT_ID: tenant } = process.env;
  if (id && secret && tenant) {
    const res = await fetch(`https://login.microsoftonline.com/${tenant}/oauth2/v2.0/token`, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ client_id: id, client_secret: secret, grant_type: "client_credentials", scope: `${baseUrl}/.default` })
    });
    if (!res.ok) throw new Error(`Token request failed: ${res.status} ${await res.text()}`);
    return (await res.json()).access_token;
  }
  return execFileSync("az", ["account", "get-access-token", "--resource", baseUrl, "--query", "accessToken", "-o", "tsv"], { encoding: "utf8" }).trim();
}

async function client(baseUrl, { dryRun, solution }) {
  const token = dryRun ? "dry-run" : await getToken(baseUrl);
  const headers = {
    Authorization: `Bearer ${token}`, Accept: "application/json", "Content-Type": "application/json; charset=utf-8",
    "OData-MaxVersion": "4.0", "OData-Version": "4.0", "MSCRM.SolutionUniqueName": solution
  };
  const call = async (method, relative, body, attempt = 1, opts = {}) => {
    if (dryRun) {
      console.log(`[dry-run] ${method} ${relative}${body ? " " + JSON.stringify(body).slice(0, 140) + "..." : ""}`);
      return method === "GET" ? { value: [] } : { id: "00000000-0000-0000-0000-000000000000" };
    }
    const h = { ...headers };
    if (opts.noSolution) delete h["MSCRM.SolutionUniqueName"];
    if (opts.mergeLabels) h["MSCRM.MergeLabels"] = "true";
    const res = await fetch(baseUrl + API + relative, { method, headers: h, body: body ? JSON.stringify(body) : undefined });
    if ((res.status === 429 || res.status === 503) && attempt <= 5) {
      const wait = Number(res.headers.get("Retry-After") || 5) * 1000;
      await new Promise((r) => setTimeout(r, wait));
      return call(method, relative, body, attempt + 1, opts);
    }
    if (res.status === 404 && method === "GET") return null;
    if (!res.ok) throw new Error(`${method} ${relative} -> ${res.status}: ${await res.text()}`);
    if (res.status === 204) {
      const loc = res.headers.get("OData-EntityId") || "";
      return { id: (loc.match(/\(([0-9a-f-]{36})\)/i) || [])[1] };
    }
    return res.json();
  };
  return {
    dryRun,
    baseUrl,
    get: (r) => call("GET", r),
    post: (r, b, opts) => call("POST", r, b, 1, opts),
    patch: (r, b) => call("PATCH", r, b),
    put: (r, b) => call("PUT", r, b, 1, { mergeLabels: true }),
    del: (r) => call("DELETE", r)
  };
}

const one = (result) => (result && result.value && result.value[0]) || null;
const ZERO = "00000000-0000-0000-0000-000000000000";
const b64 = (file) => readFileSync(file).toString("base64");
const q = (v) => String(v).replace(/'/g, "''");

async function ensureSolution(api, schema) {
  let pub = one(await api.get(`publishers?$select=publisherid&$filter=customizationprefix eq '${schema.publisherPrefix}'`));
  if (!pub) {
    const created = await api.post("publishers", {
      uniquename: "contoso", friendlyname: "Contoso", customizationprefix: schema.publisherPrefix,
      customizationoptionvalueprefix: 10000, description: "Contoso solutions publisher"
    }, { noSolution: true });
    pub = { publisherid: created.id };
    console.log("+ publisher contoso");
  }
  if (!one(await api.get(`solutions?$select=solutionid&$filter=uniquename eq '${schema.solution}'`))) {
    await api.post("solutions", {
      uniquename: schema.solution, friendlyname: "Contoso Lead-to-Revenue", version: "1.0.0.0",
      "publisherid@odata.bind": `/publishers(${pub.publisherid})`
    }, { noSolution: true });
    console.log(`+ solution ${schema.solution}`);
  }
}

async function provisionSchema(api, schema) {
  const lang = schema.languageCode;
  for (const c of schema.globalChoices) {
    if (await api.get(`GlobalOptionSetDefinitions(Name='${c.name}')?$select=Name`)) { console.log(`= choice ${c.name}`); continue; }
    await api.post("GlobalOptionSetDefinitions", globalChoicePayload(c, lang));
    console.log(`+ choice ${c.name}`);
  }
  for (const t of schema.tables) {
    const logical = t.schemaName.toLowerCase();
    if (!(await api.get(`EntityDefinitions(LogicalName='${logical}')?$select=LogicalName`))) {
      await api.post("EntityDefinitions", tablePayload(t, lang));
      console.log(`+ table ${logical}`);
    }
    for (const col of t.columns) await ensureColumn(api, logical, col, lang);
  }
  for (const col of schema.extendColumns) await ensureColumn(api, col.table, col, lang);
  for (const rel of schema.relationships) {
    if (one(await api.get(`RelationshipDefinitions?$select=SchemaName&$filter=SchemaName eq '${rel.schemaName}'`))) continue;
    await api.post("RelationshipDefinitions", relationshipPayload(rel, lang));
    console.log(`+ relationship ${rel.schemaName}`);
  }
  for (const t of schema.tables) {
    for (const key of t.keys ?? []) {
      const logical = t.schemaName.toLowerCase();
      const existing = await api.get(`EntityDefinitions(LogicalName='${logical}')/Keys?$select=SchemaName`);
      if (existing && existing.value.some((k) => k.SchemaName === key.schemaName)) continue;
      await api.post(`EntityDefinitions(LogicalName='${logical}')/Keys`, {
        SchemaName: key.schemaName, DisplayName: label(key.displayName, lang), KeyAttributes: key.attributes
      });
      console.log(`+ key ${key.schemaName}`);
    }
  }
  for (const v of schema.environmentVariables) {
    if (one(await api.get(`environmentvariabledefinitions?$select=schemaname&$filter=schemaname eq '${v.schemaName}'`))) continue;
    await api.post("environmentvariabledefinitions", environmentVariablePayload(v));
    console.log(`+ env var ${v.schemaName}`);
  }
  await api.post("PublishAllXml", {});
}

const choiceIds = new Map();
async function choiceMetadataId(api, name) {
  if (!choiceIds.has(name)) {
    const c = await api.get(`GlobalOptionSetDefinitions(Name='${name}')?$select=MetadataId`);
    if (!c && !api.dryRun) throw new Error(`Global choice ${name} not found`);
    choiceIds.set(name, c && c.MetadataId ? c.MetadataId : ZERO_ID);
  }
  return choiceIds.get(name);
}

async function ensureColumn(api, table, col, lang) {
  const logical = col.schemaName.toLowerCase();
  const existing = await api.get(`EntityDefinitions(LogicalName='${table}')/Attributes(LogicalName='${logical}')`);
  if (existing) {
    const change = columnDrift(existing, col);
    if (change) {
      await api.put(`EntityDefinitions(LogicalName='${table}')/Attributes(${existing.MetadataId})`, change);
      console.log(`~ column ${table}.${logical} (secured: ${change.IsSecured})`);
    }
    return;
  }
  const resolved = col.type === "choice" ? { ...col, choiceMetadataId: await choiceMetadataId(api, col.choice) } : col;
  await api.post(`EntityDefinitions(LogicalName='${table}')/Attributes`, columnPayload(resolved, lang));
  console.log(`+ column ${table}.${logical}`);
}

async function deployAssembly(api, reg, assemblyPath, infoPath) {
  if (!assemblyPath || !infoPath) { console.log("~ assembly: --assembly/--assembly-info not given, skipping"); return; }
  const info = JSON.parse(readFileSync(infoPath, "utf8"));
  const payload = pluginAssemblyPayload(info, b64(assemblyPath));
  const existing = one(await api.get(`pluginassemblies?$select=pluginassemblyid&$filter=name eq '${q(info.name)}'`));
  let assemblyId;
  if (existing) {
    assemblyId = existing.pluginassemblyid;
    await api.patch(`pluginassemblies(${assemblyId})`, { content: payload.content, version: payload.version });
    console.log(`~ updated assembly ${info.name} ${info.version}`);
  } else {
    assemblyId = (await api.post("pluginassemblies", payload)).id;
    console.log(`+ assembly ${info.name} ${info.version}`);
  }
  for (const typeName of PLUGIN_TYPES) {
    if (one(await api.get(`plugintypes?$select=plugintypeid&$filter=typename eq '${typeName}'`))) continue;
    await api.post("plugintypes", pluginTypePayload(typeName, assemblyId));
    console.log(`+ plug-in type ${typeName}`);
  }
  for (const wf of reg.workflowActivities) {
    if (one(await api.get(`plugintypes?$select=plugintypeid&$filter=typename eq '${wf.type}'`))) continue;
    await api.post("plugintypes", { ...pluginTypePayload(wf.type, assemblyId, wf.group), name: wf.friendlyName, friendlyname: wf.friendlyName });
    console.log(`+ workflow activity ${wf.type}`);
  }
}

async function registerPlugins(api, reg) {
  const typeId = async (typename) => {
    const t = one(await api.get(`plugintypes?$select=plugintypeid&$filter=typename eq '${typename}'`));
    if (!t && !api.dryRun) throw new Error(`Plug-in type ${typename} not found. Deploy the assembly first.`);
    return t ? t.plugintypeid : ZERO;
  };
  for (const step of reg.steps) {
    const ids = { pluginTypeId: await typeId(step.type) };
    const msg = one(await api.get(`sdkmessages?$select=sdkmessageid&$filter=name eq '${step.message}'`));
    ids.messageId = msg ? msg.sdkmessageid : ZERO;
    const filter = one(await api.get(`sdkmessagefilters?$select=sdkmessagefilterid&$filter=_sdkmessageid_value eq ${ids.messageId} and primaryobjecttypecode eq '${step.entity}'`));
    ids.filterId = filter ? filter.sdkmessagefilterid : ZERO;

    const payload = stepPayload(step, ids);
    const existing = one(await api.get(`sdkmessageprocessingsteps?$select=sdkmessageprocessingstepid&$filter=name eq '${q(payload.name)}'`));
    if (existing) { console.log(`= step ${payload.name}`); continue; }
    const created = await api.post("sdkmessageprocessingsteps", payload);
    console.log(`+ step ${payload.name}`);
    for (const image of step.images ?? []) await api.post("sdkmessageprocessingstepimages", imagePayload(image, step, created.id));
  }
  for (const capi of reg.customApis) {
    if (one(await api.get(`customapis?$select=customapiid&$filter=uniquename eq '${capi.uniqueName}'`))) continue;
    await api.post("customapis", customApiPayload(capi, await typeId(capi.pluginType)));
    console.log(`+ custom API ${capi.uniqueName}`);
  }
}

async function deployWebResources(api, dir) {
  const files = readdirSync(dir).filter((f) => f.endsWith(".js")).sort();
  const ids = [];
  for (const f of files) {
    const payload = webResourcePayload(f, b64(path.join(dir, f)));
    const existing = one(await api.get(`webresourceset?$select=webresourceid&$filter=name eq '${payload.name}'`));
    if (existing) {
      await api.patch(`webresourceset(${existing.webresourceid})`, { content: payload.content });
      ids.push(existing.webresourceid);
      console.log(`~ web resource ${payload.name}`);
    } else {
      ids.push((await api.post("webresourceset", payload)).id);
      console.log(`+ web resource ${payload.name}`);
    }
  }
  const xml = `<importexportxml><webresources>${ids.map((id) => `<webresource>{${id}}</webresource>`).join("")}</webresources></importexportxml>`;
  await api.post("PublishXml", { ParameterXml: xml });
}

async function applySettings(api, settings) {
  for (const ev of settings.EnvironmentVariables ?? []) {
    if (ev.Value === undefined || ev.Value === "" || String(ev.Value).startsWith("<")) continue;
    const def = one(await api.get(`environmentvariabledefinitions?$select=environmentvariabledefinitionid&$filter=schemaname eq '${ev.SchemaName}'`));
    if (!def) continue;
    const id = def.environmentvariabledefinitionid;
    const val = one(await api.get(`environmentvariablevalues?$select=environmentvariablevalueid&$filter=_environmentvariabledefinitionid_value eq ${id}`));
    if (val) await api.patch(`environmentvariablevalues(${val.environmentvariablevalueid})`, { value: String(ev.Value) });
    else await api.post("environmentvariablevalues", { value: String(ev.Value), "EnvironmentVariableDefinitionId@odata.bind": `/environmentvariabledefinitions(${id})` });
    console.log(`~ env var value ${ev.SchemaName}`);
  }
  for (const cr of settings.ConnectionReferences ?? []) {
    const existing = one(await api.get(`connectionreferences?$select=connectionreferenceid&$filter=connectionreferencelogicalname eq '${cr.LogicalName}'`));
    const connection = cr.ConnectionId && !cr.ConnectionId.startsWith("<") ? { connectionid: cr.ConnectionId } : {};
    if (existing) {
      if (connection.connectionid) {
        try {
          await api.patch(`connectionreferences(${existing.connectionreferenceid})`, connection);
        } catch (e) {
          // Connections belong to people; the deployment identity can only bind ones shared with it.
          console.log(`::warning::Could not bind ${cr.LogicalName}: ${e.message.slice(0, 160)}`);
        }
      }
      continue;
    }
    await api.post("connectionreferences", {
      connectionreferencelogicalname: cr.LogicalName, connectionreferencedisplayname: cr.LogicalName,
      connectorid: cr.ConnectorId, ...connection
    });
    console.log(`+ connection reference ${cr.LogicalName}`);
  }
}

async function deployFlows(api, dir, settings) {
  const connectionsBound = (settings.ConnectionReferences ?? []).every((c) => c.ConnectionId && !c.ConnectionId.startsWith("<"));
  for (const f of readdirSync(dir).filter((x) => x.endsWith(".json")).sort()) {
    const { flow, unresolved } = resolveFlowPlaceholders(JSON.parse(readFileSync(path.join(dir, f), "utf8")), settings.TriggerActions);
    if (unresolved.length) {
      // Dataverse validates trigger/action names on save, so a flow that still points at a
      // Customer Insights - Journeys trigger placeholder can't be saved yet.
      console.log(`~ flow ${flow.name}: skipped until TriggerActions are set (${unresolved.join(", ")})`);
      continue;
    }
    const payload = flowPayload(flow);
    const existing = one(await api.get(`workflows?$select=workflowid,statecode,clientdata&$filter=category eq 5 and name eq '${q(flow.name)}'`));
    let id;
    if (existing) {
      id = existing.workflowid;
      const same = (() => {
        try { return JSON.stringify(JSON.parse(existing.clientdata).properties.definition) === JSON.stringify(flow.properties.definition); }
        catch { return false; }
      })();
      if (same) {
        console.log(`= flow ${flow.name} (${existing.statecode === 1 ? "on" : "off"})`);
        if (existing.statecode === 1 || !connectionsBound) continue;
      } else if (existing.statecode === 1) {
        try {
          await api.patch(`workflows(${id})`, { statecode: 0, statuscode: 1 });
          await api.patch(`workflows(${id})`, { clientdata: payload.clientdata, description: payload.description });
          await api.patch(`workflows(${id})`, { statecode: 1, statuscode: 2 });
          console.log(`~ flow ${flow.name} (updated, still on)`);
        } catch (e) {
          console.log(`::warning::Flow '${flow.name}' is on and could not be updated by the deployment identity: ${e.message.slice(0, 160)}`);
        }
        continue;
      } else {
        try {
          await api.patch(`workflows(${id})`, { clientdata: payload.clientdata, description: payload.description });
          console.log(`~ flow ${flow.name}`);
        } catch {
          // Saving an off flow re-validates its connections; replace the draft instead.
          await api.del(`workflows(${id})`);
          id = (await api.post("workflows", payload)).id;
          console.log(`~ flow ${flow.name} (replaced draft)`);
        }
      }
    } else {
      id = (await api.post("workflows", payload)).id;
      console.log(`+ flow ${flow.name}`);
    }
    if (connectionsBound) {
      try {
        await api.patch(`workflows(${id})`, { statecode: 1, statuscode: 2 });
        console.log(`  turned on`);
      } catch (e) {
        // Turning a flow on needs a caller who can use the bound connections; the deployment
        // identity may not have that right, so report it rather than failing the release.
        console.log(`::warning::Flow '${flow.name}' saved but not turned on: ${e.message.slice(0, 200)}`);
      }
    } else {
      console.log("  left off: bind its connection and turn it on in Power Automate (or bind it in the settings file)");
    }
  }
}

async function seedData(api, schema) {
  for (const [name, type, points] of schema.scoringRules) {
    if (one(await api.get(`ctso_scoringrules?$select=ctso_scoringruleid&$filter=ctso_activitytype eq ${type} and ctso_isactive eq true`))) continue;
    await api.post("ctso_scoringrules", { ctso_name: name, ctso_activitytype: type, ctso_points: points, ctso_isactive: true });
    console.log(`+ scoring rule ${name} (${points})`);
  }
}

export const STAGES_ORDER = ["solution", "schema", "assembly", "plugins", "webresources", "ui", "settings", "flows", "data"];

async function main(argv) {
  const arg = (name) => { const i = argv.indexOf(name); return i >= 0 ? argv[i + 1] : undefined; };
  const url = (arg("--url") || "").replace(/\/$/, "");
  const dryRun = argv.includes("--dry-run");
  const only = arg("--only") ? arg("--only").split(",") : STAGES_ORDER;
  for (const s of only) if (!STAGES_ORDER.includes(s)) throw new Error(`Unknown stage '${s}'. Use: ${STAGES_ORDER.join(",")}`);
  if (!url && !dryRun) throw new Error("Usage: node deploy/provision.mjs --url https://<org>.crm.dynamics.com [--settings file] [--assembly dll --assembly-info json] [--only stages] [--dry-run]");

  const root = path.join(here, "..");
  const schema = JSON.parse(readFileSync(path.join(root, "schema", "schema.json"), "utf8"));
  const reg = JSON.parse(readFileSync(path.join(here, "plugin-registration.json"), "utf8"));
  const settings = arg("--settings") ? JSON.parse(readFileSync(arg("--settings"), "utf8")) : {};
  const api = await client(url || "https://dry-run.crm.dynamics.com", { dryRun, solution: schema.solution });

  const run = {
    solution: () => ensureSolution(api, schema),
    schema: () => provisionSchema(api, schema),
    assembly: () => deployAssembly(api, reg, arg("--assembly"), arg("--assembly-info")),
    plugins: () => registerPlugins(api, reg),
    webresources: () => deployWebResources(api, path.join(root, "src", "WebResources", "scripts")),
    ui: () => (api.dryRun ? console.log("~ ui: skipped in dry run (needs live forms)") : deployUi(api)),
    settings: () => applySettings(api, settings),
    flows: () => deployFlows(api, path.join(root, "flows"), settings),
    data: () => seedData(api, schema)
  };
  for (const stage of STAGES_ORDER) {
    if (!only.includes(stage)) continue;
    console.log(`\n== ${stage}`);
    await run[stage]();
  }
  console.log("\nDone.");
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2)).catch((e) => { console.error(e.message); process.exit(1); });
}
