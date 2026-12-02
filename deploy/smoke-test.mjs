#!/usr/bin/env node
/**
 * End-to-end smoke test against a live Dataverse environment.
 * Creates a throwaway lead, drives it through scoring -> MQL -> handoff -> qualification,
 * asserts what the plug-ins and Custom API did at each step, then deletes everything it created.
 *
 *   node deploy/smoke-test.mjs --url https://<org>.crm11.dynamics.com
 *
 * Auth: same as provision.mjs (DATAVERSE_CLIENT_ID / _SECRET / _TENANT_ID, or az login).
 */
import { execFileSync } from "node:child_process";

const API = "/api/data/v9.2/";
const STAGE = { Nurture: 100000000, MQL: 100000001, SAL: 100000002, SQL: 100000003 };
const GRADE = { B: 100000001, C: 100000002 };
const HANDOFF = { Pending: 100000000, Accepted: 100000001, Converted: 100000004 };
const TYPE = { WebinarAttended: 100000002, DemoRequest: 100000004 };

async function token(url) {
  const { DATAVERSE_CLIENT_ID: id, DATAVERSE_CLIENT_SECRET: secret, DATAVERSE_TENANT_ID: tenant } = process.env;
  if (id && secret && tenant) {
    const res = await fetch(`https://login.microsoftonline.com/${tenant}/oauth2/v2.0/token`, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ client_id: id, client_secret: secret, grant_type: "client_credentials", scope: `${url}/.default` })
    });
    if (!res.ok) throw new Error(`Token request failed: ${res.status}`);
    return (await res.json()).access_token;
  }
  return execFileSync("az", ["account", "get-access-token", "--resource", url, "--query", "accessToken", "-o", "tsv"], { encoding: "utf8" }).trim();
}

function makeApi(url, bearer) {
  const headers = {
    Authorization: `Bearer ${bearer}`, Accept: "application/json", "Content-Type": "application/json",
    "OData-MaxVersion": "4.0", "OData-Version": "4.0", Prefer: "return=representation"
  };
  const call = async (method, rel, body) => {
    const res = await fetch(url + API + rel, { method, headers, body: body ? JSON.stringify(body) : undefined });
    const text = await res.text();
    const json = text ? JSON.parse(text) : {};
    if (!res.ok) {
      const err = new Error(`${method} ${rel} -> ${res.status}: ${json.error ? json.error.message : text}`);
      err.status = res.status;
      err.dataverseMessage = json.error ? json.error.message : text;
      throw err;
    }
    return json;
  };
  return { get: (r) => call("GET", r), post: (r, b) => call("POST", r, b), patch: (r, b) => call("PATCH", r, b), del: (r) => call("DELETE", r) };
}

let failures = 0;
function check(label, actual, expected) {
  const ok = actual === expected;
  if (!ok) failures++;
  console.log(`${ok ? "PASS" : "FAIL"}  ${label}: ${JSON.stringify(actual)}${ok ? "" : ` (expected ${JSON.stringify(expected)})`}`);
}
function checkTrue(label, cond, detail = "") {
  if (!cond) failures++;
  console.log(`${cond ? "PASS" : "FAIL"}  ${label}${detail ? `: ${detail}` : ""}`);
}

