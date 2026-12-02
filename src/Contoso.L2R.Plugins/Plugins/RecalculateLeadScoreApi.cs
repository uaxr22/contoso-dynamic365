using System;
using Contoso.L2R.Common;
using Microsoft.Xrm.Sdk;

namespace Contoso.L2R.Plugins
{
    /// <summary>
    /// Main operation of the Custom API <c>ctso_RecalculateLeadScore</c> (unbound action).
    ///   Request:  LeadId (Guid, required). Guid rather than EntityReference keeps it simple to call from Power Automate.
    ///   Response: NewScore (Integer), PreviousScore (Integer), BecameMql (Boolean)
    /// Called by the lead form's "Recalculate score" button and by the nightly decay flow, which
    /// lets scores fall as old activities leave the rolling window.
    /// Privilege: requires prvWritectso_engagementactivity (set on the Custom API record).
    /// </summary>
    public sealed class RecalculateLeadScoreApi : PluginBase
    {
        public RecalculateLeadScoreApi(string unsecure, string secure) : base(unsecure, secure) { }

        protected override void ExecutePlugin(LocalPluginContext context)
        {
            var ctx = context.ExecutionContext;
            var leadId = ctx.InputParameters.Contains("LeadId") && ctx.InputParameters["LeadId"] is Guid
                ? (Guid)ctx.InputParameters["LeadId"]
                : Guid.Empty;
            if (leadId == Guid.Empty)
                throw new InvalidPluginExecutionException("LeadId is required.");
            var leadRef = new EntityReference(Schema.Lead.EntityName, leadId);

            // Confirms the caller can at least read the lead before recalculating as SYSTEM.
            context.UserService.Retrieve(Schema.Lead.EntityName, leadRef.Id, new Microsoft.Xrm.Sdk.Query.ColumnSet(false));

            var outcome = new LeadScoreService(context.SystemService, s => context.Trace(s))
                .Recalculate(leadRef.Id, DateTime.UtcNow);

            ctx.OutputParameters["NewScore"] = outcome.NewScore;
            ctx.OutputParameters["PreviousScore"] = outcome.PreviousScore;
            ctx.OutputParameters["BecameMql"] = outcome.BecameMql;
        }
    }
}
