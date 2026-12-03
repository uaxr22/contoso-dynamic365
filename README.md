# Contoso Lead-to-Revenue (L2R) on Dynamics 365

Connects **Dynamics 365 Customer Insights – Journeys** to **Dynamics 365 Sales** on one Dataverse
environment. Engagement scores leads, MQLs are handed to sales under an SLA, qualification is gated
on BANT, and closed-won deals start onboarding journeys.

Architecture and design: see the design document (*Lead-to-Revenue Platform on Dynamics 365 —
Architecture & Design*). `Contoso` and the `ctso_` prefix are placeholders.

## Repository layout

| Path | What it holds |
|---|---|
| `src/Contoso.L2R.Plugins/` | C# plug-ins (net462, signed), Custom API, custom workflow activity |
| `src/Contoso.L2R.Plugins/Domain/` | Pure scoring, qualification and business-calendar logic (no SDK) |
| `src/Contoso.L2R.Plugins.Tests/` | xUnit tests for the domain logic (net8.0) |
| `src/WebResources/scripts/` | Form scripts: `shared.js`, `lead.form.js`, `saleshandoff.form.js`, `opportunity.form.js` |
| `src/WebResources/tests/` | Node test-runner tests with a mocked `Xrm`/`formContext` |
| `flows/` | Power Automate cloud flow definitions (solution format) |
| `journeys/journeys-spec.md` | Build sheet for segments, triggers and journeys in Customer Insights – Journeys |
| `schema/schema.json` | Declarative Dataverse schema: choices, tables, columns, relationships, keys, env vars, seed rules |
| `deploy/provision.mjs` | Idempotent Web API deployer: solution, schema, assembly, steps, Custom API, web resources, settings, flows, seed data |
| `deploy/plugin-registration.json` | Plug-in steps, images, Custom API, workflow activity definitions |
| `deploy/settings/*.json` | Deployment settings per environment (env var values, connection references) |
| `.github/workflows/ci-cd.yml` | CI/CD: build, test, deploy Dev from source, export managed, import to Test and Prod |
| `tools/` | Strong-name key generator, settings converter for `pac solution import` |

## Components

**Plug-ins** (all inherit `PluginBase`: tracing, depth guard, error translation)

| Class | Message / table / stage | Purpose |
|---|---|---|
| `ApplyScoringRulePlugin` | Create `ctso_engagementactivity`, pre-op, sync | Stamp points from the active Scoring Rule; link contact-only activity to an open lead |
| `RollupLeadScorePlugin` | Create/Update/Delete `ctso_engagementactivity`, post-op, sync | Recompute score from the ledger, grade, MQL, create Sales Handoff with business-hours SLA |
| `LeadQualificationGatePlugin` | `QualifyLead` on lead, pre-validation, sync | Block qualify until BANT complete and handoff accepted |
| `OpportunityAttributionPlugin` | Create opportunity, pre-op + post-op, sync | Copy journey and score to the opportunity; mark handoff Converted, lead SQL |
| `HandoffStatusPlugin` | Update `ctso_saleshandoff.ctso_status`, pre-op + post-op, sync | Validate transitions; lead → SAL on accept; Recycled + score penalty on reject |
| `HandoffJourneyTriggerPlugin` | Same, post-op, **async** | Fire the *Lead recycled* custom trigger in Customer Insights – Journeys |
| `RecalculateLeadScoreApi` | Custom API `ctso_RecalculateLeadScore` | On-demand / nightly recalculation |
| `CalculateBusinessDueDateActivity` | Custom workflow activity | Business-hours due date for classic workflows |

**Flows:** Handoff SLA escalation · Opportunity won → onboarding · Nightly score decay · Capture journey engagement.

## Build and test

```bash
# C# (needs .NET 8 SDK; plug-in project targets net462 via reference assemblies)
python3 tools/make_snk.py src/Contoso.L2R.Plugins/Contoso.L2R.snk   # or restore your real key
dotnet build src/Contoso.L2R.Plugins -c Release
dotnet test  src/Contoso.L2R.Plugins.Tests

# JavaScript and provisioning payloads (Node 18+)
cd src/WebResources && npm test && npm run lint && cd ../..
node --test deploy/provision.test.mjs
node deploy/provision.mjs --dry-run                     # prints every Web API call without sending it
```

## CI/CD with GitHub Actions

Workflow: `.github/workflows/ci-cd.yml`.

| Job | Runs on | What it does |
|---|---|---|
| **Build and test** | every push and pull request | Builds the signed net462 plug-in assembly, runs C# xUnit tests, JavaScript form tests, provisioning/contract tests and a provisioning dry run, then publishes the assembly and test results as artifacts |
| **Deploy to Dev** | push to `main` when `DEPLOY_ENABLED=true` | Provisions Dev from source with `deploy/provision.mjs` (publisher, solution, schema, assembly, plug-in steps, Custom API, web resources, environment variable values, connection references, flows, scoring rules), stamps the solution version `1.0.<run>.0`, exports managed and unmanaged packages |
| **Deploy to Test** | after Dev | Imports the managed package with `deploy/settings/test.json`, then seeds reference data |
| **Deploy to Production** | after Test | Same as Test with `prod.json`; protect it with required reviewers |

