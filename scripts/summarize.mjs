// Prints a markdown table of results/*.json for the findings write-up.
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";

const dir = join(import.meta.dirname, "..", "results");
const rows = [];
for (const f of (await readdir(dir)).filter((f) => f.endsWith(".json"))) {
  const r = JSON.parse(await readFile(join(dir, f), "utf8"));
  const o = r.observations;
  const kind = o.checkoutKind ?? `${o.firstKind}/${o.secondKind}`;
  const cbs = o.callbacks ?? `s1:${o.session1Callbacks} s2:${o.session2Callbacks}`;
  const popup =
    o.popupClosedByRemoval ?? o.popupClosedByDestroy ?? o.popupClosedByCancel ?? o.popupClosedAfterError ??
    o.firstPopupStillOpenAfterSecondStart ?? "";
  const errors = r.events.filter((e) => /error|rejected|threw|ignored/i.test(e.type)).map((e) => e.type);
  rows.push([r.scenario, r.method, r.browser, r.sdkVersion, kind, String(cbs), String(popup), [...new Set(errors)].join(" ")]);
}
rows.sort((a, b) => a.join().localeCompare(b.join()));
console.log("| scenario | method | browser | v6 | checkout | callbacks | popup flag* | errors/notes |");
console.log("|---|---|---|---|---|---|---|---|");
for (const r of rows) console.log(`| ${r.join(" | ")} |`);
console.log("\n*popup flag: closedByRemoval / closedByDestroy / closedByCancel / closedAfterError / firstStillOpen, per scenario.");
