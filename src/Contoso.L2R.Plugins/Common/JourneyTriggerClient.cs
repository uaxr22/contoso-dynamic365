using System;
using System.Collections.Generic;
using Microsoft.Xrm.Sdk;

namespace Contoso.L2R.Common
{
    /// <summary>
    /// Fires a Customer Insights - Journeys custom trigger. Each custom trigger is exposed in
    /// Dataverse as an unbound action named msdynmkt_&lt;name&gt;_&lt;suffix&gt;; the exact name is
    /// shown in the trigger's "Go to code snippet" page and differs per environment, so it is
    /// read from an environment variable rather than hard-coded.
    /// </summary>
    public static class JourneyTriggerClient
    {
        public const string SignalUserAuthId = "msdynmkt_signaluserauthid";
        public const string ProfileId = "msdynmkt_profileid";
        public const string SignalTimestamp = "msdynmkt_signaltimestamp";
        public const string SignalIngestionTimestamp = "msdynmkt_signalingestiontimestamp";

        /// <param name="service">Organization service.</param>
        /// <param name="triggerActionName">Generated action name, e.g. msdynmkt_leadrecycled_123456789.</param>
        /// <param name="audienceId">Contact or lead id the journey should target.</param>
        /// <param name="customAttributes">Trigger attributes, keyed by the parameter names shown in the code snippet.</param>
        /// <param name="occurredOnUtc">When the business event happened (defaults to now).</param>
        public static void Fire(
            IOrganizationService service,
            string triggerActionName,
            Guid audienceId,
            IDictionary<string, object> customAttributes = null,
            DateTime? occurredOnUtc = null)
        {
            if (service == null) throw new ArgumentNullException("service");
            if (string.IsNullOrWhiteSpace(triggerActionName))
                throw new InvalidPluginExecutionException("Journey trigger name is not configured.");
            if (audienceId == Guid.Empty) throw new ArgumentException("audienceId is required.", "audienceId");

            var now = DateTime.UtcNow;
            var request = new OrganizationRequest(triggerActionName);
            request[SignalUserAuthId] = audienceId.ToString();
            request[ProfileId] = audienceId.ToString();
            request[SignalTimestamp] = occurredOnUtc ?? now;
            request[SignalIngestionTimestamp] = now;

            if (customAttributes != null)
            {
                foreach (var pair in customAttributes)
                {
                    if (pair.Value != null) request[pair.Key] = pair.Value;
                }
            }

            service.Execute(request);
        }
    }
}