### One-time setup

1. **App registration** in Microsoft Entra ID with a client secret. In each Dataverse environment, add it as an
   **application user** with the *System Administrator* role (needed to register plug-ins and import solutions; use a dedicated deployment identity).
2. **Strong-name key**: `python3 tools/make_snk.py contoso.snk`, then save `base64 -w0 contoso.snk` as the repository
   secret `PLUGIN_SNK_BASE64`. Keep the file somewhere safe; never commit it.
3. **GitHub environments** `dev`, `test`, `prod` (Settings → Environments). In each one:
   - variable `DATAVERSE_URL` (e.g. `https://contoso-dev.crm11.dynamics.com`)
   - variables `DATAVERSE_CLIENT_ID`, `DATAVERSE_TENANT_ID`
   - secret `DATAVERSE_CLIENT_SECRET`
   - for `test` and `prod`: add **required reviewers**.
4. Fill in `deploy/settings/<env>.json`: environment-specific values, connection ids (from make.powerapps.com →
   Connections) and the custom-trigger action names (`TriggerActions`). Values left as `<...>` are skipped safely.
5. Set the repository variable `DEPLOY_ENABLED` to `true`. Until then only *Build and test* runs.
6. Test and Production stay off until the repository variables `TEST_ENABLED` / `PROD_ENABLED` are `true`.

### Current environment mapping

| GitHub environment | Dataverse | Status |
|---|---|---|
| `dev` | Marketing Trial, `https://orgd2e17c14.crm11.dynamics.com` (Sales + Customer Insights – Journeys) | Configured (app user *Contoso-L2R-Deploy*, System Administrator) |
| (previous dev) | Sales Trial, `https://orgf22fa3a6.crm11.dynamics.com` | Superseded; no journeys available there |
| `test` | not yet created | `TEST_ENABLED` not set |
| `prod` | not yet created | `PROD_ENABLED` not set |

### Manual steps that stay manual

- Configure journeys, segments, triggers and emails in Customer Insights – Journeys from `journeys/journeys-spec.md`.
- Attach the web resources to forms and add the command buttons (form XML is not generated here), then let the next
  pipeline run export them inside the solution.
- Flows are created **off** until their connection references and trigger names are set in the settings file.

## Run locally

```bash
az login
node deploy/provision.mjs --url https://<org>.crm11.dynamics.com --settings deploy/settings/dev.json \
  --assembly src/Contoso.L2R.Plugins/bin/Release/net462/Contoso.L2R.Plugins.dll --assembly-info assembly-info.json
node deploy/provision.mjs --dry-run            # prints every Web API call without sending anything
node deploy/provision.mjs --url ... --only schema,webresources   # run selected stages
```

## Known limits and verification status

- The flow JSON was written by hand in the solution format. After import, open each flow once in the designer
  to bind connections and reselect the custom-trigger actions (their names carry an environment-specific suffix).
- Custom-trigger attribute parameter names (`msdynmkt_rejectionreason`, etc.) must match each trigger's generated
  code snippet; adjust if your snippet differs.
- Real-time journeys, segments and emails are configured in the app from the spec; move them between environments
  using solution support where your Customer Insights – Journeys version offers it, otherwise rebuild from the spec.

### Known issue: CI-J event relay in the dev Marketing Trial (open with Microsoft)

The built-in **Lead Created** trigger never reaches journeys in dev. Every lead create fails the system step
`Cxp-BusinessEvent-EventRelay-msdynmkt_leadcreated` with:

> A SASKey has not been configured for ServiceEndpoint orch-engine-eventrelaysvc-cdsevents

The service endpoint is owned by Customer Insights – Journeys, not by this solution, and a full CI-J
uninstall/reinstall (2026-12-03) did not fix it. A Microsoft support ticket is needed (org
`8721923d-06ee-f111-a5de-7c1e526500a6`, example system job `bbd28809-ceee-f111-84e9-0022481b0e51`).

What is **not** affected: custom triggers (*Sales handoff created*, *Lead recycled*, *Customer onboarding started*,
*Engagement captured*, *Lead engagement captured*) run on their own `Cxp-CustomEvent-*` steps, and segment-based
journeys use segment refresh. Both work.

Interim workaround: **J1 Welcome & nurture (interim)** is a segment-based copy of J1 on SEG-01 (one-time journey,
newly added members can start any time). New leads join it at the next segment refresh rather than instantly.
When Microsoft fixes the relay, stop the interim journey; the trigger-based J1 is already live and takes over.

After any CI-J reinstall: emails revert to Draft, custom triggers and journeys are stopped. Re-mark emails
*Ready to send*, *Restart* each trigger, rename the stopped journeys, then *Create a copy* of each with the
original name and publish (reset the start time on segment journeys to a future time).
