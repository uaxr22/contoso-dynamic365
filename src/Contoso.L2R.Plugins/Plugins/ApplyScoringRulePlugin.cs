using System;
using System.Linq;
using Contoso.L2R.Common;
using Microsoft.Xrm.Sdk;
using Microsoft.Xrm.Sdk.Query;

namespace Contoso.L2R.Plugins
{
    /// <summary>
    /// Message: Create · Table: ctso_engagementactivity · Stage: Pre-operation (20) · Mode: Synchronous
    ///
    /// Stamps the points for a new Engagement Activity from the active Scoring Rule and links
    /// the activity to an open lead when only the contact is known. Points supplied by the
    /// caller are ignored (except for system Score Adjustments) so nobody can inflate a score.
    /// </summary>
    public sealed class ApplyScoringRulePlugin : PluginBase
    {
        public ApplyScoringRulePlugin(string unsecure, string secure) : base(unsecure, secure) { }

        protected override void ExecutePlugin(LocalPluginContext context)
        {
            var target = context.GetTargetEntity();
            if (target == null || target.LogicalName != Schema.EngagementActivity.EntityName) return;

            var type = target.GetAttributeValue<OptionSetValue>(Schema.EngagementActivity.ActivityType);
            if (type == null)
                throw new InvalidPluginExecutionException("Engagement Activity needs an activity type.");

            var occurredOn = target.GetAttributeValue<DateTime?>(Schema.EngagementActivity.OccurredOn) ?? DateTime.UtcNow;
            target[Schema.EngagementActivity.OccurredOn] = occurredOn;

            var service = context.SystemService;
            ResolveLead(context, service, target);

            if (type.Value == Choices.EngagementType.ScoreAdjustment)
            {
                // Adjustments are created by our own plug-ins only (depth > 1) and carry their own points.
                if (context.ExecutionContext.Depth <= 1)
                    throw new InvalidPluginExecutionException("Score adjustments are created by the system only.");
                if (!target.Contains(Schema.EngagementActivity.Points))
                    throw new InvalidPluginExecutionException("A score adjustment must specify points.");
                return;
            }

            var rule = FindRule(service, type.Value, occurredOn);
            if (rule == null)
            {
                context.Trace("No active scoring rule for type {0}; recording with 0 points.", type.Value);
                target[Schema.EngagementActivity.Points] = 0;
                target[Schema.EngagementActivity.ScoringRuleId] = null;
                return;
            }

            target[Schema.EngagementActivity.Points] = rule.GetAttributeValue<int?>(Schema.ScoringRule.Points) ?? 0;
            target[Schema.EngagementActivity.ScoringRuleId] = rule.ToEntityReference();

            if (!target.Contains(Schema.EngagementActivity.Name))
            {
                target[Schema.EngagementActivity.Name] = string.Format("{0} {1:yyyy-MM-dd HH:mm}",
                    target.FormattedValues.ContainsKey(Schema.EngagementActivity.ActivityType)
                        ? target.FormattedValues[Schema.EngagementActivity.ActivityType]
                        : "Engagement", occurredOn);
            }
        }

        private static Entity FindRule(IOrganizationService service, int activityType, DateTime occurredOn)
        {
            var query = new QueryExpression(Schema.ScoringRule.EntityName)
            {
                ColumnSet = new ColumnSet(Schema.ScoringRule.Points, Schema.ScoringRule.ValidFrom),
                TopCount = 1
            };
            query.Criteria.AddCondition(Schema.ScoringRule.ActivityType, ConditionOperator.Equal, activityType);
            query.Criteria.AddCondition(Schema.ScoringRule.IsActive, ConditionOperator.Equal, true);
            query.Criteria.AddCondition("statecode", ConditionOperator.Equal, 0);

            var from = new FilterExpression(LogicalOperator.Or);
            from.AddCondition(Schema.ScoringRule.ValidFrom, ConditionOperator.Null);
            from.AddCondition(Schema.ScoringRule.ValidFrom, ConditionOperator.LessEqual, occurredOn);
            query.Criteria.AddFilter(from);

            var to = new FilterExpression(LogicalOperator.Or);
            to.AddCondition(Schema.ScoringRule.ValidTo, ConditionOperator.Null);
            to.AddCondition(Schema.ScoringRule.ValidTo, ConditionOperator.GreaterEqual, occurredOn);
            query.Criteria.AddFilter(to);

            // Most recently effective rule wins when date ranges overlap.
            query.AddOrder(Schema.ScoringRule.ValidFrom, OrderType.Descending);

            return service.RetrieveMultiple(query).Entities.FirstOrDefault();
        }

        private static void ResolveLead(LocalPluginContext context, IOrganizationService service, Entity target)
        {
            if (target.GetAttributeValue<EntityReference>(Schema.EngagementActivity.LeadId) != null) return;

            var contact = target.GetAttributeValue<EntityReference>(Schema.EngagementActivity.ContactId);
            if (contact == null) return;

            // 1) Newest open lead linked to the contact.
            var byContact = new QueryExpression(Schema.Lead.EntityName) { ColumnSet = new ColumnSet(false), TopCount = 1 };
            byContact.Criteria.AddCondition(Schema.Lead.ParentContactId, ConditionOperator.Equal, contact.Id);
            byContact.Criteria.AddCondition(Schema.Lead.StateCode, ConditionOperator.Equal, 0);
            byContact.AddOrder("createdon", OrderType.Descending);
            var lead = service.RetrieveMultiple(byContact).Entities.FirstOrDefault();

            // 2) Otherwise, newest open lead with the contact's email address.
            if (lead == null)
            {
                var email = service.Retrieve("contact", contact.Id, new ColumnSet("emailaddress1"))
                    .GetAttributeValue<string>("emailaddress1");
                if (!string.IsNullOrWhiteSpace(email))
                {
                    var byEmail = new QueryExpression(Schema.Lead.EntityName) { ColumnSet = new ColumnSet(false), TopCount = 1 };
                    byEmail.Criteria.AddCondition(Schema.Lead.Email, ConditionOperator.Equal, email);
                    byEmail.Criteria.AddCondition(Schema.Lead.StateCode, ConditionOperator.Equal, 0);
                    byEmail.AddOrder("createdon", OrderType.Descending);
                    lead = service.RetrieveMultiple(byEmail).Entities.FirstOrDefault();
                }
            }

            if (lead != null)
            {
                target[Schema.EngagementActivity.LeadId] = lead.ToEntityReference();
                context.Trace("Linked engagement to lead {0}.", lead.Id);
            }
            else
            {
                context.Trace("No open lead for contact {0}; engagement recorded against the contact only.", contact.Id);
            }
        }
    }
}
