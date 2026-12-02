using System;
using Contoso.L2R.Common;
using Contoso.L2R.Domain;
using Microsoft.Xrm.Sdk;
using Microsoft.Xrm.Sdk.Query;

namespace Contoso.L2R.Plugins
{
    /// <summary>
    /// Main operation of the Custom API <c>ctso_EscalateHandoff</c> (unbound action).
    ///   Request:  HandoffId (Guid, required)
    ///   Response: Escalated (Boolean), NewOwnerId (Guid)
    /// Called by the "Handoff SLA escalation" flow when a handoff's SLA expires. If the handoff is
    /// still Pending it is marked Escalated, reassigned (owner's manager, else the escalation team,
    /// else left with the owner) and a high-priority follow-up task is created on the lead.
    /// Privilege: prvWritectso_SalesHandoff.
    /// </summary>
    public sealed class EscalateHandoffApi : PluginBase
    {
        private const int TaskPriorityHigh = 2;

        public EscalateHandoffApi(string unsecure, string secure) : base(unsecure, secure) { }

        protected override void ExecutePlugin(LocalPluginContext context)
        {
            var ctx = context.ExecutionContext;
            var handoffId = ctx.InputParameters.Contains("HandoffId") && ctx.InputParameters["HandoffId"] is Guid
                ? (Guid)ctx.InputParameters["HandoffId"]
                : Guid.Empty;
            if (handoffId == Guid.Empty) throw new InvalidPluginExecutionException("HandoffId is required.");

            var service = context.SystemService;
            var handoff = service.Retrieve(Schema.SalesHandoff.EntityName, handoffId, new ColumnSet(
                Schema.SalesHandoff.Status, Schema.SalesHandoff.OwnerId, Schema.SalesHandoff.LeadId,
                Schema.SalesHandoff.Name, Schema.SalesHandoff.ScoreAtHandoff));

            var status = handoff.GetAttributeValue<OptionSetValue>(Schema.SalesHandoff.Status);
            var owner = handoff.GetAttributeValue<EntityReference>(Schema.SalesHandoff.OwnerId);
            ctx.OutputParameters["Escalated"] = false;
            ctx.OutputParameters["NewOwnerId"] = owner != null ? owner.Id : Guid.Empty;

            if (status == null || status.Value != Choices.HandoffStatus.Pending)
            {
                context.Trace("Handoff {0} is no longer pending; nothing to escalate.", handoffId);
                return;
            }

            // Who takes over: the owner's manager, else the escalation team, else the current owner.
            Guid? managerId = null;
            string ownerName = null;
            if (owner != null && owner.LogicalName == "systemuser")
            {
                var user = service.Retrieve("systemuser", owner.Id, new ColumnSet("parentsystemuserid", "fullname"));
                var manager = user.GetAttributeValue<EntityReference>("parentsystemuserid");
                if (manager != null) managerId = manager.Id;
                ownerName = user.GetAttributeValue<string>("fullname");
            }
            Guid parsedTeam;
            var teamSetting = EnvironmentVariables.GetString(service, Schema.Env.SalesEscalationTeamId);
            Guid? teamId = Guid.TryParse(teamSetting, out parsedTeam) ? (Guid?)parsedTeam : null;

            var choice = EscalationRules.ChooseOwner(managerId, teamId);
            var newOwner = choice == EscalationRules.OwnerChoice.Manager ? new EntityReference("systemuser", managerId.Value)
                : choice == EscalationRules.OwnerChoice.EscalationTeam ? new EntityReference("team", teamId.Value)
                : owner;

            var update = new Entity(Schema.SalesHandoff.EntityName, handoffId);
            update[Schema.SalesHandoff.Status] = new OptionSetValue(Choices.HandoffStatus.Escalated);
            update[Schema.SalesHandoff.Escalated] = true;
            if (newOwner != null && (owner == null || newOwner.Id != owner.Id)) update[Schema.SalesHandoff.OwnerId] = newOwner;
            service.Update(update);

            var lead = handoff.GetAttributeValue<EntityReference>(Schema.SalesHandoff.LeadId);
            var task = new Entity("task");
            task["subject"] = string.Format("SLA breached: follow up {0}", handoff.GetAttributeValue<string>(Schema.SalesHandoff.Name));
            task["description"] = string.Format(
                "This marketing handoff (score {0}) was not accepted{1} before its SLA and has been escalated to you.",
                handoff.GetAttributeValue<int?>(Schema.SalesHandoff.ScoreAtHandoff) ?? 0,
                ownerName != null ? " by " + ownerName : string.Empty);
            task["prioritycode"] = new OptionSetValue(TaskPriorityHigh);
            task["scheduledend"] = DateTime.UtcNow;
            if (lead != null) task["regardingobjectid"] = lead;
            if (newOwner != null) task["ownerid"] = newOwner;
            service.Create(task);

            ctx.OutputParameters["Escalated"] = true;
            ctx.OutputParameters["NewOwnerId"] = newOwner != null ? newOwner.Id : Guid.Empty;
            context.Trace("Escalated handoff {0} to {1} {2} ({3}).", handoffId, newOwner?.LogicalName, newOwner?.Id, choice);
        }
    }
}
