using System;
using Contoso.L2R.Common;
using Contoso.L2R.Domain;
using Microsoft.Xrm.Sdk;
using Microsoft.Xrm.Sdk.Query;

namespace Contoso.L2R.Plugins
{
    /// <summary>
    /// Message: Update (filtering attribute: ctso_status) · Table: ctso_saleshandoff · Mode: Synchronous
    /// Image: PreImage with ctso_status, ctso_leadid. Two steps on this class:
    ///   Pre-operation (20): validates the transition, stamps ctso_acceptedon, requires a rejection reason.
    ///   Post-operation (40): moves the lead to SAL (accepted) or Recycled with a score penalty (rejected).
    /// The journey trigger for recycled leads is fired by <see cref="HandoffJourneyTriggerPlugin"/> (async).
    /// </summary>
    public sealed class HandoffStatusPlugin : PluginBase
    {
        public HandoffStatusPlugin(string unsecure, string secure) : base(unsecure, secure) { }

        protected override void ExecutePlugin(LocalPluginContext context)
        {
            var target = context.GetTargetEntity();
            var pre = context.GetPreImage();
            if (target == null || !target.Contains(Schema.SalesHandoff.Status)) return;

            var newStatus = target.GetAttributeValue<OptionSetValue>(Schema.SalesHandoff.Status);
            var oldStatus = pre != null ? pre.GetAttributeValue<OptionSetValue>(Schema.SalesHandoff.Status) : null;
            if (newStatus == null || (oldStatus != null && oldStatus.Value == newStatus.Value)) return;

            if (context.ExecutionContext.Stage == LocalPluginContext.StagePreOperation)
            {
                ValidateTransition(oldStatus, newStatus);

                if (newStatus.Value == Choices.HandoffStatus.Accepted)
                    target[Schema.SalesHandoff.AcceptedOn] = DateTime.UtcNow;

                if (newStatus.Value == Choices.HandoffStatus.Rejected &&
                    context.GetValue<OptionSetValue>(target, pre, Schema.SalesHandoff.RejectionReason) == null)
                    throw new InvalidPluginExecutionException("Choose a rejection reason before rejecting the handoff.");
                return;
            }

            if (context.ExecutionContext.Stage != LocalPluginContext.StagePostOperation) return;

            var leadRef = context.GetValue<EntityReference>(target, pre, Schema.SalesHandoff.LeadId);
            if (leadRef == null) return;
            var service = context.SystemService;

            if (newStatus.Value == Choices.HandoffStatus.Accepted)
            {
                var lead = new Entity(Schema.Lead.EntityName, leadRef.Id);
                lead[Schema.Lead.LifecycleStage] = new OptionSetValue((int)LifecycleStage.Sal);
                service.Update(lead);
            }
            else if (newStatus.Value == Choices.HandoffStatus.Rejected)
            {
                var current = service.Retrieve(Schema.Lead.EntityName, leadRef.Id, new ColumnSet(Schema.Lead.EngagementScore))
                    .GetAttributeValue<int?>(Schema.Lead.EngagementScore) ?? 0;

                var lead = new Entity(Schema.Lead.EntityName, leadRef.Id);
                lead[Schema.Lead.LifecycleStage] = new OptionSetValue((int)LifecycleStage.Recycled);
                service.Update(lead);

                var penalty = LeadScoring.RecyclePenalty(current);
                if (penalty != 0)
                {
                    // Written to the ledger so the penalty survives every future recalculation.
                    var adjustment = new Entity(Schema.EngagementActivity.EntityName);
                    adjustment[Schema.EngagementActivity.Name] = "Recycle penalty";
                    adjustment[Schema.EngagementActivity.ActivityType] = new OptionSetValue(Choices.EngagementType.ScoreAdjustment);
                    adjustment[Schema.EngagementActivity.LeadId] = leadRef;
                    adjustment[Schema.EngagementActivity.Points] = penalty;
                    adjustment[Schema.EngagementActivity.OccurredOn] = DateTime.UtcNow;
                    adjustment[Schema.EngagementActivity.Source] = "Sales handoff rejected";
                    service.Create(adjustment);
                }
            }
        }

        private static void ValidateTransition(OptionSetValue from, OptionSetValue to)
        {
            if (from == null) return;
            var f = from.Value;
            var t = to.Value;

            var closed = f == Choices.HandoffStatus.Converted || f == Choices.HandoffStatus.Rejected;
            if (closed)
                throw new InvalidPluginExecutionException("This handoff is closed and can't change status.");

            if (t == Choices.HandoffStatus.Pending)
                throw new InvalidPluginExecutionException("A handoff can't be moved back to Pending.");
        }
    }

    /// <summary>
    /// Message: Update (filtering attribute: ctso_status) · Table: ctso_saleshandoff
    /// Stage: Post-operation (40) · Mode: Asynchronous · Image: PostImage with ctso_status, ctso_leadid,
    /// ctso_rejectionreason, ctso_scoreathandoff.
    ///
    /// Fires the "Lead recycled" Customer Insights - Journeys custom trigger. Kept asynchronous so a
    /// journey-service outage never blocks a seller, and failed calls are retried by the system job.
    /// </summary>
    public sealed class HandoffJourneyTriggerPlugin : PluginBase
    {
        public HandoffJourneyTriggerPlugin(string unsecure, string secure) : base(unsecure, secure) { }

        protected override void ExecutePlugin(LocalPluginContext context)
        {
            var post = context.GetPostImage();
            if (post == null) return;

            var status = post.GetAttributeValue<OptionSetValue>(Schema.SalesHandoff.Status);
            if (status == null || status.Value != Choices.HandoffStatus.Rejected) return;

            var lead = post.GetAttributeValue<EntityReference>(Schema.SalesHandoff.LeadId);
            if (lead == null) return;

            var triggerName = EnvironmentVariables.GetString(context.SystemService, Schema.Env.TriggerLeadRecycled);
            if (string.IsNullOrWhiteSpace(triggerName))
            {
                // Customer Insights - Journeys not configured in this environment yet: nothing to notify.
                context.Trace("ctso_TriggerLeadRecycled is not set; skipping journey trigger for lead {0}.", lead.Id);
                return;
            }

            var reason = post.GetAttributeValue<OptionSetValue>(Schema.SalesHandoff.RejectionReason);
            var reasonLabel = post.FormattedValues.ContainsKey(Schema.SalesHandoff.RejectionReason)
                ? post.FormattedValues[Schema.SalesHandoff.RejectionReason]
                : (reason != null ? reason.Value.ToString() : null);

            // Parameter names must match the trigger's generated code snippet.
            JourneyTriggerClient.Fire(context.SystemService, triggerName, lead.Id,
                new System.Collections.Generic.Dictionary<string, object>
                {
                    { "msdynmkt_rejectionreason", reasonLabel },
                    // Customer Insights "Number" attributes are Decimal parameters.
                    { "msdynmkt_scoreathandoff", (decimal)(post.GetAttributeValue<int?>(Schema.SalesHandoff.ScoreAtHandoff) ?? 0) }
                });

            context.Trace("Fired {0} for lead {1}.", triggerName, lead.Id);
        }
    }
}
