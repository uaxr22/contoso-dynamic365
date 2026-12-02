using System.Linq;
using Contoso.L2R.Common;
using Contoso.L2R.Domain;
using Microsoft.Xrm.Sdk;
using Microsoft.Xrm.Sdk.Query;

namespace Contoso.L2R.Plugins
{
    /// <summary>
    /// Message: QualifyLead · Table: lead · Stage: Pre-validation (10) · Mode: Synchronous
    ///
    /// Blocks qualification until BANT is complete and, for marketing-sourced leads, the latest
    /// Sales Handoff has been accepted. Runs server-side so the rule also holds for the API,
    /// imports and bulk qualification, not just the form.
    /// </summary>
    public sealed class LeadQualificationGatePlugin : PluginBase
    {
        private const int QualifiedStatus = 3; // lead statuscode "Qualified"

        public LeadQualificationGatePlugin(string unsecure, string secure) : base(unsecure, secure) { }

        protected override void ExecutePlugin(LocalPluginContext context)
        {
            var inputs = context.ExecutionContext.InputParameters;
            if (!inputs.Contains("LeadId")) return;

            var status = inputs.Contains("Status") ? inputs["Status"] as OptionSetValue : null;
            if (status != null && status.Value != QualifiedStatus) return;

            var leadRef = (EntityReference)inputs["LeadId"];
            var service = context.SystemService;
            var lead = service.Retrieve(Schema.Lead.EntityName, leadRef.Id, new ColumnSet(
                Schema.Lead.BudgetStatus, Schema.Lead.DecisionMaker, Schema.Lead.Need, Schema.Lead.PurchaseTimeframe));

            var input = new QualificationRules.BantInput
            {
                BudgetStatus = OptionValue(lead, Schema.Lead.BudgetStatus),
                DecisionMakerIdentified = lead.GetAttributeValue<bool?>(Schema.Lead.DecisionMaker),
                Need = OptionValue(lead, Schema.Lead.Need),
                PurchaseTimeframe = OptionValue(lead, Schema.Lead.PurchaseTimeframe),
                LatestHandoffAccepted = LatestHandoffAccepted(service, leadRef)
            };

            var problems = QualificationRules.Validate(input);
            if (problems.Count > 0)
            {
                throw new InvalidPluginExecutionException(
                    "This lead can't be qualified yet:\n- " + string.Join("\n- ", problems));
            }
        }

        private static int? OptionValue(Entity e, string attribute)
        {
            var o = e.GetAttributeValue<OptionSetValue>(attribute);
            return o != null ? (int?)o.Value : null;
        }

        /// <returns>null when the lead never had a handoff (sales-sourced), otherwise whether the latest is accepted.</returns>
        private static bool? LatestHandoffAccepted(IOrganizationService service, EntityReference lead)
        {
            var query = new QueryExpression(Schema.SalesHandoff.EntityName)
            {
                ColumnSet = new ColumnSet(Schema.SalesHandoff.Status),
                TopCount = 1
            };
            query.Criteria.AddCondition(Schema.SalesHandoff.LeadId, ConditionOperator.Equal, lead.Id);
            query.AddOrder(Schema.SalesHandoff.CreatedOn, OrderType.Descending);

            var latest = service.RetrieveMultiple(query).Entities.FirstOrDefault();
            if (latest == null) return null;

            var s = latest.GetAttributeValue<OptionSetValue>(Schema.SalesHandoff.Status);
            return s != null && (s.Value == Choices.HandoffStatus.Accepted || s.Value == Choices.HandoffStatus.Converted);
        }
    }
}
