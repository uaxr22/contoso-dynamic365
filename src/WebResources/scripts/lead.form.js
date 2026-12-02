/**
 * Web resource: ctso_/scripts/lead.form.js
 * Form: Lead (main). Libraries: ctso_/scripts/shared.js, then this file. Register:
 *   OnLoad              -> Contoso.L2R.Lead.onLoad              (pass execution context)
 *   ctso_lifecyclestage -> Contoso.L2R.Lead.onLifecycleChange   (OnChange, pass execution context)
 * Command bar (modern commanding, JavaScript action):
 *   "Recalculate score" -> Contoso.L2R.Lead.recalculateScore    (parameter: PrimaryControl)
 */
/* global Xrm */
var Contoso = Contoso || {};
Contoso.L2R = Contoso.L2R || {};

Contoso.L2R.Lead = (function () {
    "use strict";

    var GRADE = { A: 100000000, B: 100000001, C: 100000002, D: 100000003 };
    var STAGE = { Nurture: 100000000, MQL: 100000001, SAL: 100000002, SQL: 100000003, Recycled: 100000004 };
    var HANDOFF_PENDING = [100000000, 100000003]; // Pending, Escalated
    var BANT_FIELDS = ["budgetstatus", "decisionmaker", "need", "purchasetimeframe"];
    var NOTIFY = { score: "ctso_score", handoff: "ctso_handoff" };

    /** Pure: notification text and level for a grade/score. */
    function scoreNotification(grade, score) {
        if (grade === null || grade === undefined) return null;
        switch (grade) {
            case GRADE.A: return { level: "INFO", text: "Hot lead: grade A, engagement score " + score + ". Contact today." };
            case GRADE.B: return { level: "INFO", text: "Warm lead: grade B, engagement score " + score + "." };
            case GRADE.C: return { level: "WARNING", text: "Lead is still nurturing: grade C, engagement score " + score + "." };
            default: return { level: "WARNING", text: "Low engagement: grade D, score " + score + ". Marketing is nurturing this lead." };
        }
    }

    /** Pure: BANT becomes required once the lead belongs to sales. */
    function bantRequiredLevel(stage) {
        return stage === STAGE.MQL || stage === STAGE.SAL || stage === STAGE.SQL ? "required" : "recommended";
    }

    /** Pure: request object for the ctso_RecalculateLeadScore Custom API (unbound action). */
    function buildRecalculateRequest(leadId) {
        var id = String(leadId).replace(/[{}]/g, "").toLowerCase();
        return {
            LeadId: id,
            getMetadata: function () {
                return {
                    boundParameter: null,
                    operationType: 0, // Action
                    operationName: "ctso_RecalculateLeadScore",
                    parameterTypes: {
                        LeadId: { typeName: "Edm.Guid", structuralProperty: 1 } // PrimitiveType
                    }
                };
            }
        };
    }

    function showScore(formContext) {
        var score = formContext.getAttribute("ctso_engagementscore");
        var grade = formContext.getAttribute("ctso_leadgrade");
        formContext.ui.clearFormNotification(NOTIFY.score);
        var n = scoreNotification(grade ? grade.getValue() : null, score ? score.getValue() || 0 : 0);
        if (n) formContext.ui.setFormNotification(n.text, n.level, NOTIFY.score);
    }

    function applyBantRules(formContext) {
        var stageAttr = formContext.getAttribute("ctso_lifecyclestage");
        var level = bantRequiredLevel(stageAttr ? stageAttr.getValue() : null);
        BANT_FIELDS.forEach(function (name) {
            var attr = formContext.getAttribute(name);
            if (attr) attr.setRequiredLevel(level);
        });
    }

    function showOpenHandoff(formContext) {
        var leadId = formContext.data.entity.getId().replace(/[{}]/g, "");
        if (!leadId) return Promise.resolve();
        var filter = "_ctso_leadid_value eq " + leadId + " and (" +
            HANDOFF_PENDING.map(function (v) { return "ctso_status eq " + v; }).join(" or ") + ")";
        var options = "?$select=ctso_sladueon,ctso_status&$filter=" + filter + "&$orderby=createdon desc&$top=1";

        return Xrm.WebApi.retrieveMultipleRecords("ctso_saleshandoff", options).then(function (result) {
            formContext.ui.clearFormNotification(NOTIFY.handoff);
            if (!result.entities.length) return;
            var due = new Date(result.entities[0].ctso_sladueon);
            var text = Contoso.L2R.Shared.slaText(due, new Date());
            formContext.ui.setFormNotification("Marketing handoff awaiting acceptance: " + text,
                due < new Date() ? "ERROR" : "WARNING", NOTIFY.handoff);
        }, function (error) {
            console.error("Contoso.L2R.Lead: handoff lookup failed", error);
        });
    }

    function onLoad(executionContext) {
        var formContext = executionContext.getFormContext();
        if (formContext.ui.getFormType() === 1) return; // Create form: nothing to show yet

        ["ctso_engagementscore", "ctso_leadgrade", "ctso_mqldate"].forEach(function (name) {
            var control = formContext.getControl(name);
            if (control) control.setDisabled(true);
        });

        showScore(formContext);
        applyBantRules(formContext);
        return showOpenHandoff(formContext);
    }

    function onLifecycleChange(executionContext) {
        applyBantRules(executionContext.getFormContext());
    }

    function recalculateScore(primaryControl) {
        var formContext = primaryControl;
        var leadId = formContext.data.entity.getId();
        Xrm.Utility.showProgressIndicator("Recalculating engagement score...");

        return Xrm.WebApi.online.execute(buildRecalculateRequest(leadId))
            .then(function (response) {
                if (!response.ok) throw new Error("HTTP " + response.status);
                return response.json();
            })
            .then(function (body) {
                Xrm.Utility.closeProgressIndicator();
                return formContext.data.refresh(false).then(function () {
                    showScore(formContext);
                    var msg = "Score " + body.PreviousScore + " → " + body.NewScore +
                        (body.BecameMql ? ". The lead is now an MQL and a sales handoff was created." : ".");
                    return Xrm.Navigation.openAlertDialog({ text: msg });
                });
            })
            .catch(function (error) {
                Xrm.Utility.closeProgressIndicator();
                return Xrm.Navigation.openErrorDialog({ message: error.message || String(error) });
            });
    }

    return {
        onLoad: onLoad,
        onLifecycleChange: onLifecycleChange,
        recalculateScore: recalculateScore,
        // exposed for unit tests
        _scoreNotification: scoreNotification,
        _bantRequiredLevel: bantRequiredLevel,
        _buildRecalculateRequest: buildRecalculateRequest
    };
})();

if (typeof module !== "undefined" && module.exports) module.exports = Contoso;
