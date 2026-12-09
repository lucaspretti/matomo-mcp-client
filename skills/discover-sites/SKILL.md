---
name: discover-sites
description: List all available Matomo sites and let the user choose which one to analyze, and what to do when a device-filtered Matomo call returns all zeros. Use this as a starting point when no site ID is known, when the user wants to pick a site, or when a segment comes back empty.
---

# Discover Sites

Help the user find and select a Matomo site to work with.

1. Call `matomo_list_sites` to get all available sites.

2. Present the sites as a numbered list with:
   - Site ID
   - Name
   - URL
   - Creation date

3. Ask the user which site they want to analyze.

4. Once they pick a site, confirm the selection and remind them they can use the site ID with any other matomo-analytics skill, for example:
   - `/matomo-analytics:traffic-report` for a traffic overview
   - `/matomo-analytics:performance-diagnostic` for page load analysis
   - `/matomo-analytics:search-insights` for site search analysis
   - `/matomo-analytics:page-events-analysis` for cross-referencing page views with event usage

   Or they can ask any analytics question directly and specify the site ID.

## Fallback when segments return zero

If a `device`-filtered call comes back with all-zero metrics while the same
query without `device` returns normal numbers, the Matomo server is refusing
to aggregate the segment for this API token (it lacks `process_new_segment`
or the segment isn't pre-archived). Do not claim "no mobile traffic": that is
almost never the real answer.

Try these in order:

1. **Switch to `matomo_count_visits_by_segment`.** It uses the Live API
   under the hood and does NOT need segment archiving. For mobile:
   `{siteId, period, date, device: "mobile"}` returns
   `{visits, byDevice, byCountryTop10}`. Slower than aggregate endpoints for
   very large result sets, but always returns real numbers.
2. **Check `matomo_list_segments`** to find saved segments on the instance.
   Any segment with `auto_archive=1` is pre-archived and will always return
   real numbers when you reference its `definition` string in `segment`.
3. **Open the Matomo UI in a logged-in browser session** as a last resort:
   the UI uses the user's permissions, not the token.
   ```
   <matomo-host>/index.php?module=CoreHome&action=index
     &idSite=<id>&period=<period>&date=<date>
     &segment=deviceType%3D%3Dsmartphone%2CdeviceType%3D%3Dtablet%2CdeviceType%3D%3Dphablet
   ```
4. **Longer-term fix**: ask the Matomo admin to grant
   `process_new_segment` on the token or pre-archive common segments.
