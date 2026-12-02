// Run with: npm test   (Node 18+, uses the built-in node:test runner)
"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

// Load the web resources the way the form does: same global scope, shared.js first.
function loadScripts(xrm) {
    const sandbox = { console, Promise, Date, Xrm: xrm };
    vm.createContext(sandbox);
    for (const file of ["shared.js", "lead.form.js", "saleshandoff.form.js", "opportunity.form.js"]) {
        const code = fs.readFileSync(path.join(__dirname, "..", "scripts", file), "utf8");
        vm.runInContext(code, sandbox, { filename: file });
    }
    return sandbox.Contoso.L2R;
}

// Minimal formContext mock.
function mockForm(values, formType = 2) {
    const notifications = {};
    const attrs = {};
    const controls = {};
    for (const [name, value] of Object.entries(values)) {
        attrs[name] = {
            value, required: "none",
            getValue() { return this.value; },
            setValue(v) { this.value = v; },
            setRequiredLevel(l) { this.required = l; }
        };
        controls[name] = {
            disabled: false, visible: true, focused: false,
            setDisabled(d) { this.disabled = d; },
            setVisible(v) { this.visible = v; },
            setFocus() { this.focused = true; }
        };
    }
    const sections = { ctso_attribution: { visible: true, setVisible(v) { this.visible = v; } } };
    return {
        notifications, attrs, controls, sections, saved: 0,
        getAttribute: (n) => attrs[n] || null,
        getControl: (n) => controls[n] || null,
        data: {
            entity: { getId: () => "{5A1E0000-0000-0000-0000-000000000001}" },
            save() { this.parent.saved++; return Promise.resolve(); },
            refresh: () => Promise.resolve()
        },
        ui: {
            getFormType: () => formType,
            setFormNotification: (text, level, id) => { notifications[id] = { text, level }; },
            clearFormNotification: (id) => { delete notifications[id]; },
            controls: { forEach: (fn) => Object.values(controls).forEach(fn) },
            tabs: { get: (t) => (t === "summary" ? { sections: { get: (s) => sections[s] } } : null) }
        }
    };
}
function withParent(form) { form.data.parent = form; return form; }
const ctx = (form) => ({ getFormContext: () => form });

function mockXrm(handoffs = []) {
    const calls = { execute: [], alerts: [], confirms: [] };
    return {
        calls,
        WebApi: {
            retrieveMultipleRecords: () => Promise.resolve({ entities: handoffs }),
            online: {
                execute: (req) => {
                    calls.execute.push(req);
                    return Promise.resolve({ ok: true, json: () => Promise.resolve({ PreviousScore: 55, NewScore: 65, BecameMql: true }) });
                }
            }
        },
        Utility: { showProgressIndicator() {}, closeProgressIndicator() {} },
        Navigation: {
            openAlertDialog: (o) => { calls.alerts.push(o); return Promise.resolve(); },
            openErrorDialog: (o) => { calls.alerts.push(o); return Promise.resolve(); },
            openConfirmDialog: (o) => { calls.confirms.push(o); return Promise.resolve({ confirmed: true }); }
        }
    };
}

test("shared.slaText formats time left and breaches", () => {
    const L2R = loadScripts(mockXrm());
    const now = new Date("2026-12-02T10:00:00Z");
    assert.equal(L2R.Shared.slaText(new Date("2026-12-02T12:30:00Z"), now), "2h 30m left to accept");
    assert.equal(L2R.Shared.slaText(new Date("2026-12-02T09:45:00Z"), now), "SLA breached 15m ago");
    assert.equal(L2R.Shared.slaText(null, now), "no SLA set");
});

test("lead: grade drives notification level", () => {
    const L2R = loadScripts(mockXrm());
    assert.equal(L2R.Lead._scoreNotification(100000000, 85).level, "INFO");
    assert.equal(L2R.Lead._scoreNotification(100000003, 10).level, "WARNING");
    assert.equal(L2R.Lead._scoreNotification(null, 0), null);
});

test("lead: BANT required once lead is MQL or later", () => {
    const L2R = loadScripts(mockXrm());
    assert.equal(L2R.Lead._bantRequiredLevel(100000001), "required");
    assert.equal(L2R.Lead._bantRequiredLevel(100000000), "recommended");
});

test("lead: custom API request is well formed", () => {
    const L2R = loadScripts(mockXrm());
    const req = L2R.Lead._buildRecalculateRequest("{ABC-123}");
    assert.equal(req.LeadId, "abc-123");
    assert.equal(req.getMetadata().parameterTypes.LeadId.typeName, "Edm.Guid");
    const meta = req.getMetadata();
    assert.equal(meta.operationName, "ctso_RecalculateLeadScore");
    assert.equal(meta.operationType, 0);
    assert.equal(meta.boundParameter, null);
});

