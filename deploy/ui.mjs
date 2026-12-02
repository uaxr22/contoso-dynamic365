/**
 * User-interface provisioning for the Contoso L2R solution:
 *  - FormXML changes on the Lead, Opportunity and Sales Handoff main forms (fields, engagement
 *    subgrid, form libraries and event handlers);
 *  - a model-driven app "Contoso Lead-to-Revenue" with its own site map.
 * The FormXML transforms are pure functions (unit-tested); deployUi() applies them over the Web API.
 * Every change is idempotent: elements are keyed by stable names and deterministic ids.
 */
import { DOMParser, XMLSerializer } from "@xmldom/xmldom";
import { createHash } from "node:crypto";

// ---------- helpers ----------

/** Deterministic GUID from a string, so re-runs produce the same ids. */
export function stableGuid(seed) {
  const h = createHash("sha1").update(`contoso-l2r:${seed}`).digest("hex");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-5${h.slice(13, 16)}-a${h.slice(17, 20)}-${h.slice(20, 32)}`.toUpperCase();
}

const CLASS = {
  integer: "{C6D124CA-7EDA-4A60-AEA9-7FB8D318B68F}",
  choice: "{3EF39988-22BB-4F0B-BBBE-64B5A3748AEE}",
  datetime: "{5B773807-9FB2-42DB-97C3-7A91EFF8ADFF}",
  string: "{4273EDBD-AC1D-40D3-9FB2-095C621B552D}",
  memo: "{E0DECE4B-6FC8-4A8F-A065-082708572369}",
  lookup: "{270BD3DB-D9AF-4782-9025-509E298DEC0A}",
  boolean: "{67FAC785-CD58-4F9F-ABB3-4B7DDC6ED5ED}",
  subgrid: "{E7A81278-8635-4D9E-8D4D-59480B391C5B}"
};

const esc = (s) => String(s).replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;");
const lbl = (text) => `<labels><label description="${esc(text)}" languagecode="1033" /></labels>`;

function fieldCell(formKey, f) {
  return `<cell id="{${stableGuid(`${formKey}:cell:${f.name}`)}}">${lbl(f.label)}` +
    `<control id="${f.name}" classid="${CLASS[f.type]}" datafieldname="${f.name}" disabled="${f.readOnly ? "true" : "false"}" /></cell>`;
}

/** A section of fields laid out two per row. */
export function fieldSectionXml(formKey, name, title, fields) {
  const rows = [];
  for (let i = 0; i < fields.length; i += 2) {
    rows.push(`<row>${fields.slice(i, i + 2).map((f) => fieldCell(formKey, f)).join("")}</row>`);
  }
  return `<section name="${name}" id="{${stableGuid(`${formKey}:section:${name}`)}}" IsUserDefined="1" showlabel="true" showbar="false" columns="2" labelwidth="115" celllabelalignment="Left" celllabelposition="Left">` +
    `${lbl(title)}<rows>${rows.join("")}</rows></section>`;
}

export function subgridSectionXml(formKey, name, title, grid) {
  const span = 6;
  const params = `<parameters><RecordsPerPage>5</RecordsPerPage><AutoExpand>Fixed</AutoExpand><EnableQuickFind>false</EnableQuickFind>` +
    `<EnableViewPicker>false</EnableViewPicker><EnableJumpBar>false</EnableJumpBar><ChartGridMode>Grid</ChartGridMode>` +
    `<TargetEntityType>${grid.entity}</TargetEntityType><RelationshipName>${grid.relationship}</RelationshipName>` +
    `<ViewId>{${grid.viewId}}</ViewId><IsUserView>false</IsUserView></parameters>`;
  const cell = `<cell id="{${stableGuid(`${formKey}:cell:${grid.id}`)}}" colspan="2" rowspan="${span}" showlabel="true">${lbl(title)}` +
    `<control id="${grid.id}" classid="${CLASS.subgrid}" indicationOfSubgrid="true">${params}</control></cell>`;
  const rows = [`<row>${cell}</row>`, ...Array.from({ length: span - 1 }, () => "<row />")];
  return `<section name="${name}" id="{${stableGuid(`${formKey}:section:${name}`)}}" IsUserDefined="1" showlabel="true" showbar="false" columns="1">` +
    `${lbl(title)}<rows>${rows.join("")}</rows></section>`;
}

export function tabXml(formKey, name, title, sectionsXml) {
  return `<tab name="${name}" id="{${stableGuid(`${formKey}:tab:${name}`)}}" IsUserDefined="1" expanded="true" showlabel="true" verticallayout="true">` +
    `${lbl(title)}<columns><column width="100%"><sections>${sectionsXml.join("")}</sections></column></columns></tab>`;
}

// ---------- FormXML transforms ----------

const parse = (xml) => new DOMParser().parseFromString(xml, "text/xml");
const serialize = (doc) => new XMLSerializer().serializeToString(doc);
const children = (el, name) => Array.from(el.childNodes).filter((n) => n.nodeType === 1 && (!name || n.nodeName === name));
const fragment = (doc, xml) => doc.importNode(parse(`<x>${xml}</x>`).documentElement, true);
const findByName = (doc, tag, name) => Array.from(doc.getElementsByTagName(tag)).find((e) => e.getAttribute("name") === name);

// FormXML child order of <form>: elements that come after <events> / <formLibraries>.
const AFTER_EVENTS = ["clientresources", "formLibraries", "Navigation", "DisplayConditions", "externaldependencies", "controlDescriptions"];
const AFTER_LIBRARIES = AFTER_EVENTS.slice(2);

function insertBeforeFirst(form, node, followerNames) {
  const follower = children(form).find((c) => followerNames.includes(c.nodeName));
  if (follower) form.insertBefore(node, follower); else form.appendChild(node);
}

/** Adds a tab after the existing tabs unless a tab with that name already exists. */
export function addTab(formXml, name, tabXmlString) {
  const doc = parse(formXml);
  if (findByName(doc, "tab", name)) return formXml;
  const tabs = doc.getElementsByTagName("tabs")[0];
  if (!tabs) throw new Error("FormXML has no <tabs>");
  for (const t of children(fragment(doc, tabXmlString))) tabs.appendChild(t);
  return serialize(doc);
}

/** Adds a section to the first column of the first tab, unless it already exists. */
export function addSectionToFirstTab(formXml, name, sectionXmlString) {
  const doc = parse(formXml);
  if (findByName(doc, "section", name)) return formXml;
  const sections = doc.getElementsByTagName("tab")[0]?.getElementsByTagName("sections")[0];
  if (!sections) throw new Error("FormXML has no tab with sections");
  for (const s of children(fragment(doc, sectionXmlString))) sections.appendChild(s);
  return serialize(doc);
}

/** Ensures the given libraries are registered on the form, in order. */
export function addLibraries(formXml, libraryNames) {
  const doc = parse(formXml);
  const form = doc.documentElement;
  let libs = children(form, "formLibraries")[0];
  if (!libs) {
    libs = doc.createElement("formLibraries");
    insertBeforeFirst(form, libs, AFTER_LIBRARIES);
  }
  const existing = new Set(children(libs, "Library").map((l) => l.getAttribute("name")));
  for (const name of libraryNames) {
    if (existing.has(name)) continue;
    const lib = doc.createElement("Library");
    lib.setAttribute("name", name);
    lib.setAttribute("libraryUniqueId", `{${stableGuid(`lib:${name}`)}}`);
    libs.appendChild(lib);
    existing.add(name);
  }
  return serialize(doc);
}

/**
 * Ensures an event handler exists. `event` is "onload" or "onchange"; onchange needs `attribute`.
 * Existing handlers (including Microsoft's) are kept.
 */
export function addHandler(formXml, { event, attribute, functionName, libraryName }) {
  const doc = parse(formXml);
  const form = doc.documentElement;
  let events = children(form, "events")[0];
  if (!events) {
    events = doc.createElement("events");
    insertBeforeFirst(form, events, AFTER_EVENTS);
  }
  let ev = children(events, "event").find((e) =>
    e.getAttribute("name") === event && (event !== "onchange" || e.getAttribute("attribute") === attribute));
  if (!ev) {
    ev = doc.createElement("event");
    ev.setAttribute("name", event);
    ev.setAttribute("application", "false");
    ev.setAttribute("active", "false");
    if (attribute) ev.setAttribute("attribute", attribute);
    events.appendChild(ev);
  }
  let handlers = children(ev, "Handlers")[0];
  if (!handlers) { handlers = doc.createElement("Handlers"); ev.appendChild(handlers); }
  const exists = children(handlers, "Handler").some((h) =>
    h.getAttribute("functionName") === functionName && h.getAttribute("libraryName") === libraryName);
  if (!exists) {
    const h = doc.createElement("Handler");
    h.setAttribute("functionName", functionName);
    h.setAttribute("libraryName", libraryName);
    h.setAttribute("handlerUniqueId", `{${stableGuid(`handler:${event}:${attribute || ""}:${functionName}`)}}`);
    h.setAttribute("enabled", "true");
    h.setAttribute("parameters", "");
    h.setAttribute("passExecutionContext", "true");
    handlers.appendChild(h);
  }
  return serialize(doc);
}

// ---------- what each form gets ----------

const SHARED = "ctso_/scripts/shared.js";

export function leadFormXml(formXml, engagementViewId) {
  const key = "lead";
  const insights = fieldSectionXml(key, "ctso_marketing_score", "Engagement", [
    { name: "ctso_engagementscore", label: "Engagement score", type: "integer", readOnly: true },
    { name: "ctso_leadgrade", label: "Lead grade", type: "choice", readOnly: true },
    { name: "ctso_lifecyclestage", label: "Lifecycle stage", type: "choice" },
    { name: "ctso_mqldate", label: "MQL date", type: "datetime", readOnly: true },
    { name: "ctso_lastengagedon", label: "Last engaged on", type: "datetime", readOnly: true },
    { name: "ctso_originatingjourney", label: "Originating journey", type: "string" }
  ]);
  const grid = subgridSectionXml(key, "ctso_marketing_activity", "Engagement history", {
    id: "ctso_engagement_subgrid", entity: "ctso_engagementactivity",
    relationship: "ctso_lead_engagementactivity", viewId: engagementViewId
  });
  let xml = addTab(formXml, "ctso_marketing", tabXml(key, "ctso_marketing", "Marketing insights", [insights, grid]));
  xml = addLibraries(xml, [SHARED, "ctso_/scripts/lead.form.js"]);
  xml = addHandler(xml, { event: "onload", functionName: "Contoso.L2R.Lead.onLoad", libraryName: "ctso_/scripts/lead.form.js" });
  xml = addHandler(xml, { event: "onchange", attribute: "ctso_lifecyclestage", functionName: "Contoso.L2R.Lead.onLifecycleChange", libraryName: "ctso_/scripts/lead.form.js" });
  return xml;
}

export function opportunityFormXml(formXml) {
  const section = fieldSectionXml("opportunity", "ctso_attribution", "Marketing attribution", [
    { name: "ctso_originatingjourney", label: "Originating journey", type: "string", readOnly: true },
    { name: "ctso_scoreatconversion", label: "Score at conversion", type: "integer", readOnly: true },
    { name: "ctso_saleshandoffid", label: "Sales handoff", type: "lookup", readOnly: true }
  ]);
  let xml = addSectionToFirstTab(formXml, "ctso_attribution", section);
  xml = addLibraries(xml, ["ctso_/scripts/opportunity.form.js"]);
  xml = addHandler(xml, { event: "onload", functionName: "Contoso.L2R.Opportunity.onLoad", libraryName: "ctso_/scripts/opportunity.form.js" });
  return xml;
}

export function handoffFormXml(formXml) {
  const details = fieldSectionXml("handoff", "ctso_handoff_details", "Handoff", [
    { name: "ctso_leadid", label: "Lead", type: "lookup", readOnly: true },
    { name: "ctso_status", label: "Status", type: "choice" },
    { name: "ctso_sladueon", label: "SLA due on", type: "datetime", readOnly: true },
    { name: "ctso_acceptedon", label: "Accepted on", type: "datetime", readOnly: true },
    { name: "ctso_scoreathandoff", label: "Score at handoff", type: "integer", readOnly: true },
    { name: "ctso_escalated", label: "Escalated", type: "boolean", readOnly: true }
  ]);
  const rejection = fieldSectionXml("handoff", "ctso_handoff_rejection", "Rejection", [
    { name: "ctso_rejectionreason", label: "Rejection reason", type: "choice" },
    { name: "ctso_rejectionnotes", label: "Rejection notes", type: "memo" }
  ]);
  let xml = addSectionToFirstTab(formXml, "ctso_handoff_details", details);
  xml = addSectionToFirstTab(xml, "ctso_handoff_rejection", rejection);
  xml = addLibraries(xml, [SHARED, "ctso_/scripts/saleshandoff.form.js"]);
  xml = addHandler(xml, { event: "onload", functionName: "Contoso.L2R.Handoff.onLoad", libraryName: "ctso_/scripts/saleshandoff.form.js" });
  xml = addHandler(xml, { event: "onchange", attribute: "ctso_status", functionName: "Contoso.L2R.Handoff.onStatusChange", libraryName: "ctso_/scripts/saleshandoff.form.js" });
  return xml;
}

export function simpleFieldsFormXml(entityKey, sectionName, title, fields) {
  return (formXml) => addSectionToFirstTab(formXml, sectionName, fieldSectionXml(entityKey, sectionName, title, fields));
}

const ACTIVITY_FORM = simpleFieldsFormXml("engagement", "ctso_engagement_details", "Engagement", [
  { name: "ctso_activitytype", label: "Activity type", type: "choice" },
  { name: "ctso_occurredon", label: "Occurred on", type: "datetime" },
  { name: "ctso_leadid", label: "Lead", type: "lookup" },
  { name: "ctso_contactid", label: "Contact", type: "lookup" },
  { name: "ctso_points", label: "Points", type: "integer", readOnly: true },
  { name: "ctso_scoringruleid", label: "Scoring rule", type: "lookup", readOnly: true },
  { name: "ctso_source", label: "Source", type: "string" }
]);

const RULE_FORM = simpleFieldsFormXml("scoringrule", "ctso_rule_details", "Rule", [
  { name: "ctso_activitytype", label: "Activity type", type: "choice" },
  { name: "ctso_points", label: "Points", type: "integer" },
  { name: "ctso_isactive", label: "Active", type: "boolean" },
  { name: "ctso_validfrom", label: "Valid from", type: "datetime" },
  { name: "ctso_validto", label: "Valid to", type: "datetime" }
]);

// ---------- app ----------

export const APP = { uniqueName: "ctso_LeadToRevenue", name: "Contoso Lead-to-Revenue" };
export const APP_ENTITIES = ["lead", "opportunity", "contact", "account", "ctso_saleshandoff", "ctso_engagementactivity", "ctso_scoringrule"];

export function siteMapXml() {
  const sub = (id, entity) => `<SubArea Id="${id}" Entity="${entity}" />`;
  return `<SiteMap IntroducedVersion="7.0.0.0">` +
    `<Area Id="ctso_area_l2r" ShowGroups="true"><Titles><Title LCID="1033" Title="Lead to Revenue" /></Titles>` +
    `<Group Id="ctso_grp_sales" IsProfile="false"><Titles><Title LCID="1033" Title="Sales" /></Titles>` +
    sub("ctso_sub_leads", "lead") + sub("ctso_sub_opps", "opportunity") + sub("ctso_sub_accounts", "account") + sub("ctso_sub_contacts", "contact") +
    `</Group>` +
    `<Group Id="ctso_grp_handoff" IsProfile="false"><Titles><Title LCID="1033" Title="Marketing handoff" /></Titles>` +
    sub("ctso_sub_handoffs", "ctso_saleshandoff") + sub("ctso_sub_engagement", "ctso_engagementactivity") +
    `</Group>` +
    `<Group Id="ctso_grp_settings" IsProfile="false"><Titles><Title LCID="1033" Title="Settings" /></Titles>` +
    sub("ctso_sub_rules", "ctso_scoringrule") +
    `</Group></Area></SiteMap>`;
}

// ---------- Web API application ----------

const one = (r) => (r && r.value && r.value[0]) || null;

async function mainForms(api, entity) {
  const r = await api.get(`systemforms?$select=formid,name,formxml&$filter=objecttypecode eq '${entity}' and type eq 2 and formactivationstate eq 1`);
  return (r && r.value) || [];
}

async function updateForms(api, entity, transform, onlyNames) {
  const all = await mainForms(api, entity);
  let forms = onlyNames ? all.filter((f) => onlyNames.includes(f.name)) : all;
  if (!forms.length && all.length) forms = [all[0]]; // fall back to the first active main form
  const ids = [];
  for (const f of forms) {
    const next = transform(f.formxml);
    if (next === f.formxml) { console.log(`= form ${entity} "${f.name}"`); continue; }
    await api.patch(`systemforms(${f.formid})`, { formxml: next });
    ids.push(f.formid);
    console.log(`~ form ${entity} "${f.name}"`);
  }
  return ids;
}

async function defaultViewId(api, entity) {
  const v = one(await api.get(`savedqueries?$select=savedqueryid&$filter=returnedtypecode eq '${entity}' and querytype eq 0 and isdefault eq true`));
  return v ? v.savedqueryid : stableGuid(`view:${entity}`);
}

async function ensureApp(api) {
  let app = one(await api.get(`appmodules?$select=appmoduleid&$filter=uniquename eq '${APP.uniqueName}'`));
  if (!app) {
    const created = await api.post("appmodules", {
      name: APP.name, uniquename: APP.uniqueName,
      description: "Marketing-to-sales handoff, lead scoring and attribution",
      webresourceid: "953b9fac-1e5e-e611-80d6-00155ded156f", // default app icon
      clienttype: 4, // Unified Interface
      navigationtype: 0
    });
    app = { appmoduleid: created.id };
    console.log(`+ app ${APP.name}`);
  }
  const appId = app.appmoduleid;

  let sitemap = one(await api.get(`sitemaps?$select=sitemapid&$filter=sitemapnameunique eq '${APP.uniqueName}'`));
  if (!sitemap) {
    const created = await api.post("sitemaps", {
      sitemapname: APP.name, sitemapnameunique: APP.uniqueName, isappaware: true, sitemapxml: siteMapXml()
    });
    sitemap = { sitemapid: created.id };
    console.log("+ site map");
  } else {
    await api.patch(`sitemaps(${sitemap.sitemapid})`, { sitemapxml: siteMapXml() });
  }

  const components = [{ "@odata.type": "Microsoft.Dynamics.CRM.sitemap", sitemapid: sitemap.sitemapid }];
  for (const e of APP_ENTITIES) {
    const md = await api.get(`EntityDefinitions(LogicalName='${e}')?$select=MetadataId`);
    if (md) components.push({ "@odata.type": "Microsoft.Dynamics.CRM.entity", entityid: md.MetadataId });
  }
  await api.post("AddAppComponents", { AppId: appId, Components: components });

  // Make the app available to the roles that use it.
  for (const roleName of ["System Administrator", "Sales Manager", "Salesperson", "Marketing Manager"]) {
    const role = one(await api.get(`roles?$select=roleid&$filter=name eq '${roleName}' and _parentroleid_value eq null`));
    if (!role) continue;
    try {
      await api.post(`appmodules(${appId})/appmoduleroles_association/$ref`, { "@odata.id": `${api.baseUrl}/api/data/v9.2/roles(${role.roleid})` });
    } catch (e) {
      if (!/duplicate|already/i.test(e.message)) throw e;
    }
  }
  return { appId, sitemapId: sitemap.sitemapid };
}

export async function deployUi(api) {
  const formIds = [];
  const engagementView = await defaultViewId(api, "ctso_engagementactivity");
  formIds.push(...await updateForms(api, "lead", (x) => leadFormXml(x, engagementView), ["Lead"]));
  formIds.push(...await updateForms(api, "opportunity", opportunityFormXml, ["Opportunity"]));
  formIds.push(...await updateForms(api, "ctso_saleshandoff", handoffFormXml));
  formIds.push(...await updateForms(api, "ctso_engagementactivity", ACTIVITY_FORM));
  formIds.push(...await updateForms(api, "ctso_scoringrule", RULE_FORM));

  const { appId, sitemapId } = await ensureApp(api);

  const entities = ["lead", "opportunity", "ctso_saleshandoff", "ctso_engagementactivity", "ctso_scoringrule"]
    .map((e) => `<entity>${e}</entity>`).join("");
  try {
    await api.post("PublishXml", { ParameterXml: `<importexportxml><entities>${entities}</entities></importexportxml>` });
    await api.post("PublishXml", {
      ParameterXml: `<importexportxml><sitemaps><sitemap>{${sitemapId}}</sitemap></sitemaps><appmodules><appmodule>{${appId}}</appmodule></appmodules></importexportxml>`
    });
  } catch (e) {
    console.log(`  targeted app publish failed (${e.message.slice(0, 120)}); publishing all customizations`);
    await api.post("PublishAllXml", {});
  }

  try {
    const validation = await api.get(`ValidateApp(AppModuleId=${appId})`);
    const issues = validation && validation.AppValidationResponse && validation.AppValidationResponse.ValidationIssueList;
    for (const i of issues || []) console.log(`  app validation: ${i.ErrorType} ${i.Message}`);
  } catch (e) {
    console.log(`  app validation unavailable: ${e.message.slice(0, 120)}`);
  }
  console.log(`~ published ${formIds.length} form(s) and app ${APP.name}`);
}
