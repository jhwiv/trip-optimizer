// "Your trip" card line: Chip approved Dec 13, 2026 —
// "Fix: drop \"from EWR\" when driving" and "Fix: \"1 nights\" to \"1 night\"".
import { readFileSync } from "node:fs";
import { formatNightsPart, formatOriginPart } from "../src/tripRecapLine.js";

let passed = 0, failed = 0;
function assert(name, cond, detail = "") {
  if (cond) { passed++; console.log("  ✓", name); }
  else { failed++; console.log("  ✗", name, detail); }
}
const code = (v) => { const m = String(v || "").trim().match(/^([A-Za-z]{3})\b/); return m ? m[1].toUpperCase() : ""; };

assert("noFlight (drive-in) hides origin", formatOriginPart({ noFlight: true, homeAirport: "EWR" }, code) === null);
assert("flying shows \"from EWR\"", formatOriginPart({ noFlight: false, homeAirport: "EWR" }, code) === "from EWR");
assert("flying with long airport label shows code", formatOriginPart({ homeAirport: "EWR — Newark Liberty Intl" }, code) === "from EWR");
assert("no home airport → no origin", formatOriginPart({ noFlight: false, homeAirport: "" }, code) === null);
assert("nights=1 → \"1 night\"", formatNightsPart("1") === "1 night");
assert("nights=1 (number) → \"1 night\"", formatNightsPart(1) === "1 night");
assert("nights=2 → \"2 nights\"", formatNightsPart("2") === "2 nights");
assert("nights=3 → \"3 nights\"", formatNightsPart("3") === "3 nights");
assert("blank nights → omitted", formatNightsPart("") === null);

// Chip's drive-in case, joined the way the card joins it.
const line = ["Siesta Key", formatNightsPart("1"), formatOriginPart({ noFlight: true, homeAirport: "EWR" }, code)].filter(Boolean).join("  ·  ");
assert("drive-in line has no 'from EWR' and reads '1 night'", line === "Siesta Key  ·  1 night", line);

// Both "Your trip" render sites (summary card + build-progress recap) use the helpers.
const app = readFileSync(new URL("../src/App.jsx", import.meta.url), "utf8");
assert("helpers used at both recap sites", (app.match(/formatOriginPart\(flights/g) || []).length === 2);

console.log(`${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
