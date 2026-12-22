
# Matomo MCP Server

An MCP (Model Context Protocol) server that acts as a client to the Matomo Analytics API. It exposes Matomo analytics data as MCP tools, allowing any MCP-compatible LLM client (Claude Desktop, Claude Code, etc.) to query your Matomo instance using natural language.

In other words: it's an **MCP server** (tools over stdio) and a **Matomo API client** (HTTP requests) in one.

- Direct connection to your Matomo instance, no remote proxy
- Tag Manager tools: read, compare, edit the draft, copy between containers, publish. Read-only unless you allow more
- 23 analytics tools: traffic, pages, search, performance, traffic sources, bulk batching, row evolution, segment discovery, and Live-API-backed counting
- Segment filtering on every time-based tool, including a `device` shortcut for mobile/desktop slicing
- `matomo_count_visits_by_segment` bypasses the segment-archiving trap (works even when the API token lacks `process_new_segment`)
- `matomo_batch` runs multiple reports in a single HTTP round-trip
- Custom date ranges via `period=range` + `date=YYYY-MM-DD,YYYY-MM-DD`
- Server-side response shaping: `hideColumns`, `showColumns`, `filter_truncate`, `filter_offset`, `format_metrics`
- Docker ready or run with Node.js
- Credentials stay local, never sent to third parties
- Retry logic with exponential backoff and timeout handling
- The server's TLS certificate is always verified, with support for internal authorities

## Installation

### Option 1: Docker

```bash
git clone https://github.com/lucaspretti/matomo-mcp-client
cd matomo-mcp-client
docker build -t matomo-mcp-server .
cp .env.example .env
# Edit .env with your Matomo URL and API token
```

### Option 2: Node.js

```bash
git clone https://github.com/lucaspretti/matomo-mcp-client
cd matomo-mcp-client
npm install
```

## Configuration

### Environment Variables

Copy `.env.example` to `.env` and fill in your values:

| Variable | Required | Description |
|---|---|---|
| `MATOMO_HOST` | Yes | Your Matomo instance URL |
| `MATOMO_TOKEN_AUTH` | Yes | Matomo API token (Settings > Personal > Security > Auth Tokens) |
| `MATOMO_DEFAULT_SITE_ID` | No | Default site ID (default: 1) |
| `REQUEST_TIMEOUT` | No | Request timeout in ms (default: 30000) |
| `RETRY_COUNT` | No | Retry attempts (default: 3) |
| `RETRY_DELAY` | No | Initial retry delay in ms (default: 1000) |
| `MATOMO_CA_FILE` | No | PEM file with extra certificate authorities to trust, see below |
| `MATOMO_TM_ACCESS` | No | Tag Manager tools: `read` (default), `draft` or `publish` |
| `MATOMO_TM_SITES` | For writes | Site IDs whose containers may be written, comma-separated. Empty: none |
| `MATOMO_TM_ALLOW_TYPES` | No | Extra tag, trigger or variable types to accept, comma-separated |
| `MATOMO_SOURCE_HOST` | No | A second Matomo, only ever read, to compare with or copy from |
| `MATOMO_SOURCE_TOKEN_AUTH` | No | API token of the second Matomo |

### Certificates

The certificate of the Matomo server is always verified. Trusted are Node's own
authorities and, from Node 22.15, the ones of the operating system, so an internal
authority that your computer already trusts needs nothing more.

Otherwise, and in Docker, set `MATOMO_CA_FILE` to a PEM file with the authority. For
a self-signed certificate, that file is the certificate itself. In Docker the file
has to be mounted: `-v /path/ca.pem:/ca.pem:ro -e MATOMO_CA_FILE=/ca.pem`.

Earlier versions accepted any certificate. If the connection stops working after an
update, the error says so and names this setting.

### MCP Client Configuration

Add to your MCP client configuration (e.g., `claude_desktop_config.json`):

#### Docker

```json
{
  "mcpServers": {
    "matomo": {
      "command": "docker",
      "args": [
        "run", "-i", "--rm",
        "--env-file", "/absolute/path/to/.env",
        "matomo-mcp-server"
      ]
    }
  }
}
```

#### Node.js

```json
{
  "mcpServers": {
    "matomo": {
      "command": "node",
      "args": ["/absolute/path/to/matomo-mcp-client.js"],
      "env": {
        "MATOMO_HOST": "https://matomo.example.com",
        "MATOMO_TOKEN_AUTH": "your_token",
        "MATOMO_DEFAULT_SITE_ID": "1"
      }
    }
  }
}
```

Restart your MCP client after saving the configuration.

## Available Tools

### Traffic
| Tool | Description |
|---|---|
| `matomo_get_visits` | Visit summary: unique visitors, total visits, actions, bounce rate, avg time |
| `matomo_get_live_counters` | Real-time visitor counters for the last N minutes |
| `matomo_get_last_visits` | Detailed info on recent visits: pages, referrer, device, location |

