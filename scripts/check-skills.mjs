// One canonical copy of the shared skill sections (issue #59).
//
// "Site selection" and "Fallback when segments return zero" live in the
// discover-sites skill. The analysis skills point to it by name and keep only
// their own lines. Copies drifted before (two had the Matomo UI URL, two did
// not), so this fails when a shared step reappears outside discover-sites or a
// skill stops pointing to it.
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const root = join(dirname(fileURLToPath(import.meta.url)), "..", "skills");
const CANONICAL = "discover-sites";
const ANALYSIS = ["page-events-analysis", "performance-diagnostic", "search-insights", "traffic-report"];
// Lines that belong to the shared steps only: each must appear in discover-sites alone.
const SHARED_MARKERS = [
  "## Fallback when segments return zero",
  "Check `matomo_list_segments`",
  "Longer-term fix",
  "call `matomo_list_sites`, present a short numbered list",
];

const read = (skill) => readFileSync(join(root, skill, "SKILL.md"), "utf8");
const problems = [];

const canonical = read(CANONICAL);
for (const marker of SHARED_MARKERS.slice(0, 3)) {
  if (!canonical.includes(marker)) problems.push(`${CANONICAL}: missing the canonical "${marker}"`);
}
for (const skill of ANALYSIS) {
  const body = read(skill);
  for (const marker of SHARED_MARKERS) {
    if (body.includes(marker)) problems.push(`${skill}: carries a copy of "${marker}"; point to ${CANONICAL}`);
  }
  if (!body.includes(`\`${CANONICAL}\``)) problems.push(`${skill}: does not point to \`${CANONICAL}\``);
}

if (problems.length) {
  console.error(problems.join("\n"));
  process.exit(1);
}
console.log(`skills ok: the shared sections live in ${CANONICAL} only, and ${ANALYSIS.length} skills point to it`);
