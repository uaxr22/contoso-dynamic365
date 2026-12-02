using System.Linq;
using Contoso.L2R.Common;
using Contoso.L2R.Domain;
using Microsoft.Xrm.Sdk;
using Microsoft.Xrm.Sdk.Query;

namespace Contoso.L2R.Plugins
{
    /// <summary>
    /// Message: Create · Table: opportunity · Mode: Synchronous · Two steps on this class:
    ///   Pre-operation (20): copies marketing attribution from the originating lead onto the opportunity.
    ///   Post-operation (40): marks the handoff Converted and the lead SQL.
    /// </summary>
    public sealed class OpportunityAttributionPlugin : PluginBase
    {
        public OpportunityAttributionPlugin(string unsecure, string secure) : base(unsecure, secure) { }

        protected override void ExecutePlugin(LocalPluginContext context)
        {
            var target = context.GetTargetEntity();
            if (target == null || target.LogicalName != Schema.Opportunity.EntityName) return;

            var leadRef = target.GetAttributeValue<EntityReference>(Schema.Opportunity.OriginatingLeadId);
            if (leadRef == null) return; // not created from a lead

            var service = context.SystemService;

            if (context.ExecutionContext.Stage == LocalPluginContext.StagePreOperation)
            {
                var lead = service.Retrieve(Schema.Lead.EntityName, leadRef.Id,
                    new ColumnSet(Schema.Lead.OriginatingJourney, Schema.Lead.EngagementScore));

                target[Schema.Opportunity.OriginatingJourney] = lead.GetAttributeValue<string>(Schema.Lead.OriginatingJourney);
                target[Schema.Opportunity.ScoreAtConversion] = lead.GetAttributeValue<int?>(Schema.Lead.EngagementScore) ?? 0;

                var handoff = LatestAcceptedHandoff(service, leadRef);
                if (handoff != null) target[Schema.Opportunity.SalesHandoffId] = handoff.ToEntityReference();
                return;
            }

            if (context.ExecutionContext.Stage == LocalPluginContext.StagePostOperation)
            {
                var handoffRef = target.GetAttributeValue<EntityReference>(Schema.Opportunity.SalesHandoffId);
                if (handoffRef != null)
                {
                    var handoff = new Entity(Schema.SalesHandoff.EntityName, handoffRef.Id);
                    handoff[Schema.SalesHandoff.Status] = new OptionSetValue(Choices.HandoffStatus.Converted);
                    service.Update(handoff);
                }

                var lead = new Entity(Schema.Lead.EntityName, leadRef.Id);
                lead[Schema.Lead.LifecycleStage] = new OptionSetValue((int)LifecycleStage.Sql);
                service.Update(lead);
            }
        }

        private static Entity LatestAcceptedHandoff(IOrganizationService service, EntityReference lead)
        {
            var query = new QueryExpression(Schema.SalesHandoff.EntityName) { ColumnSet = new ColumnSet(false), TopCount = 1 };
            query.Criteria.AddCondition(Schema.SalesHandoff.LeadId, ConditionOperator.Equal, lead.Id);
            query.Criteria.AddCondition(Schema.SalesHandoff.Status, ConditionOperator.Equal, Choices.HandoffStatus.Accepted);
            query.AddOrder(Schema.SalesHandoff.CreatedOn, OrderType.Descending);
            return service.RetrieveMultiple(query).Entities.FirstOrDefault();
        }
    }
}