### Pages
| Tool | Description |
|---|---|
| `matomo_get_top_pages` | Most visited page URLs with hits, time spent, load times |
| `matomo_get_page_titles` | Most visited pages by title |
| `matomo_get_entry_pages` | Top landing pages where visitors enter the site |
| `matomo_get_exit_pages` | Top exit pages where visitors leave the site |

### Site Search
| Tool | Description |
|---|---|
| `matomo_get_search_keywords` | Keywords searched on the site's internal search |
| `matomo_get_search_no_results` | Search keywords that returned no results (content gaps) |

### Performance
| Tool | Description |
|---|---|
| `matomo_get_page_performance` | Page load times: network, server, DOM processing, total |
| `matomo_get_devices` | Visitor device types: desktop, smartphone, tablet |
| `matomo_get_browsers` | Visitor browsers: Chrome, Firefox, Safari, Edge |

### Traffic Sources
| Tool | Description |
|---|---|
| `matomo_get_referrers` | Referring websites sending traffic |
| `matomo_get_search_engines` | Search engines: Google, Bing, DuckDuckGo |
| `matomo_get_ai_assistants` | AI assistants: ChatGPT, Perplexity, Claude, Gemini |
| `matomo_get_campaigns` | All traffic sources overview including campaigns |

### Segment-aware & batching (v1.7.5–1.7.8)
| Tool | Description |
|---|---|
| `matomo_count_visits_by_segment` | Count visits matching any segment via the Live API, bypassing segment archiving. Returns `{visits, byDevice, byCountryTop10}`. Use when aggregate endpoints return zero. |
| `matomo_list_segments` | List pre-defined (saved) segments. Those with `auto_archive=1` are always safe to query; ad-hoc segments may silently return 0 on locked-down tokens. |
| `matomo_batch` | Run multiple API methods in one HTTP round-trip via `API.getBulkRequest`. Great for multi-panel reports. Read methods only (`get`, `is`, `has`, `export`). |
| `matomo_get_row_evolution` | Time-series of a specific row label across periods (e.g. daily visits for one URL over 30 days). |

### Tag Manager
| Tool | Needs | Description |
|---|---|---|
| `matomo_tm_containers` | `read` | Containers of a site, their versions, and what is published in each environment |
| `matomo_tm_show` | `read` | Tags, triggers and variables of the draft or a version, and the changes from live |
| `matomo_tm_compare` | `read` | Differences between two containers or versions, also across two servers |
| `matomo_tm_edit_draft` | `draft` | Add or update one tag, trigger or variable in the draft |
| `matomo_tm_copy_to_draft` | `draft` | Replace a draft with the configuration of another container |
| `matomo_tm_publish` | `publish` | Publish the draft, or an older version to roll back |

The token also needs write access to the site in Matomo and, to publish to live,
the "Publish Live Container" capability.

How the writing tools stay safe:

- A tool above the level in `MATOMO_TM_ACCESS` is not even listed, and a site
  outside `MATOMO_TM_SITES` is refused. `siteId` is always required.
- **Editing never publishes.** What changed is read back from Matomo.
- **Publishing takes two calls.** The first changes nothing and returns the exact
  differences and a `confirmCode`. The second needs that code, and is refused if
  anything changed in between. The code does not prove that a person agreed, so
  the tool is also marked as destructive and as needing the person's ok each time.
- Refused: custom HTML and JavaScript, third-party tags (both can be accepted by
  type with `MATOMO_TM_ALLOW_TYPES`), and any change to where the tracker loads
  from or sends its visits, also through a variable that these use.
- A copy keeps the target's own Matomo address and site, and saves the old draft
  as a backup version. Settings of the container itself are not copied.
- A write is sent once, never retried. If the answer is lost, the tool reads the
  state and reports what is there.

Deleting is not offered.

## Common Parameters

Every time-based tool accepts the same scoping parameters:

| Param | Type | Description |
|---|---|---|
| `siteId` | number | Site ID. Falls back to `MATOMO_DEFAULT_SITE_ID`. |
| `period` | enum | `day`, `week`, `month`, `year`, or `range`. Default: `day`. |
| `date` | string | `today`, `yesterday`, `YYYY-MM-DD`, `last7`, `last30`, or `YYYY-MM-DD,YYYY-MM-DD` when `period=range`. |
| `limit` | number | Number of rows to return (default: 10 for most tools, 500 for `search_*`). |
| `segment` | string | Raw Matomo segment expression, e.g. `deviceType==smartphone` or `countryCode==de;browserCode==FF`. |
| `device` | enum | Sugar for the most common device segments. Combines with `segment` via AND. |

### `device` shortcuts

