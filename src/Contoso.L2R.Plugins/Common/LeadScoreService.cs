using System;
using System.Collections.Generic;
using Contoso.L2R.Domain;
using Microsoft.Xrm.Sdk;
using Microsoft.Xrm.Sdk.Query;

namespace Contoso.L2R.Common
{
    /// <summary>
    /// Recomputes a lead's score from its Engagement Activity ledger and applies the
    /// consequences (grade, lifecycle stage, sales handoff). Recomputing from the ledger
    /// instead of incrementing makes the operation idempotent: replays, retries and
    /// concurrent activities all converge on the same score.
    /// </summary>
    public sealed class LeadScoreService
    {
        private readonly IOrganizationService _service;
        private readonly Action<string> _trace;

        public LeadScoreService(IOrganizationService service, Action<string> trace)
        {
            _service = service;
            _trace = trace ?? (s => { });
        }

        public ScoreOutcome Recalculate(Guid leadId, DateTime asOfUtc)
        {
            var windowDays = EnvironmentVariables.GetInt(_service, Schema.Env.ScoreWindowDays, 90);
            var threshold = EnvironmentVariables.GetInt(_service, Schema.Env.MqlThreshold, 60);

            var lead = _service.Retrieve(Schema.Lead.EntityName, leadId, new ColumnSet(
                Schema.Lead.EngagementScore, Schema.Lead.LifecycleStage, Schema.Lead.StateCode,
                Schema.Lead.OwnerId, Schema.Lead.FullName, Schema.Lead.LastEngagedOn));

            var events = LoadLedger(leadId, asOfUtc.AddDays(-windowDays));
            var previous = lead.GetAttributeValue<int?>(Schema.Lead.EngagementScore) ?? 0;
            var newScore = LeadScoring.ScoreFromLedger(events, asOfUtc, windowDays);

            var stageValue = lead.GetAttributeValue<OptionSetValue>(Schema.Lead.LifecycleStage);
            LifecycleStage? stage = stageValue != null ? (LifecycleStage?)(LifecycleStage)stageValue.Value : null;
            var outcome = LeadScoring.Evaluate(previous, newScore, threshold, stage);

            var isOpen = (lead.GetAttributeValue<OptionSetValue>(Schema.Lead.StateCode) ?? new OptionSetValue(0)).Value == 0;
            if (!isOpen) outcome.BecameMql = false;

            var update = new Entity(Schema.Lead.EntityName, leadId);
            update[Schema.Lead.EngagementScore] = outcome.NewScore;
            update[Schema.Lead.LeadGrade] = new OptionSetValue((int)outcome.Grade);
            if (stage == null) update[Schema.Lead.LifecycleStage] = new OptionSetValue((int)LifecycleStage.Nurture);

            var lastEngaged = LatestPositiveEvent(events);
            if (lastEngaged.HasValue) update[Schema.Lead.LastEngagedOn] = lastEngaged.Value;

            if (outcome.BecameMql)
            {
                update[Schema.Lead.LifecycleStage] = new OptionSetValue((int)LifecycleStage.Mql);
                update[Schema.Lead.MqlDate] = asOfUtc;
            }

            _service.Update(update);
            _trace(string.Format("Lead {0}: score {1} -> {2}, grade {3}, MQL {4}",
                leadId, previous, outcome.NewScore, outcome.Grade, outcome.BecameMql));

            if (outcome.BecameMql)
            {
                CreateHandoff(lead, outcome.NewScore, asOfUtc);
            }

            return outcome;
        }

