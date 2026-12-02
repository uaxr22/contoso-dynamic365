using System;
using System.Collections.Generic;
using Contoso.L2R.Domain;
using Xunit;

namespace Contoso.L2R.Tests
{
    public class LeadScoringTests
    {
        private static readonly DateTime Now = new DateTime(2026, 12, 2, 12, 0, 0, DateTimeKind.Utc);

        [Fact]
        public void Score_sums_only_events_inside_window()
        {
            var events = new List<ScoredEvent>
            {
                new ScoredEvent(Now.AddDays(-1), 20),
                new ScoredEvent(Now.AddDays(-89), 15),
                new ScoredEvent(Now.AddDays(-91), 50) // outside 90-day window
            };
            Assert.Equal(35, LeadScoring.ScoreFromLedger(events, Now, 90));
        }

        [Fact]
        public void Score_is_clamped_between_0_and_1000()
        {
            Assert.Equal(0, LeadScoring.ScoreFromLedger(new[] { new ScoredEvent(Now, -40) }, Now, 90));
            Assert.Equal(1000, LeadScoring.ScoreFromLedger(new[] { new ScoredEvent(Now, 900), new ScoredEvent(Now, 900) }, Now, 90));
        }

        [Theory]
        [InlineData(95, LeadGrade.A)]
        [InlineData(80, LeadGrade.A)]
        [InlineData(60, LeadGrade.B)]
        [InlineData(30, LeadGrade.C)]
        [InlineData(29, LeadGrade.D)]
        public void Grade_follows_thresholds(int score, LeadGrade expected)
        {
            Assert.Equal(expected, LeadScoring.GradeFor(score));
        }

        [Fact]
        public void Becomes_mql_only_on_upward_crossing_from_nurture_or_recycled()
        {
            Assert.True(LeadScoring.ShouldBecomeMql(55, 60, 60, LifecycleStage.Nurture));
            Assert.True(LeadScoring.ShouldBecomeMql(40, 70, 60, LifecycleStage.Recycled));
            Assert.True(LeadScoring.ShouldBecomeMql(10, 60, 60, null));
            Assert.False(LeadScoring.ShouldBecomeMql(60, 70, 60, LifecycleStage.Nurture)); // already above
            Assert.False(LeadScoring.ShouldBecomeMql(50, 70, 60, LifecycleStage.Sal));    // owned by sales
            Assert.False(LeadScoring.ShouldBecomeMql(70, 50, 60, LifecycleStage.Nurture)); // downward
        }

        [Fact]
        public void Recycle_penalty_halves_score()
        {
            Assert.Equal(-35, LeadScoring.RecyclePenalty(70));
            Assert.Equal(0, LeadScoring.RecyclePenalty(0));
        }
    }

    public class QualificationRulesTests
    {
        private static QualificationRules.BantInput Complete()
        {
            return new QualificationRules.BantInput
            {
                BudgetStatus = 2, DecisionMakerIdentified = true, Need = 0, PurchaseTimeframe = 1, LatestHandoffAccepted = true
            };
        }

        [Fact]
        public void Complete_bant_passes()
        {
            Assert.Empty(QualificationRules.Validate(Complete()));
        }

        [Fact]
        public void Sales_sourced_lead_without_handoff_passes()
        {
            var input = Complete();
            input.LatestHandoffAccepted = null;
            Assert.Empty(QualificationRules.Validate(input));
        }

        [Fact]
        public void Every_gap_is_reported()
        {
            var problems = QualificationRules.Validate(new QualificationRules.BantInput
            {
                BudgetStatus = 0, DecisionMakerIdentified = false, Need = 3, PurchaseTimeframe = 4, LatestHandoffAccepted = false
            });
            Assert.Equal(5, problems.Count);
        }
    }

    public class BusinessCalendarTests
    {
        private static readonly BusinessCalendar Utc = new BusinessCalendar(TimeZoneInfo.Utc);

        [Fact]
        public void Adds_hours_within_same_day()
        {
            var start = new DateTime(2026, 12, 2, 10, 0, 0, DateTimeKind.Utc); // Wednesday
            Assert.Equal(new DateTime(2026, 12, 2, 14, 0, 0), Utc.AddBusinessHours(start, 4));
        }

        [Fact]
        public void Rolls_over_to_next_business_day()
        {
            var start = new DateTime(2026, 12, 2, 15, 0, 0, DateTimeKind.Utc); // Wed 15:00, 2h left today
            Assert.Equal(new DateTime(2026, 12, 3, 15, 0, 0), Utc.AddBusinessHours(start, 8));
        }

        [Fact]
        public void Skips_weekend()
        {
            var start = new DateTime(2026, 12, 4, 16, 0, 0, DateTimeKind.Utc); // Friday 16:00
            Assert.Equal(new DateTime(2026, 12, 7, 11, 0, 0), Utc.AddBusinessHours(start, 3)); // Monday 11:00
        }

        [Fact]
        public void Start_out_of_hours_moves_to_next_opening()
        {
            var start = new DateTime(2026, 12, 5, 20, 0, 0, DateTimeKind.Utc); // Saturday evening
            Assert.Equal(new DateTime(2026, 12, 7, 17, 0, 0), Utc.AddBusinessHours(start, 8));
        }

        [Fact]
        public void Skips_holidays()
        {
            var cal = new BusinessCalendar(TimeZoneInfo.Utc, 9, 17, BusinessCalendar.ParseHolidays("2026-12-25,2026-12-28"));
            var start = new DateTime(2026, 12, 24, 16, 0, 0, DateTimeKind.Utc); // Thu 24 Dec
            Assert.Equal(new DateTime(2026, 12, 29, 10, 0, 0), cal.AddBusinessHours(start, 2)); // Tue 29 Dec
        }

        [Fact]
        public void Converts_from_business_time_zone()
        {
            var plusOne = TimeZoneInfo.CreateCustomTimeZone("Test+1", TimeSpan.FromHours(1), "Test+1", "Test+1");
            var cal = new BusinessCalendar(plusOne);
            var start = new DateTime(2026, 12, 2, 7, 0, 0, DateTimeKind.Utc); // 08:00 local, before opening
            Assert.Equal(new DateTime(2026, 12, 2, 9, 0, 0), cal.AddBusinessHours(start, 1)); // 10:00 local = 09:00 UTC
        }
    }

    public class EscalationRulesTests
    {
        [Fact]
        public void Manager_wins_then_team_then_current_owner()
        {
            var m = Guid.NewGuid();
            var t = Guid.NewGuid();
            Assert.Equal(EscalationRules.OwnerChoice.Manager, EscalationRules.ChooseOwner(m, t));
            Assert.Equal(EscalationRules.OwnerChoice.EscalationTeam, EscalationRules.ChooseOwner(null, t));
            Assert.Equal(EscalationRules.OwnerChoice.CurrentOwner, EscalationRules.ChooseOwner(null, null));
            Assert.Equal(EscalationRules.OwnerChoice.CurrentOwner, EscalationRules.ChooseOwner(Guid.Empty, Guid.Empty));
        }
    }
}