test("lead: onLoad locks score fields, sets BANT and shows pending handoff", async () => {
    const due = new Date(Date.now() - 60 * 60000).toISOString(); // breached 1h ago
    const L2R = loadScripts(mockXrm([{ ctso_sladueon: due, ctso_status: 100000000 }]));
    const form = withParent(mockForm({
        ctso_engagementscore: 72, ctso_leadgrade: 100000001, ctso_mqldate: null, ctso_lifecyclestage: 100000001,
        budgetstatus: null, decisionmaker: null, need: null, purchasetimeframe: null
    }));
    await L2R.Lead.onLoad(ctx(form));
    assert.equal(form.controls.ctso_engagementscore.disabled, true);
    assert.equal(form.attrs.budgetstatus.required, "required");
    assert.match(form.notifications.ctso_score.text, /grade B/);
    assert.equal(form.notifications.ctso_handoff.level, "ERROR");
});

test("lead: recalculateScore calls the API and reports MQL", async () => {
    const xrm = mockXrm();
    const L2R = loadScripts(xrm);
    const form = withParent(mockForm({ ctso_engagementscore: 65, ctso_leadgrade: 100000001 }));
    await L2R.Lead.recalculateScore(form);
    assert.equal(xrm.calls.execute.length, 1);
    assert.match(xrm.calls.alerts[0].text, /now an MQL/);
});

test("handoff: rejection reason shown and required only when rejected", () => {
    const L2R = loadScripts(mockXrm());
    const form = withParent(mockForm({ ctso_status: 100000000, ctso_sladueon: null, ctso_rejectionreason: null, ctso_rejectionnotes: null }));
    L2R.Handoff.onLoad(ctx(form));
    assert.equal(form.controls.ctso_rejectionreason.visible, false);
    form.attrs.ctso_status.setValue(100000002);
    L2R.Handoff.onStatusChange(ctx(form));
    assert.equal(form.controls.ctso_rejectionreason.visible, true);
    assert.equal(form.attrs.ctso_rejectionreason.required, "required");
});

test("handoff: reject without reason focuses field and does not save", async () => {
    const xrm = mockXrm();
    const L2R = loadScripts(xrm);
    const form = withParent(mockForm({ ctso_status: 100000000, ctso_rejectionreason: null, ctso_rejectionnotes: null }));
    await L2R.Handoff.reject(form);
    assert.equal(form.saved, 0);
    assert.equal(form.controls.ctso_rejectionreason.focused, true);
});

test("handoff: accept confirms then saves as Accepted", async () => {
    const L2R = loadScripts(mockXrm());
    const form = withParent(mockForm({ ctso_status: 100000003, ctso_sladueon: null, ctso_rejectionreason: null }));
    assert.equal(L2R.Handoff.canDecide(form), true);
    await L2R.Handoff.accept(form);
    assert.equal(form.attrs.ctso_status.getValue(), L2R.Handoff.STATUS.Accepted);
    assert.equal(form.saved, 1);
});

test("handoff: closed handoff is read-only and cannot be decided", () => {
    const L2R = loadScripts(mockXrm());
    const form = withParent(mockForm({ ctso_status: 100000004, ctso_sladueon: null, ctso_rejectionreason: null }));
    L2R.Handoff.onLoad(ctx(form));
    assert.equal(form.controls.ctso_status.disabled, true);
    assert.equal(L2R.Handoff.canDecide(form), false);
});

test("opportunity: attribution banner only for marketing-sourced deals", () => {
    const L2R = loadScripts(mockXrm());
    const sourced = withParent(mockForm({ ctso_originatingjourney: "J4 Webinar programme", ctso_scoreatconversion: 74, ctso_saleshandoffid: null }));
    L2R.Opportunity.onLoad(ctx(sourced));
    assert.match(sourced.notifications.ctso_attribution.text, /J4 Webinar programme.*74/);
    assert.equal(sourced.sections.ctso_attribution.visible, true);

    const direct = withParent(mockForm({ ctso_originatingjourney: null, ctso_scoreatconversion: null, ctso_saleshandoffid: null }));
    L2R.Opportunity.onLoad(ctx(direct));
    assert.equal(direct.notifications.ctso_attribution, undefined);
    assert.equal(direct.sections.ctso_attribution.visible, false);
});
