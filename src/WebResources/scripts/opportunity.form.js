/**
 * Web resource: ctso_/scripts/opportunity.form.js
 * Form: Opportunity (main). Register OnLoad -> Contoso.L2R.Opportunity.onLoad (pass execution context).
 * Shows where the deal came from so sellers can see marketing's contribution.
 */
var Contoso = Contoso || {};
Contoso.L2R = Contoso.L2R || {};

Contoso.L2R.Opportunity = (function () {
    "use strict";

    var ATTRIBUTION_FIELDS = ["ctso_originatingjourney", "ctso_scoreatconversion", "ctso_saleshandoffid"];

    /** Pure: attribution banner text, or null when the deal was not marketing-sourced. */
    function attributionText(journey, score) {
        if (!journey) return null;
        var s = typeof score === "number" ? " (engagement score " + score + " at conversion)" : "";
        return "Marketing-sourced: originated from the “" + journey + "” journey" + s + ".";
    }

    function onLoad(executionContext) {
        var formContext = executionContext.getFormContext();

        ATTRIBUTION_FIELDS.forEach(function (name) {
            var control = formContext.getControl(name);
            if (control) control.setDisabled(true);
        });

        var journey = formContext.getAttribute("ctso_originatingjourney");
        var score = formContext.getAttribute("ctso_scoreatconversion");
        var text = attributionText(journey ? journey.getValue() : null, score ? score.getValue() : null);

        var section = formContext.ui.tabs.get("summary") &&
            formContext.ui.tabs.get("summary").sections.get("ctso_attribution");
        if (section) section.setVisible(!!text);

        if (text) formContext.ui.setFormNotification(text, "INFO", "ctso_attribution");
    }

    return { onLoad: onLoad, _attributionText: attributionText };
})();

if (typeof module !== "undefined" && module.exports) module.exports = Contoso;
