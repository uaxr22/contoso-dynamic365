/**
 * Web resource: ctso_/scripts/saleshandoff.form.js
 * Form: Sales Handoff (main). Libraries: ctso_/scripts/shared.js, then this file. Register:
 *   OnLoad       -> Contoso.L2R.Handoff.onLoad          (pass execution context)
 *   ctso_status  -> Contoso.L2R.Handoff.onStatusChange  (OnChange, pass execution context)
 * Command bar (JavaScript actions, parameter PrimaryControl):
 *   "Accept" -> Contoso.L2R.Handoff.accept    visible when Contoso.L2R.Handoff.canDecide
 *   "Reject" -> Contoso.L2R.Handoff.reject    visible when Contoso.L2R.Handoff.canDecide
 */
/* global Xrm */
var Contoso = Contoso || {};
Contoso.L2R = Contoso.L2R || {};

Contoso.L2R.Handoff = (function () {
    "use strict";

    var STATUS = { Pending: 100000000, Accepted: 100000001, Rejected: 100000002, Escalated: 100000003, Converted: 100000004 };
    var NOTIFY_SLA = "ctso_sla";

    /** Pure: a decision is possible only while the handoff is open. */
    function isOpen(status) {
        return status === STATUS.Pending || status === STATUS.Escalated;
    }

    function setRejectionVisibility(formContext) {
        var status = formContext.getAttribute("ctso_status").getValue();
        var rejected = status === STATUS.Rejected;
        ["ctso_rejectionreason", "ctso_rejectionnotes"].forEach(function (name) {
            var control = formContext.getControl(name);
            if (control) control.setVisible(rejected);
        });
        var reason = formContext.getAttribute("ctso_rejectionreason");
        if (reason) reason.setRequiredLevel(rejected ? "required" : "none");
    }

    function showSla(formContext) {
        formContext.ui.clearFormNotification(NOTIFY_SLA);
        var status = formContext.getAttribute("ctso_status").getValue();
        var dueAttr = formContext.getAttribute("ctso_sladueon");
        if (!isOpen(status) || !dueAttr || !dueAttr.getValue()) return;

        var due = dueAttr.getValue();
        var now = new Date();
        formContext.ui.setFormNotification(Contoso.L2R.Shared.slaText(due, now),
            due < now ? "ERROR" : "WARNING", NOTIFY_SLA);
    }

    function onLoad(executionContext) {
        var formContext = executionContext.getFormContext();
        setRejectionVisibility(formContext);
        showSla(formContext);

        // Closed handoffs are read-only.
        if (!isOpen(formContext.getAttribute("ctso_status").getValue()) && formContext.ui.getFormType() !== 1) {
            formContext.ui.controls.forEach(function (c) {
                if (c.setDisabled) c.setDisabled(true);
            });
        }
    }

    function onStatusChange(executionContext) {
        var formContext = executionContext.getFormContext();
        setRejectionVisibility(formContext);
        showSla(formContext);
    }

    function canDecide(primaryControl) {
        var status = primaryControl.getAttribute("ctso_status");
        return !!status && isOpen(status.getValue());
    }

    function accept(primaryControl) {
        var formContext = primaryControl;
        return Xrm.Navigation.openConfirmDialog({
            title: "Accept handoff",
            text: "Accept this lead? You'll own follow-up, and the lead moves to Sales Accepted."
        }).then(function (result) {
            if (!result.confirmed) return;
            formContext.getAttribute("ctso_status").setValue(STATUS.Accepted);
            return formContext.data.save().then(function () { showSla(formContext); });
        });
    }

    function reject(primaryControl) {
        var formContext = primaryControl;
        formContext.getAttribute("ctso_status").setValue(STATUS.Rejected);
        setRejectionVisibility(formContext);
        var reason = formContext.getAttribute("ctso_rejectionreason");
        if (!reason.getValue()) {
            formContext.getControl("ctso_rejectionreason").setFocus();
            return Xrm.Navigation.openAlertDialog({
                text: "Choose a rejection reason, then save. The lead returns to marketing nurture."
            });
        }
        return formContext.data.save();
    }

    return {
        onLoad: onLoad,
        onStatusChange: onStatusChange,
        canDecide: canDecide,
        accept: accept,
        reject: reject,
        _isOpen: isOpen,
        STATUS: STATUS
    };
})();

if (typeof module !== "undefined" && module.exports) module.exports = Contoso;
