/**
 * Web resource: ctso_/scripts/shared.js
 * Add as a library dependency of every Contoso form script (form properties > Form libraries, listed first).
 */
var Contoso = Contoso || {};
Contoso.L2R = Contoso.L2R || {};

Contoso.L2R.Shared = (function () {
    "use strict";

    /** Pure: human text for time left until (or overdue since) an SLA due date. */
    function slaText(due, now) {
        if (!(due instanceof Date) || isNaN(due.getTime())) return "no SLA set";
        var diffMin = Math.round((due.getTime() - now.getTime()) / 60000);
        var overdue = diffMin < 0;
        var mins = Math.abs(diffMin);
        var h = Math.floor(mins / 60);
        var m = mins % 60;
        var span = (h > 0 ? h + "h " : "") + m + "m";
        return overdue ? "SLA breached " + span + " ago" : span + " left to accept";
    }

    return { slaText: slaText };
})();

if (typeof module !== "undefined" && module.exports) module.exports = Contoso;
