// Bundled by esbuild from src/ (pnpm bundle); do not edit.

// src/mask.ts
function safeSlicePrefix(text, max) {
  if (max <= 0) return "";
  if (text.length <= max) return text;
  const code = text.charCodeAt(max - 1);
  return code >= 55296 && code <= 56319 ? text.slice(0, max - 1) : text.slice(0, max);
}

// src/ledger-format.ts
function buildLedgerPrompt(previous, chunk, maxChars, focus) {
  return [
    `Current ledger:
${previous || "(empty: this is the first eviction)"}`,
    focus ? `The user asked this compaction to keep or stress: ${focus}` : "",
    `Newly archived history (#seq prefixes are archive seq numbers; "[strata elided \u2026]" marks results kept only in the archive):
${chunk}`,
    `Write the updated ledger. Stay under ${maxChars.toLocaleString("en-US")} characters.`
  ].filter(Boolean).join("\n\n");
}
var OLDER_ITEMS_TRIMMED = "\u2026[older items trimmed]";
var ITEMS_TRIMMED = "\u2026[trimmed]";
function sectionMeta(heading) {
  const lower = heading.toLowerCase();
  if (lower.includes("current state")) return { priority: 6, keepNewest: true };
  if (lower.includes("constraint") || lower.includes("preference")) return { priority: 5, keepNewest: true, retainUserConstraints: true };
  if (lower.includes("open item")) return { priority: 4, keepNewest: true };
  if (lower.includes("dead end")) return { priority: 3, keepNewest: true };
  if (lower.includes("goal")) return { priority: 2, keepNewest: false };
  if (lower.includes("decision")) return { priority: 1, keepNewest: true };
  return { priority: 0, keepNewest: true };
}
function constraintPriority(line) {
  if (/\bSUPERSEDED\b/i.test(line)) return 0;
  const tag = /^\s*(?:[-*+]|\d+[.)])?\s*\[(USER|AGENT)\]/i.exec(line)?.[1].toUpperCase();
  if (tag === "AGENT") return 1;
  return tag === "USER" ? 3 : 2;
}
function trimMarker(section) {
  return section.keepNewest && !section.retainUserConstraints ? OLDER_ITEMS_TRIMMED : ITEMS_TRIMMED;
}
function renderSections(preamble, sections) {
  const blocks = [];
  if (preamble) blocks.push(preamble);
  for (const s of sections) {
    const body = [];
    if (s.trimmed && s.keepNewest) body.push(trimMarker(s));
    body.push(...s.lines);
    if (s.trimmed && !s.keepNewest) body.push(trimMarker(s));
    blocks.push(body.length ? `${s.heading}
${body.join("\n")}` : s.heading);
  }
  return blocks.join("\n\n");
}
function trimLedger(ledger, maxChars, note = "\n\u2026[ledger cut to its budget]") {
  if (maxChars <= 0) return "";
  if (ledger.length <= maxChars) return ledger;
  const rawLines = ledger.split("\n");
  const preambleLines = [];
  const sections = [];
  for (const line of rawLines) {
    if (line.startsWith("## ")) {
      const meta = sectionMeta(line);
      sections.push({ heading: line, ...meta, lines: [], trimmed: false });
    } else if (sections.length === 0) {
      preambleLines.push(line);
    } else if (line.trim()) {
      sections[sections.length - 1].lines.push(line);
    }
  }
  if (sections.length === 0) {
    if (maxChars <= note.length) return safeSlicePrefix(ledger, maxChars);
    return `${safeSlicePrefix(ledger, maxChars - note.length).trimEnd()}${note}`;
  }
  let preamble = preambleLines.join("\n").trim();
  let current = renderSections(preamble, sections);
  if (current.length > maxChars && preamble) {
    preamble = "";
    current = renderSections(preamble, sections);
  }
  while (current.length > maxChars && sections.length > 0) {
    const ordered = [...sections].sort((a, b) => a.priority - b.priority);
    const empty = ordered.find((s2) => s2.lines.length === 0);
    if (empty) {
      sections.splice(sections.indexOf(empty), 1);
      current = renderSections(preamble, sections);
      continue;
    }
    const s = ordered[0];
    const overflow = current.length - maxChars;
    const markerSize = trimMarker(s).length + 1;
    if (s.trimmed && (overflow <= markerSize || s.lines.length === 1)) {
      s.trimmed = false;
    } else if (s.lines.length > 1) {
      if (s.retainUserConstraints) {
        const index = s.lines.reduce((lowest, line, i) => constraintPriority(line) < constraintPriority(s.lines[lowest]) ? i : lowest, 0);
        s.lines.splice(index, 1);
      } else if (s.keepNewest) s.lines.shift();
      else s.lines.pop();
      s.trimmed = true;
    } else {
      const target = s.lines[0].length - overflow - 1;
      if (target >= 24 && target < s.lines[0].length) {
        s.lines[0] = `${safeSlicePrefix(s.lines[0], target).trimEnd()}\u2026`;
      } else if (sections.length > 1) {
        sections.splice(sections.indexOf(s), 1);
      } else {
        const room = maxChars - s.heading.length - 2;
        if (room >= 1 && room < s.lines[0].length) {
          s.lines[0] = `${safeSlicePrefix(s.lines[0], room).trimEnd()}\u2026`;
        } else {
          break;
        }
      }
    }
    current = renderSections(preamble, sections);
  }
  if (current.length <= maxChars) return current;
  if (maxChars <= note.length) return safeSlicePrefix(current, maxChars);
  return `${safeSlicePrefix(current, maxChars - note.length).trimEnd()}${note}`;
}
export {
  buildLedgerPrompt,
  trimLedger
};