async function main() {
  const i = process.argv.indexOf("--url");
  const url = (i >= 0 ? process.argv[i + 1] : "").replace(/\/$/, "");
  if (!url) throw new Error("Usage: node deploy/smoke-test.mjs --url https://<org>.crm.dynamics.com");
  const api = makeApi(url, await token(url));
  const tag = `smoke-${Date.now()}`;
  const created = { activities: [], handoffs: [], opportunities: [], lead: null };
  const leadCols = "ctso_engagementscore,ctso_leadgrade,ctso_lifecyclestage,ctso_mqldate,statecode";

  try {
    // 1. Lead
    const lead = await api.post("leads", {
      firstname: "Smoke", lastname: tag, subject: `L2R smoke test ${tag}`,
      companyname: "Contoso Smoke Test Ltd", emailaddress1: `${tag}@example.com`
    });
    created.lead = lead.leadid;
    console.log(`Created test lead ${lead.leadid}`);

    // 2. Demo request (40 points) -> score 40, grade C, still nurturing
    created.activities.push((await api.post("ctso_engagementactivities", {
      ctso_name: `${tag} demo request`, ctso_activitytype: TYPE.DemoRequest,
      ctso_points: 999, // must be overwritten by the scoring rule
      "ctso_LeadId@odata.bind": `/leads(${lead.leadid})`
    })).ctso_engagementactivityid);
    let l = await api.get(`leads(${lead.leadid})?$select=${leadCols}`);
    const act = await api.get(`ctso_engagementactivities(${created.activities[0]})?$select=ctso_points,_ctso_scoringruleid_value`);
    check("Scoring rule overrides caller points", act.ctso_points, 40);
    checkTrue("Scoring rule linked", !!act._ctso_scoringruleid_value);
    check("Score after demo request", l.ctso_engagementscore, 40);
    check("Grade after demo request", l.ctso_leadgrade, GRADE.C);
    check("Stage after demo request", l.ctso_lifecyclestage, STAGE.Nurture);

    // 3. Webinar (20 points) -> 60, grade B, MQL, handoff created
    created.activities.push((await api.post("ctso_engagementactivities", {
      ctso_name: `${tag} webinar`, ctso_activitytype: TYPE.WebinarAttended,
      "ctso_LeadId@odata.bind": `/leads(${lead.leadid})`
    })).ctso_engagementactivityid);
    l = await api.get(`leads(${lead.leadid})?$select=${leadCols}`);
    check("Score after webinar", l.ctso_engagementscore, 60);
    check("Grade after webinar", l.ctso_leadgrade, GRADE.B);
    check("Stage after webinar", l.ctso_lifecyclestage, STAGE.MQL);
    checkTrue("MQL date stamped", !!l.ctso_mqldate);

    const handoffs = (await api.get(`ctso_saleshandoffs?$select=ctso_status,ctso_sladueon,ctso_scoreathandoff&$filter=_ctso_leadid_value eq ${lead.leadid}`)).value;
    created.handoffs = handoffs.map((h) => h.ctso_saleshandoffid);
    check("Handoffs created", handoffs.length, 1);
    const handoff = handoffs[0] || {};
    check("Handoff status", handoff.ctso_status, HANDOFF.Pending);
    check("Score at handoff", handoff.ctso_scoreathandoff, 60);
    checkTrue("SLA due date in the future", handoff.ctso_sladueon && new Date(handoff.ctso_sladueon) > new Date(), handoff.ctso_sladueon);

    // 4. Custom API
    const recalc = await api.post("ctso_RecalculateLeadScore", { LeadId: lead.leadid });
    check("Custom API NewScore", recalc.NewScore, 60);
    check("Custom API BecameMql (no second crossing)", recalc.BecameMql, false);

    // 5. Qualification gate blocks: BANT empty and handoff pending
    const qualify = () => api.post(`leads(${lead.leadid})/Microsoft.Dynamics.CRM.QualifyLead`, {
      CreateAccount: false, CreateContact: false, CreateOpportunity: true, Status: 3
    });
    try {
      await qualify();
      checkTrue("Qualify blocked without BANT and accepted handoff", false, "qualification was allowed");
    } catch (e) {
      checkTrue("Qualify blocked without BANT and accepted handoff", /can't be qualified/i.test(e.dataverseMessage || ""), (e.dataverseMessage || "").split("\n")[0]);
    }

    // 6. Accept handoff -> lead SAL
    await api.patch(`ctso_saleshandoffs(${handoff.ctso_saleshandoffid})`, { ctso_status: HANDOFF.Accepted });
    const accepted = await api.get(`ctso_saleshandoffs(${handoff.ctso_saleshandoffid})?$select=ctso_acceptedon`);
    checkTrue("Accepted-on stamped", !!accepted.ctso_acceptedon);
    l = await api.get(`leads(${lead.leadid})?$select=${leadCols}`);
    check("Stage after accept", l.ctso_lifecyclestage, STAGE.SAL);

    // 7. Complete BANT and qualify -> opportunity carries attribution
    await api.patch(`leads(${lead.leadid})`, { budgetstatus: 2, decisionmaker: true, need: 0, purchasetimeframe: 1 });
    const result = await qualify();
    const opp = (result.value || []).find((e) => e["@odata.type"] === "#Microsoft.Dynamics.CRM.opportunity");
    checkTrue("Qualification succeeded and created an opportunity", !!opp);
    if (opp) {
      created.opportunities.push(opp.opportunityid);
      const o = await api.get(`opportunities(${opp.opportunityid})?$select=ctso_scoreatconversion,_ctso_saleshandoffid_value`);
      check("Opportunity score at conversion", o.ctso_scoreatconversion, 60);
      check("Opportunity linked to handoff", o._ctso_saleshandoffid_value, handoff.ctso_saleshandoffid);
      const h = await api.get(`ctso_saleshandoffs(${handoff.ctso_saleshandoffid})?$select=ctso_status`);
      check("Handoff converted", h.ctso_status, HANDOFF.Converted);
      l = await api.get(`leads(${lead.leadid})?$select=${leadCols}`);
      check("Stage after qualify", l.ctso_lifecyclestage, STAGE.SQL);
    }
  } finally {
    // Clean up everything this run created (children first: lead -> activity is restrict-delete).
    const tryDel = async (rel) => { try { await api.del(rel); } catch (e) { console.log(`cleanup: ${e.message}`); } };
    for (const id of created.opportunities) await tryDel(`opportunities(${id})`);
    for (const id of created.activities) await tryDel(`ctso_engagementactivities(${id})`);
    for (const id of created.handoffs) await tryDel(`ctso_saleshandoffs(${id})`);
    if (created.lead) await tryDel(`leads(${created.lead})`);
    console.log("Cleanup done.");
  }

  console.log(failures ? `\n${failures} check(s) failed.` : "\nAll checks passed.");
  process.exit(failures ? 1 : 0);
}

main().catch((e) => { console.error(e.message); process.exit(1); });
