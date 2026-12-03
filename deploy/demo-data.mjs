#!/usr/bin/env node
/**
 * Seeds demo leads that show every stage of the Lead-to-Revenue process. Idempotent: a lead whose
 * email already exists is left alone. All data goes through the real plug-ins, so scores, grades,
 * handoffs and attribution are produced by the deployed logic, not written directly.
 *
 *   node deploy/demo-data.mjs --url https://<org>.crm11.dynamics.com
 *
 * Demo emails use the reserved example.com domain; delete with --remove.
 */
import { execFileSync } from "node:child_process";

const API = "/api/data/v9.2/";
const T = { EmailClick: 100000000, ContentDownload: 100000001, Webinar: 100000002, Pricing: 100000003, Demo: 100000004, Event: 100000005 };
const HANDOFF = { Accepted: 100000001, Rejected: 100000002 };
const REJECT = { BadTiming: 100000001 };
// Standard account industrycode values used by segment SEG-02.
export const INDUSTRY = { DurableManufacturing: 12, Financial: 16, NonDurableRetail: 22 };

export const DEMO_LEADS = [
  {
    key: "alice.morgan", firstname: "Alice", lastname: "Morgan", companyname: "Fabrikam Manufacturing", jobtitle: "Head of Operations",
    journey: "J4 Webinar programme",
    activities: [[T.Webinar, 12], [T.Pricing, 4], [T.Demo, 1]],
    outcome: "pending", // MQL with an open handoff awaiting sales
    industry: INDUSTRY.DurableManufacturing, contact: true // parent contact + account: a SEG-02 "Engaged prospect"
  },
  {
    key: "ben.carter", firstname: "Ben", lastname: "Carter", companyname: "Northwind Traders", jobtitle: "Procurement Director",
    journey: "J1 Welcome & nurture",
    activities: [[T.ContentDownload, 20], [T.Webinar, 9], [T.Demo, 3]],
    outcome: "qualified", // accepted, BANT complete, converted to an opportunity
    industry: INDUSTRY.NonDurableRetail, win: true // opportunity won: SEG-03 customer, onboarding flow + J5
  },
  {
    key: "chloe.davies", firstname: "Chloe", lastname: "Davies", companyname: "Adatum Corporation", jobtitle: "IT Manager",
    journey: "J1 Welcome & nurture",
    activities: [[T.EmailClick, 15], [T.Webinar, 6]],
    outcome: "nurture"
  },
  {
    key: "daniel.evans", firstname: "Daniel", lastname: "Evans", companyname: "Litware Inc.", jobtitle: "CFO",
    journey: "J1 Welcome & nurture",
    activities: [[T.ContentDownload, 10], [T.Pricing, 5], [T.EmailClick, 2]],
    outcome: "nurture"
  },
  {
    key: "emma.foster", firstname: "Emma", lastname: "Foster", companyname: "Tailspin Toys", jobtitle: "Marketing Director",
    journey: "J4 Webinar programme",
    activities: [[T.Demo, 25], [T.Webinar, 18]],
    outcome: "rejected" // sales rejected for bad timing: recycled with half the score
  }
];

export const emailFor = (key) => `${key}@demo.example.com`;
const daysAgo = (n) => new Date(Date.now() - n * 86400000).toISOString();

