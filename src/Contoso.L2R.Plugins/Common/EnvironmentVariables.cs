using System;
using System.Collections.Concurrent;
using System.Globalization;
using System.Linq;
using Microsoft.Xrm.Sdk;
using Microsoft.Xrm.Sdk.Query;

namespace Contoso.L2R.Common
{
    /// <summary>
    /// Reads Dataverse environment variables (current value, else default value).
    /// Values are cached per sandbox worker for 5 minutes; plug-in instances stay stateless.
    /// </summary>
    public static class EnvironmentVariables
    {
        private sealed class CacheEntry
        {
            public string Value;
            public DateTime ExpiresUtc;
        }

        private static readonly ConcurrentDictionary<string, CacheEntry> Cache =
            new ConcurrentDictionary<string, CacheEntry>(StringComparer.OrdinalIgnoreCase);

        private static readonly TimeSpan Ttl = TimeSpan.FromMinutes(5);

        public static string GetString(IOrganizationService service, string schemaName, string fallback = null)
        {
            CacheEntry cached;
            if (Cache.TryGetValue(schemaName, out cached) && cached.ExpiresUtc > DateTime.UtcNow)
                return cached.Value ?? fallback;

            var query = new QueryExpression("environmentvariabledefinition")
            {
                ColumnSet = new ColumnSet("defaultvalue"),
                TopCount = 1
            };
            query.Criteria.AddCondition("schemaname", ConditionOperator.Equal, schemaName);
            var valueLink = query.AddLink("environmentvariablevalue", "environmentvariabledefinitionid",
                "environmentvariabledefinitionid", JoinOperator.LeftOuter);
            valueLink.EntityAlias = "v";
            valueLink.Columns = new ColumnSet("value");

            var definition = service.RetrieveMultiple(query).Entities.FirstOrDefault();
            string value = null;
            if (definition != null)
            {
                var aliased = definition.GetAttributeValue<AliasedValue>("v.value");
                value = aliased != null ? aliased.Value as string : null;
                if (string.IsNullOrEmpty(value)) value = definition.GetAttributeValue<string>("defaultvalue");
            }

            Cache[schemaName] = new CacheEntry { Value = value, ExpiresUtc = DateTime.UtcNow.Add(Ttl) };
            return string.IsNullOrEmpty(value) ? fallback : value;
        }

        public static int GetInt(IOrganizationService service, string schemaName, int fallback)
        {
            int parsed;
            var raw = GetString(service, schemaName);
            return int.TryParse(raw, NumberStyles.Integer, CultureInfo.InvariantCulture, out parsed) ? parsed : fallback;
        }

        public static double GetDouble(IOrganizationService service, string schemaName, double fallback)
        {
            double parsed;
            var raw = GetString(service, schemaName);
            return double.TryParse(raw, NumberStyles.Float, CultureInfo.InvariantCulture, out parsed) ? parsed : fallback;
        }
    }
}
