using System;
using System.Activities;
using Contoso.L2R.Common;
using Microsoft.Xrm.Sdk;
using Microsoft.Xrm.Sdk.Workflow;

namespace Contoso.L2R.Workflows
{
    /// <summary>
    /// Custom workflow activity: "Contoso: Calculate business due date".
    /// Adds business hours (Mon-Fri 09:00-17:00 in ctso_BusinessTimeZone, skipping ctso_BusinessHolidays)
    /// to a start date. Uses the same calculator as the MQL handoff, so SLA dates agree everywhere.
    ///
    /// Used by the classic real-time workflow "Handoff: reset SLA on reassignment", which runs when a
    /// Sales Handoff's owner changes, and is available to admins for any other SLA-style process.
    /// </summary>
    public sealed class CalculateBusinessDueDateActivity : CodeActivity
    {
        [RequiredArgument]
        [Input("Start date (UTC)")]
        public InArgument<DateTime> StartDate { get; set; }

        [Input("Business hours to add (blank = ctso_HandoffSlaHours)")]
        public InArgument<decimal> BusinessHours { get; set; }

        [Output("Due date")]
        public OutArgument<DateTime> DueDate { get; set; }

        protected override void Execute(CodeActivityContext executionContext)
        {
            var tracing = executionContext.GetExtension<ITracingService>();
            var workflowContext = executionContext.GetExtension<IWorkflowContext>();
            var factory = executionContext.GetExtension<IOrganizationServiceFactory>();
            var service = factory.CreateOrganizationService(workflowContext.UserId);

            var start = StartDate.Get(executionContext);
            if (start == DateTime.MinValue) start = DateTime.UtcNow;

            var hoursArg = BusinessHours.Get(executionContext);
            double? hours = hoursArg > 0 ? (double?)Convert.ToDouble(hoursArg) : null;

            var due = SlaCalculator.DueDate(service, start.ToUniversalTime(), hours);
            tracing.Trace("Business due date from {0:o} (+{1}h) = {2:o}", start, hours, due);
            DueDate.Set(executionContext, due);
        }
    }
}
