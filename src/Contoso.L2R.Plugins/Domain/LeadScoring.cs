using System;
using System.Collections.Generic;

namespace Contoso.L2R.Domain
{
    // Pure domain logic: no Dataverse SDK references, so it is unit-tested on any runtime.

    public enum LeadGrade
    {
        A = 100000000,
        B = 100000001,
        C = 100000002,
        D = 100000003
    }

    public enum LifecycleStage
    {
        Nurture = 100000000,
        Mql = 100000001,
        Sal = 100000002,
        Sql = 100000003,
        Recycled = 100000004
    }

    public sealed class ScoredEvent
    {
        public ScoredEvent(DateTime occurredOnUtc, int points)
        {
            OccurredOnUtc = occurredOnUtc;
            Points = points;
        }

        public DateTime OccurredOnUtc { get; private set; }
        public int Points { get; private set; }
    }

    public sealed class ScoreOutcome
    {
        public int PreviousScore { get; set; }
        public int NewScore { get; set; }
        public LeadGrade Grade { get; set; }
        public bool BecameMql { get; set; }
    }

    public static class LeadScoring
    {
        public const int MinScore = 0;
        public const int MaxScore = 1000;

        public static int Clamp(int score)
        {
            if (score < MinScore) return MinScore;
            if (score > MaxScore) return MaxScore;
            return score;
        }

        /// <summary>Score = sum of points of events inside the rolling window, clamped to 0..1000.</summary>
        public static int ScoreFromLedger(IEnumerable<ScoredEvent> events, DateTime asOfUtc, int windowDays)
        {
            if (events == null) throw new ArgumentNullException("events");
            if (windowDays <= 0) throw new ArgumentOutOfRangeException("windowDays", "Window must be at least one day.");

            var windowStart = asOfUtc.AddDays(-windowDays);
            long total = 0;
            foreach (var e in events)
            {
                if (e.OccurredOnUtc >= windowStart && e.OccurredOnUtc <= asOfUtc)
                {
                    total += e.Points;
                }
            }

            if (total > MaxScore) return MaxScore;
            if (total < MinScore) return MinScore;
            return (int)total;
        }

        public static LeadGrade GradeFor(int score)
        {
            if (score >= 80) return LeadGrade.A;
            if (score >= 60) return LeadGrade.B;
            if (score >= 30) return LeadGrade.C;
            return LeadGrade.D;
        }

        /// <summary>
        /// A lead becomes MQL only on the upward crossing of the threshold, and only from
        /// Nurture or Recycled (never from SAL/SQL, which are already owned by sales).
        /// </summary>
        public static bool ShouldBecomeMql(int previousScore, int newScore, int threshold, LifecycleStage? stage)
        {
            var current = stage ?? LifecycleStage.Nurture;
            if (current != LifecycleStage.Nurture && current != LifecycleStage.Recycled) return false;
            return previousScore < threshold && newScore >= threshold;
        }

        /// <summary>Recycled leads lose half their score so they must re-earn MQL status.</summary>
        public static int RecyclePenalty(int currentScore)
        {
            if (currentScore <= 0) return 0;
            return -(currentScore / 2);
        }

        public static ScoreOutcome Evaluate(int previousScore, int newScore, int threshold, LifecycleStage? stage)
        {
            return new ScoreOutcome
            {
                PreviousScore = previousScore,
                NewScore = newScore,
                Grade = GradeFor(newScore),
                BecameMql = ShouldBecomeMql(previousScore, newScore, threshold, stage)
            };
        }
    }

    /// <summary>BANT completeness check used by the qualification gate.</summary>
    public static class QualificationRules
    {
        public sealed class BantInput
        {
            public int? BudgetStatus { get; set; }
            public bool? DecisionMakerIdentified { get; set; }
            public int? Need { get; set; }
            public int? PurchaseTimeframe { get; set; }
            /// <summary>Null when the lead never went through a marketing handoff (sales-sourced).</summary>
            public bool? LatestHandoffAccepted { get; set; }
        }

        public const int NoCommittedBudget = 0;
        public const int NoNeed = 3;
        public const int UnknownTimeframe = 4;

        public static IList<string> Validate(BantInput input)
        {
            var problems = new List<string>();
            if (input.BudgetStatus == null || input.BudgetStatus == NoCommittedBudget)
                problems.Add("Budget: record a committed or likely budget.");
            if (input.DecisionMakerIdentified != true)
                problems.Add("Authority: identify the decision maker.");
            if (input.Need == null || input.Need == NoNeed)
                problems.Add("Need: confirm the customer has a need.");
            if (input.PurchaseTimeframe == null || input.PurchaseTimeframe == UnknownTimeframe)
                problems.Add("Timeline: set a purchase timeframe.");
            if (input.LatestHandoffAccepted == false)
                problems.Add("Handoff: accept the marketing handoff before qualifying.");
            return problems;
        }
    }

    /// <summary>Who takes over an escalated handoff.</summary>
    public static class EscalationRules
    {
        public enum OwnerChoice { Manager, EscalationTeam, CurrentOwner }

        public static OwnerChoice ChooseOwner(Guid? managerId, Guid? escalationTeamId)
        {
            if (managerId.HasValue && managerId.Value != Guid.Empty) return OwnerChoice.Manager;
            if (escalationTeamId.HasValue && escalationTeamId.Value != Guid.Empty) return OwnerChoice.EscalationTeam;
            return OwnerChoice.CurrentOwner;
        }
    }
}
