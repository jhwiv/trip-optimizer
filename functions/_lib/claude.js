// Shared Anthropic helpers for every Pages Function that calls Claude.
//
// Why this exists (2026-12-13): claude-sonnet-4-5 was retired on 2026-11-30, so
// every AI call returned 404 (surfaced to users as "Extraction failed (502)").
// The app now runs on claude-sonnet-5-5, which differs from 4.5 in ways that
// matter here:
//   - Forced tool use is REJECTED (400): tool_choice {type:"tool"|"any"}.
//     We send tool_choice {type:"auto"} and tell the model, in the system
//     prompt, to answer by calling the tool.
//   - Thinking is ON by default and counts toward max_tokens. We send
//     thinking {type:"between_tools"} (the lowest setting) so max_tokens
//     budgets stay meaningful, plus an explicit output_config.effort.
//   - temperature / top_p / top_k are rejected, so we strip them.
//   - Because the model may answer in prose instead of calling the tool, every
//     reader must fall back to parsing a JSON object out of the text blocks.
//
// Docs: https://platform.claude.com/docs/en/models/sonnet-5-5/migration-guide

export const CLAUDE_MODEL = "claude-sonnet-5-5";

function toolNote(names) {
  const list = names.map((n) => `\`${n}\``).join(" / ");
  return (
    `TOOL OUTPUT RULE: deliver your answer by calling the ${list} tool exactly once, with every field filled per its schema. ` +
    `Do not write any prose before or after the tool call. If you cannot call the tool, reply with ONLY the same fields as a single JSON object (no markdown fences, no commentary).`
  );
}

/**
 * Convert a request body written for an older Claude model into one that
 * claude-sonnet-5-5 accepts. Pure: returns a new object, never mutates input.
 *   opts.effort — output_config.effort (default "medium")
 */
export function applyClaude55(body, opts = {}) {
  const out = { ...body, model: CLAUDE_MODEL };
  delete out.temperature;
  delete out.top_p;
  delete out.top_k;

  if (!out.thinking) out.thinking = { type: "between_tools" };
  out.output_config = { ...(out.output_config || {}), effort: out.output_config?.effort || opts.effort || "medium" };

  if (Array.isArray(out.tools) && out.tools.length > 0) {
    const forced = out.tool_choice && (out.tool_choice.type === "tool" || out.tool_choice.type === "any");
    const names = forced && out.tool_choice.name
      ? [out.tool_choice.name]
      : out.tools.map((t) => t?.name).filter(Boolean);
    out.tool_choice = { type: "auto" };
    const note = toolNote(names);
    if (typeof out.system === "string") {
      out.system = `${out.system}\n\n${note}`;
    } else if (Array.isArray(out.system)) {
      const already = out.system.some((b) => typeof b?.text === "string" && b.text.startsWith("TOOL OUTPUT RULE:"));
      out.system = already ? out.system : [...out.system, { type: "text", text: note }];
    } else {
      out.system = note;
    }
  } else if (out.tool_choice && (out.tool_choice.type === "tool" || out.tool_choice.type === "any")) {
    delete out.tool_choice;
  }
  return out;
}

/** Find the first balanced {...} object in text and JSON.parse it. null if none. */
export function parseJsonObjectFromText(text) {
  if (typeof text !== "string") return null;
  let s = text.trim();
  if (!s) return null;
  const fence = s.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fence) s = fence[1].trim();
  try {
    const v = JSON.parse(s);
    if (v && typeof v === "object" && !Array.isArray(v)) return v;
  } catch {}
  for (let start = s.indexOf("{"); start !== -1; start = s.indexOf("{", start + 1)) {
    let depth = 0;
    let inStr = false;
    let esc = false;
    for (let i = start; i < s.length; i++) {
      const ch = s[i];
      if (inStr) {
        if (esc) esc = false;
        else if (ch === "\\") esc = true;
        else if (ch === '"') inStr = false;
        continue;
      }
      if (ch === '"') inStr = true;
      else if (ch === "{") depth++;
      else if (ch === "}") {
        depth--;
        if (depth === 0) {
          try {
            const v = JSON.parse(s.slice(start, i + 1));
            if (v && typeof v === "object" && !Array.isArray(v)) return v;
          } catch {}
          break;
        }
      }
    }
  }
  return null;
}

/** Concatenate all text blocks of a Messages API response. */
export function textFromPayload(payload) {
  return Array.isArray(payload?.content)
    ? payload.content.filter((c) => c?.type === "text").map((c) => String(c?.text || "")).join("\n")
    : "";
}

/**
 * Pull the structured result out of a Messages API response. Returns
 * { input, via: "tool_use" | "text" } or null. Order: tool_use block named
 * toolName -> any tool_use with an object input -> JSON object parsed from the
 * text blocks (the model may answer in prose under tool_choice:auto).
 */
export function pickToolBlock(payload, toolName) {
  const content = Array.isArray(payload?.content) ? payload.content : [];
  const asObj = (v) => {
    if (v && typeof v === "object" && !Array.isArray(v)) return v;
    if (typeof v === "string") return parseJsonObjectFromText(v);
    return null;
  };
  const uses = content.filter((c) => c?.type === "tool_use");
  const named = uses.find((c) => c?.name === toolName && asObj(c.input));
  if (named) return { input: asObj(named.input), via: "tool_use" };
  const any = uses.find((c) => asObj(c.input));
  if (any) return { input: asObj(any.input), via: "tool_use" };
  const parsed = parseJsonObjectFromText(textFromPayload(payload));
  if (parsed) return { input: parsed, via: "text" };
  return null;
}
