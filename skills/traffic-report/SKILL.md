---
name: traffic-report
description: Generate a traffic overview report. Use when the user asks for a traffic summary, weekly/monthly report, site overview, or wants to understand visitor trends.
---

# Traffic Report

Generate a comprehensive traffic report for a Matomo-tracked site. Default period is last 7 days unless specified in $ARGUMENTS.

## Site selection

If $ARGUMENTS contains a site ID or name, use that. If the conversation already has a site in context, use that. Otherwise, follow the `discover-sites` skill (`/matomo-analytics:discover-sites`). Do not proceed until a site is selected.

## Steps

1. **Visits summary** using `matomo_get_visits` for the requested period

2. **Real-time snapshot** using `matomo_get_live_counters` (last 30 minutes)

3. **Top pages** using `matomo_get_top_pages` with limit 10

4. **Entry pages** using `matomo_get_entry_pages` with limit 5 to show where visitors land

5. **Traffic sources** using `matomo_get_search_engines` and `matomo_get_ai_assistants` with limit 5 each

6. **Device segment** using `matomo_get_devices` for the same period to show the desktop vs mobile split. If the user asked for a mobile-only report, pass `device: "mobile"` to steps 1, 3, 4 instead and note that the whole report is scoped to smartphone+tablet+phablet.

7. **Present as a report** with sections:
   - Key metrics: visits, unique visitors, actions, bounce rate, avg time on site
   - Currently online (live counters)
   - Top pages (table: page, visits, avg time, bounce rate)
   - Where visitors come from (search engines, AI assistants)
   - Top landing pages
   - Device split (desktop vs mobile share)

Keep the report concise and highlight anything unusual (high bounce rates, traffic spikes, etc.).

## When a device-filtered call returns zeros

All-zero metrics for a `device` filter, while the same query without it has
numbers, are almost never "no mobile traffic". Follow the section "Fallback
when segments return zero" of the `discover-sites` skill
(`/matomo-analytics:discover-sites`), the one copy of those steps.