async function token(url) {
  const { DATAVERSE_CLIENT_ID: id, DATAVERSE_CLIENT_SECRET: secret, DATAVERSE_TENANT_ID: tenant } = process.env;
  if (id && secret && tenant) {
    const res = await fetch(`https://login.microsoftonline.com/${tenant}/oauth2/v2.0/token`, {
      method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" },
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
    "OData-MaxVersion": "4.0", "OData-Version": "4.0",
    Prefer: 'return=representation,odata.include-annotations="OData.Community.Display.V1.FormattedValue"'
  };
  const call = async (method, rel, body) => {
    const res = await fetch(url + API + rel, { method, headers, body: body ? JSON.stringify(body) : undefined });
    const text = await res.text();
    const json = text ? JSON.parse(text) : {};
    if (!res.ok) throw new Error(`${method} ${rel} -> ${res.status}: ${json.error ? json.error.message : text}`);
    return json;
  };
  return { get: (r) => call("GET", r), post: (r, b) => call("POST", r, b), patch: (r, b) => call("PATCH", r, b), del: (r) => call("DELETE", r) };
}

async function seedLead(api, d) {
  const email = emailFor(d.key);
  let lead = (await api.get(`leads?$select=leadid,statecode&$filter=emailaddress1 eq '${email}'`)).value[0];
  let action = "=";
  if (!lead) {
    lead = await api.post("leads", {
      firstname: d.firstname, lastname: d.lastname, companyname: d.companyname, jobtitle: d.jobtitle,
      emailaddress1: email, subject: `${d.companyname} - interest from ${d.journey}`,
      ctso_originatingjourney: d.journey
    });
    for (const [type, ago] of d.activities) {
      await api.post("ctso_engagementactivities", {
        ctso_activitytype: type, ctso_occurredon: daysAgo(ago), ctso_source: d.journey,
        "ctso_LeadId@odata.bind": `/leads(${lead.leadid})`
      });
    }
    action = "+";
  }

  // Bring the lead to its intended outcome; safe to repeat if an earlier run stopped part-way.
  const open = (lead.statecode ?? 0) === 0;
  const handoff = (await api.get(`ctso_saleshandoffs?$select=ctso_saleshandoffid,ctso_status&$filter=_ctso_leadid_value eq ${lead.leadid}&$orderby=createdon desc`)).value[0];
  if (open && d.outcome === "qualified" && handoff) {
    if (handoff.ctso_status !== HANDOFF.Accepted) {
      await api.patch(`ctso_saleshandoffs(${handoff.ctso_saleshandoffid})`, { ctso_status: HANDOFF.Accepted });
    }
    const patch = { budgetstatus: 2, decisionmaker: true, need: 0, purchasetimeframe: 1 };
    // Reuse an existing account of the same name instead of tripping duplicate detection.
    const account = (await api.get(`accounts?$select=accountid&$filter=name eq '${d.companyname.replace(/'/g, "''")}'`)).value[0];
    if (account) patch["parentaccountid@odata.bind"] = `/accounts(${account.accountid})`;
    await api.patch(`leads(${lead.leadid})`, patch);
    await api.post(`leads(${lead.leadid})/Microsoft.Dynamics.CRM.QualifyLead`, {
      CreateAccount: !account, CreateContact: true, CreateOpportunity: true, Status: 3
    });
    if (action === "=") action = "~";
  } else if (open && d.outcome === "rejected" && handoff && handoff.ctso_status !== HANDOFF.Rejected) {
    await api.patch(`ctso_saleshandoffs(${handoff.ctso_saleshandoffid})`, {
      ctso_status: HANDOFF.Rejected, ctso_rejectionreason: REJECT.BadTiming,
      ctso_rejectionnotes: "Budget frozen until next financial year; revisit in Q2."
    });
    if (action === "=") action = "~";
  }

  const l = await api.get(`leads(${lead.leadid})?$select=ctso_engagementscore,ctso_lifecyclestage&$expand=ctso_lead_saleshandoff($select=ctso_status)`);
  const stage = l["ctso_lifecyclestage@OData.Community.Display.V1.FormattedValue"] || l.ctso_lifecyclestage;
  console.log(`${action} ${d.firstname} ${d.lastname} (${d.companyname}): score ${l.ctso_engagementscore}, stage ${stage}, handoffs ${l.ctso_lead_saleshandoff.length}`);
}

const q = (v) => String(v).replace(/'/g, "''");

/** Industry, parent contact and won opportunity, so the journey segments have members. Idempotent. */
async function enrichLead(api, d) {
  if (!d.industry && !d.contact && !d.win) return;
  const lead = (await api.get(`leads?$select=leadid,statecode,_parentcontactid_value&$filter=emailaddress1 eq '${emailFor(d.key)}'`)).value[0];
  if (!lead) return;
  let account = (await api.get(`accounts?$select=accountid,industrycode&$filter=name eq '${q(d.companyname)}'`)).value[0];
  if (!account && d.contact) account = await api.post("accounts", { name: d.companyname, industrycode: d.industry });
  if (account && d.industry && account.industrycode !== d.industry) await api.patch(`accounts(${account.accountid})`, { industrycode: d.industry });
  if (d.contact && account && lead.statecode === 0 && !lead._parentcontactid_value) {
    let contact = (await api.get(`contacts?$select=contactid&$filter=emailaddress1 eq '${emailFor(d.key)}'`)).value[0];
    if (!contact) {
      contact = await api.post("contacts", {
        firstname: d.firstname, lastname: d.lastname, jobtitle: d.jobtitle, emailaddress1: emailFor(d.key),
        "parentcustomerid_account@odata.bind": `/accounts(${account.accountid})`
      });
    }
    await api.patch(`leads(${lead.leadid})`, {
      "parentcontactid@odata.bind": `/contacts(${contact.contactid})`, "parentaccountid@odata.bind": `/accounts(${account.accountid})`
    });
  }
  if (d.win) {
    const opp = (await api.get(`opportunities?$select=opportunityid,statecode&$filter=_originatingleadid_value eq ${lead.leadid}`)).value[0];
    if (opp && opp.statecode === 0) {
      await api.post("WinOpportunity", {
        Status: 3,
        OpportunityClose: { subject: `Won: ${d.companyname}`, "opportunityid@odata.bind": `/opportunities(${opp.opportunityid})` }
      });
    }
  }
  console.log(`  enriched ${d.firstname} ${d.lastname}${d.industry ? `, industry ${d.industry}` : ""}${d.contact ? ", contact" : ""}${d.win ? ", won" : ""}`);
}

async function removeLead(api, d) {
  const lead = (await api.get(`leads?$select=leadid&$filter=emailaddress1 eq '${emailFor(d.key)}'`)).value[0];
  if (!lead) return;
  const opps = (await api.get(`opportunities?$select=opportunityid&$filter=_originatingleadid_value eq ${lead.leadid}`)).value;
  for (const o of opps) await api.del(`opportunities(${o.opportunityid})`);
  for (const a of (await api.get(`ctso_engagementactivities?$select=ctso_engagementactivityid&$filter=_ctso_leadid_value eq ${lead.leadid}`)).value) {
    await api.del(`ctso_engagementactivities(${a.ctso_engagementactivityid})`);
  }
  for (const h of (await api.get(`ctso_saleshandoffs?$select=ctso_saleshandoffid&$filter=_ctso_leadid_value eq ${lead.leadid}`)).value) {
    await api.del(`ctso_saleshandoffs(${h.ctso_saleshandoffid})`);
  }
  await api.del(`leads(${lead.leadid})`);
  console.log(`- removed ${d.firstname} ${d.lastname}`);
}

async function main() {
  const i = process.argv.indexOf("--url");
  const url = (i >= 0 ? process.argv[i + 1] : "").replace(/\/$/, "");
  if (!url) throw new Error("Usage: node deploy/demo-data.mjs --url https://<org>.crm.dynamics.com [--remove]");
  const api = makeApi(url, await token(url));
  const remove = process.argv.includes("--remove");
  for (const d of DEMO_LEADS) await (remove ? removeLead(api, d) : seedLead(api, d));
  if (!remove) for (const d of DEMO_LEADS) await enrichLead(api, d);
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main().catch((e) => { console.error(e.message); process.exit(1); });
}
