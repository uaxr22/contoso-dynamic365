namespace Contoso.L2R.Common
{
    /// <summary>
    /// Logical names used across the solution. Late-bound on purpose: no generated
    /// early-bound classes to regenerate when Marketing Ops adds a column.
    /// </summary>
    public static class Schema
    {
        public static class Lead
        {
            public const string EntityName = "lead";
            public const string Id = "leadid";
            public const string StateCode = "statecode";
            public const string OwnerId = "ownerid";
            public const string ParentContactId = "parentcontactid";
            public const string Email = "emailaddress1";
            public const string FullName = "fullname";

            // Standard BANT columns
            public const string BudgetStatus = "budgetstatus";
            public const string DecisionMaker = "decisionmaker";
            public const string Need = "need";
            public const string PurchaseTimeframe = "purchasetimeframe";

            // Custom columns
            public const string EngagementScore = "ctso_engagementscore";
            public const string LeadGrade = "ctso_leadgrade";
            public const string LifecycleStage = "ctso_lifecyclestage";
            public const string MqlDate = "ctso_mqldate";
            public const string LastEngagedOn = "ctso_lastengagedon";
            public const string OriginatingJourney = "ctso_originatingjourney";
        }

        public static class Opportunity
        {
            public const string EntityName = "opportunity";
            public const string OriginatingLeadId = "originatingleadid";
            public const string OriginatingJourney = "ctso_originatingjourney";
            public const string ScoreAtConversion = "ctso_scoreatconversion";
            public const string SalesHandoffId = "ctso_saleshandoffid";
        }

        public static class EngagementActivity
        {
            public const string EntityName = "ctso_engagementactivity";
            public const string Id = "ctso_engagementactivityid";
            public const string Name = "ctso_name";
            public const string ActivityType = "ctso_activitytype";
            public const string LeadId = "ctso_leadid";
            public const string ContactId = "ctso_contactid";
            public const string OccurredOn = "ctso_occurredon";
            public const string Points = "ctso_points";
            public const string ScoringRuleId = "ctso_scoringruleid";
            public const string Source = "ctso_source";
            public const string ExternalKey = "ctso_externalkey";
        }

        public static class ScoringRule
        {
            public const string EntityName = "ctso_scoringrule";
            public const string Id = "ctso_scoringruleid";
            public const string ActivityType = "ctso_activitytype";
            public const string Points = "ctso_points";
            public const string IsActive = "ctso_isactive";
            public const string ValidFrom = "ctso_validfrom";
            public const string ValidTo = "ctso_validto";
        }

        public static class SalesHandoff
        {
            public const string EntityName = "ctso_saleshandoff";
            public const string Id = "ctso_saleshandoffid";
            public const string Name = "ctso_name";
            public const string LeadId = "ctso_leadid";
            public const string Status = "ctso_status";
            public const string SlaDueOn = "ctso_sladueon";
            public const string AcceptedOn = "ctso_acceptedon";
            public const string RejectionReason = "ctso_rejectionreason";
            public const string RejectionNotes = "ctso_rejectionnotes";
            public const string ScoreAtHandoff = "ctso_scoreathandoff";
            public const string Escalated = "ctso_escalated";
            public const string OwnerId = "ownerid";
            public const string CreatedOn = "createdon";
        }

        /// <summary>Environment variable schema names.</summary>
        public static class Env
        {
            public const string MqlThreshold = "ctso_MqlThreshold";
            public const string HandoffSlaHours = "ctso_HandoffSlaHours";
            public const string ScoreWindowDays = "ctso_ScoreWindowDays";
            public const string BusinessTimeZone = "ctso_BusinessTimeZone";
            public const string BusinessHolidays = "ctso_BusinessHolidays";
            public const string TriggerLeadRecycled = "ctso_TriggerLeadRecycled";
            public const string SalesEscalationTeamId = "ctso_SalesEscalationTeamId";
        }
    }

    /// <summary>Option values for the global choices (publisher option prefix 10000).</summary>
    public static class Choices
    {
        public static class EngagementType
        {
            public const int EmailClick = 100000000;
            public const int ContentDownload = 100000001;
            public const int WebinarAttended = 100000002;
            public const int PricingPageVisit = 100000003;
            public const int DemoRequest = 100000004;
            public const int EventAttended = 100000005;
            public const int Unsubscribed = 100000006;
            /// <summary>System-generated correction (e.g. recycle penalty); points are supplied, not looked up.</summary>
            public const int ScoreAdjustment = 100000007;
        }

        public static class HandoffStatus
        {
            public const int Pending = 100000000;
            public const int Accepted = 100000001;
            public const int Rejected = 100000002;
            public const int Escalated = 100000003;
            public const int Converted = 100000004;
        }

        public static class LeadBudgetStatus
        {
            public const int NoCommittedBudget = 0;
        }

        public static class LeadNeed
        {
            public const int NoNeed = 3;
        }

        public static class LeadPurchaseTimeframe
        {
            public const int Unknown = 4;
        }
    }
}