        private List<ScoredEvent> LoadLedger(Guid leadId, DateTime fromUtc)
        {
            var result = new List<ScoredEvent>();
            var query = new QueryExpression(Schema.EngagementActivity.EntityName)
            {
                ColumnSet = new ColumnSet(Schema.EngagementActivity.Points, Schema.EngagementActivity.OccurredOn),
                PageInfo = new PagingInfo { Count = 5000, PageNumber = 1 }
            };
            query.Criteria.AddCondition(Schema.EngagementActivity.LeadId, ConditionOperator.Equal, leadId);
            query.Criteria.AddCondition(Schema.EngagementActivity.OccurredOn, ConditionOperator.GreaterEqual, fromUtc);
            query.Criteria.AddCondition("statecode", ConditionOperator.Equal, 0);
            query.AddOrder(Schema.EngagementActivity.Id, OrderType.Ascending);

            while (true)
            {
                var page = _service.RetrieveMultiple(query);
                foreach (var e in page.Entities)
                {
                    var occurred = e.GetAttributeValue<DateTime?>(Schema.EngagementActivity.OccurredOn);
                    if (!occurred.HasValue) continue;
                    result.Add(new ScoredEvent(occurred.Value.ToUniversalTime(),
                        e.GetAttributeValue<int?>(Schema.EngagementActivity.Points) ?? 0));
                }
                if (!page.MoreRecords) break;
                query.PageInfo.PageNumber++;
                query.PageInfo.PagingCookie = page.PagingCookie;
            }
            return result;
        }

        private static DateTime? LatestPositiveEvent(IEnumerable<ScoredEvent> events)
        {
            DateTime? latest = null;
            foreach (var e in events)
            {
                if (e.Points > 0 && (!latest.HasValue || e.OccurredOnUtc > latest.Value)) latest = e.OccurredOnUtc;
            }
            return latest;
        }

        private void CreateHandoff(Entity lead, int score, DateTime nowUtc)
        {
            // Never open a second handoff while one is still pending for the lead.
            var existing = new QueryExpression(Schema.SalesHandoff.EntityName)
            {
                ColumnSet = new ColumnSet(false),
                TopCount = 1
            };
            existing.Criteria.AddCondition(Schema.SalesHandoff.LeadId, ConditionOperator.Equal, lead.Id);
            existing.Criteria.AddCondition(Schema.SalesHandoff.Status, ConditionOperator.In,
                Choices.HandoffStatus.Pending, Choices.HandoffStatus.Escalated);
            if (_service.RetrieveMultiple(existing).Entities.Count > 0)
            {
                _trace("Open handoff already exists; not creating another.");
                return;
            }

            var dueOn = SlaCalculator.DueDate(_service, nowUtc);
            var handoff = new Entity(Schema.SalesHandoff.EntityName);
            handoff[Schema.SalesHandoff.Name] = string.Format("MQL handoff - {0}", lead.GetAttributeValue<string>(Schema.Lead.FullName));
            handoff[Schema.SalesHandoff.LeadId] = lead.ToEntityReference();
            handoff[Schema.SalesHandoff.Status] = new OptionSetValue(Choices.HandoffStatus.Pending);
            handoff[Schema.SalesHandoff.SlaDueOn] = dueOn;
            handoff[Schema.SalesHandoff.ScoreAtHandoff] = score;
            handoff[Schema.SalesHandoff.Escalated] = false;
            var owner = lead.GetAttributeValue<EntityReference>(Schema.Lead.OwnerId);
            if (owner != null) handoff[Schema.SalesHandoff.OwnerId] = owner;

            var id = _service.Create(handoff);
            _trace(string.Format("Created sales handoff {0}, SLA due {1:o}", id, dueOn));
        }
    }

    /// <summary>Shared SLA calculation used by the rollup plug-in and the custom workflow activity.</summary>
    public static class SlaCalculator
    {
        public static DateTime DueDate(IOrganizationService service, DateTime startUtc, double? hoursOverride = null)
        {
            var hours = hoursOverride ?? EnvironmentVariables.GetDouble(service, Schema.Env.HandoffSlaHours, 8);
            var zoneId = EnvironmentVariables.GetString(service, Schema.Env.BusinessTimeZone, "GMT Standard Time");
            var holidays = BusinessCalendar.ParseHolidays(EnvironmentVariables.GetString(service, Schema.Env.BusinessHolidays));

            TimeZoneInfo zone;
            try
            {
                zone = TimeZoneInfo.FindSystemTimeZoneById(zoneId);
            }
            catch (TimeZoneNotFoundException)
            {
                zone = TimeZoneInfo.Utc;
            }

            return new BusinessCalendar(zone, 9, 17, holidays).AddBusinessHours(startUtc, hours);
        }
    }
}