| Value | Expands to |
|---|---|
| `desktop` | `deviceType==desktop` |
| `mobile` | `deviceType==smartphone,deviceType==tablet,deviceType==phablet` |
| `smartphone` | `deviceType==smartphone` |
| `tablet` | `deviceType==tablet` |
| `phablet` | `deviceType==phablet` |

`mobile` bundles smartphone + tablet + phablet because most callers mean
"not desktop". Use `smartphone` if you need handheld only.

### Segment syntax

Matomo segments use `,` for OR and `;` for AND. A few useful ones:

- `deviceType==smartphone,deviceType==tablet` — mobile or tablet
- `countryCode==de;browserCode==FF` — German visitors using Firefox
- `pageUrl=@bulletin/download` — visits that saw any URL containing `bulletin/download`
- `visitorType==returning` — returning visitors only

Full reference: https://developer.matomo.org/api-reference/reporting-api-segmentation

### Segment archiving (important)

Matomo only returns aggregated metrics for a segment that has been **archived**
by the server. If your API token lacks the `process_new_segment` permission
and the segment isn't pre-archived, every reporting endpoint
(`VisitsSummary.get`, `Actions.getPageUrls`, etc.) silently returns **zero**
for every metric. This looks identical to "no traffic matched" but is
actually "the server refused to compute this on the fly".

If you pass `segment` / `device` and get empty results while an unsegmented
query returns data, you are hitting this. You have three options, in order of
effort:

1. **Use `Live.getLastVisitsDetails` instead** — the live API serves raw
   per-visit data and **does not require archiving**, so arbitrary segments
   work immediately. The downside: you get a list of visits, not a
   pre-aggregated number, so you need to count client-side. A dedicated
   `matomo_count_visits_by_segment` tool is planned for v1.7.5
   (see `ROADMAP.md`). Until then, call Matomo directly:

   ```bash
   curl -s -X POST "$MATOMO_HOST/index.php" \
     --data-urlencode "module=API" \
     --data-urlencode "method=Live.getLastVisitsDetails" \
     --data-urlencode "idSite=35" \
     --data-urlencode "period=month" --data-urlencode "date=2026-03-01" \
     --data-urlencode "segment=pageUrl=@bulletin/download;deviceType==smartphone,deviceType==tablet,deviceType==phablet" \
     --data-urlencode "filter_limit=-1" \
     --data-urlencode "format=JSON" \
     --data-urlencode "token_auth=$MATOMO_TOKEN_AUTH" \
     | jq 'length'
   ```

2. **Ask your Matomo admin** to either (a) grant `process_new_segment` on your
   token, (b) enable `enable_browser_archiving_triggering` for the site, or
   (c) pre-archive the common segments (device, country, etc.). This is the
   right fix if you rely heavily on segmented reporting.
3. **Fallback via the Matomo UI**: build the URL yourself and open it in a
   browser session that is logged in to Matomo — the UI uses the logged-in
   user's permissions, not the API token. Example:

   ```
   https://<your-matomo>/index.php?module=CoreHome&action=index
     &idSite=35&period=range&date=2025-04-24,2026-04-24
     &segment=deviceType%3D%3Dsmartphone%2CdeviceType%3D%3Dtablet%2CdeviceType%3D%3Dphablet
   ```

   Then navigate to Behaviour → Pages and filter by your URL pattern.

The MCP server itself is not limited, it faithfully forwards the segment to
Matomo. The restriction is entirely server-side and only affects the
aggregated reporting endpoints, not the Live API.

## Example Queries

- "Show me today's visit statistics"
- "What are the top 10 pages this week?"
- "How many visitors are online right now?"
- "What are people searching for on the site?"
- "Show me page load performance for the last month"
- "Which AI assistants are sending traffic?"
- "What are the top entry pages yesterday?"
- "How many mobile visits did `/bulletin/download` get in the last 12 months?"
- "Top pages for German visitors only, last 30 days"
- "Smartphone traffic share this quarter"

## Architecture

```
MCP Client (Claude Desktop/Code) <-> matomo-mcp-client (stdio) <-> Matomo API (HTTP POST)
```

1. MCP client sends tool calls via stdio
2. Server translates to Matomo API requests (POST with token in body)
3. Results returned as JSON to the MCP client

## Tests

`npm test` runs the real server over stdio against a fake Matomo on localhost. It
needs no network and no token.

## Credits

Originally inspired by [Openmost's matomo-mcp-client](https://github.com/openmost/matomo-mcp-client). This version was rewritten to connect directly to the Matomo API without a remote proxy, with an expanded set of analytics tools.

## Resources

- [Model Context Protocol](https://modelcontextprotocol.io)
- [Matomo Analytics](https://matomo.org)
- [Matomo API Reference](https://developer.matomo.org/api-reference/reporting-api)
