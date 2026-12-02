using System;
using System.Collections.Generic;
using System.Globalization;

namespace Contoso.L2R.Domain
{
    /// <summary>
    /// Adds business hours to a UTC instant: weekdays only, between DayStartHour and DayEndHour
    /// in the business time zone, skipping configured holidays. Pure .NET, no SDK.
    /// </summary>
    public sealed class BusinessCalendar
    {
        private readonly TimeZoneInfo _zone;
        private readonly int _dayStartHour;
        private readonly int _dayEndHour;
        private readonly HashSet<DateTime> _holidays;

        public BusinessCalendar(TimeZoneInfo zone, int dayStartHour = 9, int dayEndHour = 17, IEnumerable<DateTime> holidays = null)
        {
            if (zone == null) throw new ArgumentNullException("zone");
            if (dayStartHour < 0 || dayEndHour > 24 || dayStartHour >= dayEndHour)
                throw new ArgumentException("Business day must satisfy 0 <= start < end <= 24.");

            _zone = zone;
            _dayStartHour = dayStartHour;
            _dayEndHour = dayEndHour;
            _holidays = new HashSet<DateTime>();
            if (holidays != null)
            {
                foreach (var h in holidays) _holidays.Add(h.Date);
            }
        }

        /// <summary>Parses "2026-12-25,2026-12-28" style lists (invalid entries are ignored).</summary>
        public static IEnumerable<DateTime> ParseHolidays(string csv)
        {
            var result = new List<DateTime>();
            if (string.IsNullOrWhiteSpace(csv)) return result;
            foreach (var part in csv.Split(new[] { ',', ';' }, StringSplitOptions.RemoveEmptyEntries))
            {
                DateTime d;
                if (DateTime.TryParseExact(part.Trim(), "yyyy-MM-dd", CultureInfo.InvariantCulture, DateTimeStyles.None, out d))
                    result.Add(d.Date);
            }
            return result;
        }

        public bool IsBusinessDay(DateTime localDate)
        {
            var d = localDate.Date;
            return d.DayOfWeek != DayOfWeek.Saturday
                && d.DayOfWeek != DayOfWeek.Sunday
                && !_holidays.Contains(d);
        }

        public DateTime AddBusinessHours(DateTime startUtc, double hours)
        {
            if (hours < 0) throw new ArgumentOutOfRangeException("hours", "Hours must be zero or positive.");

            var utc = DateTime.SpecifyKind(startUtc, DateTimeKind.Utc);
            var local = TimeZoneInfo.ConvertTimeFromUtc(utc, _zone);
            local = MoveIntoBusinessTime(local);

            var remaining = TimeSpan.FromHours(hours);
            var guard = 0;
            while (remaining > TimeSpan.Zero)
            {
                if (++guard > 3660) throw new InvalidOperationException("Business calendar has no working time.");

                var endOfDay = local.Date.AddHours(_dayEndHour);
                var available = endOfDay - local;
                if (remaining <= available)
                {
                    local = local + remaining;
                    remaining = TimeSpan.Zero;
                }
                else
                {
                    remaining -= available;
                    local = MoveIntoBusinessTime(local.Date.AddDays(1).AddHours(_dayStartHour));
                }
            }

            var unspecified = DateTime.SpecifyKind(local, DateTimeKind.Unspecified);
            return TimeZoneInfo.ConvertTimeToUtc(unspecified, _zone);
        }

        private DateTime MoveIntoBusinessTime(DateTime local)
        {
            for (var i = 0; i < 3660; i++)
            {
                if (!IsBusinessDay(local))
                {
                    local = local.Date.AddDays(1).AddHours(_dayStartHour);
                    continue;
                }
                if (local.TimeOfDay < TimeSpan.FromHours(_dayStartHour))
                    return local.Date.AddHours(_dayStartHour);
                if (local.TimeOfDay >= TimeSpan.FromHours(_dayEndHour))
                {
                    local = local.Date.AddDays(1).AddHours(_dayStartHour);
                    continue;
                }
                return local;
            }
            throw new InvalidOperationException("Business calendar has no working days.");
        }
    }
}
