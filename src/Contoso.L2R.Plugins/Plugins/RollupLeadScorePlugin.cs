using System;
using Contoso.L2R.Common;
using Microsoft.Xrm.Sdk;

namespace Contoso.L2R.Plugins
{
    /// <summary>
    /// Message: Create, Update (filtering: ctso_points, ctso_leadid, ctso_occurredon, statecode), Delete
    /// Table: ctso_engagementactivity · Stage: Post-operation (40) · Mode: Synchronous
    /// Images: PreImage (Update/Delete) and PostImage (Create/Update) with ctso_leadid.
    ///
    /// Recomputes the affected lead's score, grade and lifecycle stage, and opens a Sales Handoff
    /// when the MQL threshold is crossed. Runs in the same transaction, so the score can never
    /// disagree with the ledger.
    /// </summary>
    public sealed class RollupLeadScorePlugin : PluginBase
    {
        public RollupLeadScorePlugin(string unsecure, string secure) : base(unsecure, secure) { }

        protected override void ExecutePlugin(LocalPluginContext context)
        {
            var ctx = context.ExecutionContext;
            var target = context.GetTargetEntity();
            var pre = context.GetPreImage();
            var post = context.GetPostImage();

            var leadNow = context.GetValue<EntityReference>(target, post, Schema.EngagementActivity.LeadId);
            var leadBefore = pre != null ? pre.GetAttributeValue<EntityReference>(Schema.EngagementActivity.LeadId) : null;

            var service = new LeadScoreService(context.SystemService, s => context.Trace(s));
            var now = DateTime.UtcNow;

            // The activity may have moved from one lead to another: recalculate both.
            if (ctx.MessageName != "Delete" && leadNow != null)
                service.Recalculate(leadNow.Id, now);

            if (leadBefore != null && (leadNow == null || leadBefore.Id != leadNow.Id || ctx.MessageName == "Delete"))
                service.Recalculate(leadBefore.Id, now);
        }
    }
}
