// claude-sonnet-5-5 migration tests (2026-12-13). claude-sonnet-4-5 was retired
// 2026-11-30; 5.5 rejects forced tool_choice, runs thinking by default, and may
// answer in prose under tool_choice:auto. These tests pin the request shape and
// the no-tool_use JSON-text fallback, per endpoint and in the /api/build proxy.

import { applyClaude55, pickToolBlock, parseJsonObjectFromText, CLAUDE_MODEL } from "../functions/_lib/claude.js";
import { onRequestPost as extractTrip } from "../functions/api/extract-trip.js";
import { onRequestPost as menu } from "../functions/api/menu.js";
import { onRequestPost as introduction } from "../functions/api/introduction.js";
import { onRequestPost as activityDetails } from "../functions/api/activity-details.js";
import { onRequestPost as build } from "../functions/api/build.js";
import { readFileSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

let passed = 0, failed = 0;
function assert(name, cond, detail = "") {
  if (cond) { passed++; console.log("  ✓", name); }
  else { failed++; console.log("  ✗", name, detail); }
}

const HERE = dirname(fileURLToPath(import.meta.url));
const realFetch = globalThis.fetch;
function mockAnthropic(respond) {
  const calls = [];
  globalThis.fetch = async (url, init) => {
    if (String(url).startsWith("https://api.anthropic.com/")) {
      const body = JSON.parse(init.body);
      calls.push(body);
      return respond(body);
    }
    return new Response("{}", { status: 404 });
  };
  return calls;
}
const jsonRes = (obj, status = 200) => new Response(JSON.stringify(obj), { status, headers: { "content-type": "application/json" } });
const req = (path, body) => new Request("https://x.test" + path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
const env = { ANTHROPIC_API_KEY: "test-key" };

console.log("=== applyClaude55 request shape ===");
{
  const forced = {
    model: "claude-sonnet-4-5", max_tokens: 100, temperature: 0, top_p: 1, top_k: 5,
    system: "sys", messages: [], tools: [{ name: "submit_x", input_schema: { type: "object" } }],
    tool_choice: { type: "tool", name: "submit_x" },
  };
  const o = applyClaude55(forced);
  assert("model is claude-sonnet-5-5", o.model === "claude-sonnet-5-5" && CLAUDE_MODEL === "claude-sonnet-5-5");
  assert("forced tool_choice replaced by auto", o.tool_choice.type === "auto" && !("name" in o.tool_choice));
  assert("temperature/top_p/top_k stripped", !("temperature" in o) && !("top_p" in o) && !("top_k" in o));
  assert("thinking is between_tools", o.thinking?.type === "between_tools");
  assert("effort defaults to medium; override honored", o.output_config.effort === "medium" && applyClaude55(forced, { effort: "high" }).output_config.effort === "high");
  assert("string system gets a tool-call instruction naming the tool", /TOOL OUTPUT RULE/.test(o.system) && o.system.includes("submit_x") && o.system.startsWith("sys"));
  assert("input not mutated", forced.model === "claude-sonnet-4-5" && forced.tool_choice.type === "tool" && forced.temperature === 0);
  const arr = applyClaude55({ ...forced, system: [{ type: "text", text: "a", cache_control: { type: "ephemeral" } }] });
  assert("array system: original blocks kept, note appended once", arr.system.length === 2 && arr.system[0].cache_control && /TOOL OUTPUT RULE/.test(arr.system[1].text));
  assert("array system: idempotent", applyClaude55(arr).system.length === 2);
  const noTools = applyClaude55({ model: "m", max_tokens: 5, system: "s", messages: [] });
  assert("no tools: no tool_choice, system untouched, still thinking+effort", !("tool_choice" in noTools) && noTools.system === "s" && noTools.thinking.type === "between_tools");
  assert("existing cache_control on tools preserved", applyClaude55({ ...forced, tools: [{ name: "submit_x", cache_control: { type: "ephemeral" } }] }).tools[0].cache_control.type === "ephemeral");
}

console.log("=== parseJsonObjectFromText / pickToolBlock ===");
{
  assert("plain JSON", parseJsonObjectFromText('{"a":1}').a === 1);
  assert("fenced JSON", parseJsonObjectFromText('Here:\n```json\n{"a":{"b":2}}\n```').a.b === 2);
  assert("JSON surrounded by prose", parseJsonObjectFromText('Sure! {"basics":{"destination":"Siesta Key"}} Hope that helps').basics.destination === "Siesta Key");
  assert("braces inside strings", parseJsonObjectFromText('x {"t":"a } b { c","n":1} y').n === 1);
  assert("garbage / empty / non-string -> null", parseJsonObjectFromText("no json") === null && parseJsonObjectFromText("") === null && parseJsonObjectFromText(null) === null);
  assert("arrays are not objects", parseJsonObjectFromText("[1,2]") === null);
  const tu = { content: [{ type: "thinking", thinking: "" }, { type: "tool_use", name: "submit_x", input: { ok: 1 } }] };
  const b1 = pickToolBlock(tu, "submit_x");
  assert("tool_use block preferred", b1?.via === "tool_use" && b1.input.ok === 1);
  assert("tool_use with other name still used", pickToolBlock({ content: [{ type: "tool_use", name: "other", input: { z: 1 } }] }, "submit_x")?.input.z === 1);
  const tx = { content: [{ type: "text", text: '{"ok":2}' }] };
  const b2 = pickToolBlock(tx, "submit_x");
  assert("no tool_use -> JSON from text fallback", b2?.via === "text" && b2.input.ok === 2);
  assert("tool input given as JSON string is parsed", pickToolBlock({ content: [{ type: "tool_use", name: "submit_x", input: '{"s":3}' }] }, "submit_x")?.input.s === 3);
  assert("nothing usable -> null", pickToolBlock({ content: [{ type: "text", text: "sorry, can't" }] }, "submit_x") === null && pickToolBlock({}, "x") === null);
}

const NARRATIVE = "I'm looking for a one night high-end experience where we can enjoy Siesta Key Beach and go to excellent restaurants. We will be driving from our condo about an hour away, so we will just arrive in the morning and leave the next day";
const EXTRACT = { basics: { destination: "Siesta Key", nights: "1", budget: "$$$$ — luxury", style: ["Beach / relaxation", "Food & wine"] }, flights: { noFlight: true } };

console.log("=== /api/extract-trip ===");
{
  let calls = mockAnthropic(() => jsonRes({ content: [{ type: "tool_use", name: "submit_trip_extract", input: EXTRACT }], stop_reason: "tool_use" }));
  let res = await extractTrip({ request: req("/api/extract-trip", { text: NARRATIVE }), env });
  let data = await res.json();
  assert("tool_use path: 200 + same shape {extracted}", res.status === 200 && data.extracted?.basics?.destination === "Siesta Key");
  assert("upstream body: 5.5, auto tool_choice, no forced tool", calls[0].model === "claude-sonnet-5-5" && calls[0].tool_choice.type === "auto" && calls[0].thinking.type === "between_tools");
  assert("upstream body: instruction names the tool", /submit_trip_extract/.test(calls[0].system));

  calls = mockAnthropic(() => jsonRes({ content: [{ type: "text", text: "Here you go:\n```json\n" + JSON.stringify(EXTRACT) + "\n```" }], stop_reason: "end_turn" }));
  res = await extractTrip({ request: req("/api/extract-trip", { text: NARRATIVE }), env });
  data = await res.json();
  assert("NO tool_use: falls back to JSON in text, same {extracted} shape", res.status === 200 && data.extracted?.basics?.destination === "Siesta Key" && data.extracted.flights.noFlight === true);

  mockAnthropic(() => jsonRes({ content: [{ type: "text", text: "I can't help with that." }] }));
  res = await extractTrip({ request: req("/api/extract-trip", { text: NARRATIVE }), env });
  assert("unusable output -> 502 with message (unchanged contract)", res.status === 502 && /structured input/.test((await res.json()).error.message));

  mockAnthropic(() => jsonRes({ content: [{ type: "tool_use", name: "submit_trip_extract", input: { basics: {} } }] }));
  res = await extractTrip({ request: req("/api/extract-trip", { text: NARRATIVE }), env });
  assert("no destination -> 422 (unchanged)", res.status === 422);

  mockAnthropic(() => jsonRes({ type: "error", error: { type: "not_found_error", message: "model gone" } }, 404));
  res = await extractTrip({ request: req("/api/extract-trip", { text: NARRATIVE }), env });
  data = await res.json();
  assert("upstream 404 -> 502 with Upstream 404 + detail", res.status === 502 && data.error.message === "Upstream 404" && /model gone/.test(data.error.detail));
}

console.log("=== /api/menu, /api/introduction, /api/activity-details ===");
{
  const MENU = { signature_dishes: [{ name: "Grouper", description: "pan-seared" }], mains: [], appetizers: [], wine_and_drinks: [] };
  let calls = mockAnthropic(() => jsonRes({ content: [{ type: "text", text: JSON.stringify(MENU) }] }));
  let res = await menu({ request: req("/api/menu", { name: "Test Bistro", location: "Siesta Key, FL" }), env });
  let data = await res.json();
  assert("menu: text-only JSON fallback -> {menu}", res.status === 200 && data.menu?.signature_dishes?.[0]?.name === "Grouper");
  assert("menu: request is 5.5 + auto", calls[0].model === "claude-sonnet-5-5" && calls[0].tool_choice.type === "auto");

  mockAnthropic(() => jsonRes({ content: [{ type: "tool_use", name: "submit_activity_details", input: { best_time: "Morning", typical_duration: "2h" } }] }));
  res = await activityDetails({ request: req("/api/activity-details", { name: "Siesta Beach", location: "Siesta Key, FL" }), env });
  data = await res.json();
  assert("activity-details: tool_use -> {details}", res.status === 200 && data.details?.best_time === "Morning");

  mockAnthropic(() => jsonRes({ content: [{ type: "text", text: '{"arc":"One night on Siesta Key.","differentiators":"NONE_FLAGGED"}' }] }));
  res = await introduction({ request: req("/api/introduction", { days: ["Day 1 (Siesta Key): arrive, beach, dinner"], destination: "Siesta Key" }), env });
  data = await res.json();
  assert("introduction: text-only JSON fallback -> {arc, differentiators}", res.status === 200 && data.arc === "One night on Siesta Key." && data.differentiators === "NONE_FLAGGED", "status " + res.status);
}

console.log("=== /api/build proxy ===");
function sse(events) {
  const enc = new TextEncoder();
  return new Response(new ReadableStream({ start(c) { for (const e of events) c.enqueue(enc.encode("event: " + e.type + "\ndata: " + JSON.stringify(e) + "\n\n")); c.close(); } }), { status: 200, headers: { "content-type": "text/event-stream" } });
}
async function runBuild(events, body) {
  const calls = mockAnthropic(() => sse(events));
  const res = await build({ request: req("/api/build", body), env: { ANTHROPIC_API_KEY: "k" }, waitUntil() {} });
  const text = await res.text();
  const lines = text.split("\n").filter(Boolean).map((l) => JSON.parse(l));
  return { calls, lines, deltas: lines.filter((l) => l.type === "delta").map((l) => l.text).join("") };
}
const clientBody = { model: "claude-sonnet-5-5", max_tokens: 100, system: [{ type: "text", text: "s" }], messages: [{ role: "user", content: "hi" }], tools: [{ name: "submit_trip_plan", input_schema: { type: "object" } }], tool_choice: { type: "auto" } };
{
  // old client body replayed on resume: forced tool + old model
  const old = { ...clientBody, model: "claude-sonnet-4-5", tool_choice: { type: "tool", name: "submit_trip_plan" } };
  const toolEvents = [
    { type: "content_block_start", index: 0, content_block: { type: "thinking" } },
    { type: "content_block_delta", index: 0, delta: { type: "thinking_delta", thinking: "ignored" } },
    { type: "content_block_start", index: 1, content_block: { type: "tool_use", name: "submit_trip_plan" } },
    { type: "content_block_delta", index: 1, delta: { type: "input_json_delta", partial_json: '{"days":' } },
    { type: "content_block_delta", index: 1, delta: { type: "input_json_delta", partial_json: "[]}" } },
    { type: "message_delta", delta: { stop_reason: "tool_use" } },
  ];
  let r = await runBuild(toolEvents, old);
  assert("build: stale client body is rewritten (model, auto, thinking)", r.calls[0].model === "claude-sonnet-5-5" && r.calls[0].tool_choice.type === "auto" && r.calls[0].thinking.type === "between_tools" && r.calls[0].stream === true);
  assert("build: effort high", r.calls[0].output_config.effort === "high");
  assert("build: tool JSON streamed exactly, thinking ignored", r.deltas === '{"days":[]}', r.deltas);
  assert("build: done event len matches", r.lines.at(-1).type === "done" && r.lines.at(-1).len === 11);

  // prose before tool call must NOT pollute the tool JSON
  r = await runBuild([
    { type: "content_block_start", index: 0, content_block: { type: "text" } },
    { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "I will submit the plan now." } },
    ...toolEvents.slice(2),
  ], clientBody);
  assert("build: prose before tool_use is dropped from tool JSON", r.deltas === '{"days":[]}', r.deltas);

  // NO tool_use: JSON in text is recovered and emitted like tool input
  r = await runBuild([
    { type: "content_block_start", index: 0, content_block: { type: "text" } },
    { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: 'Here is the plan: {"days":[{"label":"Day 1"}]}' } },
    { type: "message_delta", delta: { stop_reason: "end_turn" } },
  ], clientBody);
  assert("build: no tool_use -> JSON recovered from text", r.deltas === '{"days":[{"label":"Day 1"}]}', r.deltas);
  assert("build: recovered stream still ends with done", r.lines.at(-1).type === "done" && r.lines.at(-1).len > 0);
}

console.log("=== no retired model left in source ===");
{
  const walk = (d) => readdirSync(d, { withFileTypes: true }).flatMap((e) => e.isDirectory() ? walk(join(d, e.name)) : [join(d, e.name)]);
  const files = [...walk(join(HERE, "..", "functions")), join(HERE, "..", "src", "App.jsx")].filter((f) => /\.(js|jsx)$/.test(f));
  const bad = files.filter((f) => /claude-sonnet-4-[56]/.test(readFileSync(f, "utf8").replace(/\/\/[^\n]*/g, "")));
  assert("no claude-sonnet-4-x model ids in functions/ or src/App.jsx", bad.length === 0, bad.join(","));
  const app = readFileSync(join(HERE, "..", "src", "App.jsx"), "utf8");
  assert("client has no forced tool_choice", !/type: "tool", name:/.test(app));
}

globalThis.fetch = realFetch;
console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
