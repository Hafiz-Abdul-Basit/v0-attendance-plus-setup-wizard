/**
 * JSON-style config keys written in a task, for the detail panel's
 * "Keys & SQL" tab only (the export pack does its own extraction):
 *
 *   In ActionBoardFilterConfiguration:
 *
 *   "GraduationYearFilter": true
 *   "Azure": { "ServiceBus": { "Enabled": true } }
 *
 * Finds `"Key": value` lines (true / false / null / number / "string" /
 * {…} / […]) and takes the text exactly as written via `findVerbatim`
 * (read-only use). Keys nested inside a block are covered by that block.
 * The nearest line above ending in ":" is used as the location.
 */

import { findVerbatim, plainText, type VerbatimSource } from "./verbatim"

export interface JsonKey {
  key: string
  /** Value as written (one line), or "{…}" / "[…]" for blocks. */
  value: string
  /** Snippet exactly as written in the task, ready to paste. */
  snippet: string
  /** "In ActionBoardFilterConfiguration:" → "ActionBoardFilterConfiguration". */
  location: string
  source: "description" | "comment"
}

const KEY_LINE = /^\s*"([A-Za-z_$][\w.$\-]*)"\s*:\s*(.*)$/

/** End (exclusive) of the {…} / […] starting at `i`, or -1. */
function blockEnd(text: string, i: number): number {
  let depth = 0
  let inStr = false
  for (let k = i; k < text.length && k - i < 20_000; k++) {
    const ch = text[k]
    if (inStr) {
      if (ch === "\\") k++
      else if (ch === '"') inStr = false
      continue
    }
    if (ch === '"') inStr = true
    else if (ch === "{" || ch === "[") depth++
    else if (ch === "}" || ch === "]") {
      depth--
      if (depth === 0) return k + 1
    }
  }
  return -1
}

function locationAbove(lines: string[], idx: number): string {
  for (let j = idx - 1; j >= 0 && j >= idx - 6; j--) {
    const l = lines[j].trim()
    if (!l) continue
    if (/[{}[\]]/.test(l) || KEY_LINE.test(l)) return ""
    if (/:\s*$/.test(l)) {
      const words = l.replace(/:\s*$/, "").trim()
      // "In ActionBoardFilterConfiguration" / "Add below in X" → "X"
      const m = words.match(/(?:\bin|\bto|\binto|\bunder)\s+(.+)$/i)
      return (m ? m[1] : words).trim().slice(0, 80)
    }
    return ""
  }
  return ""
}

export function findJsonKeys(
  description: string | null | undefined,
  comments: Array<{ text: string; date?: string | null }>,
): JsonKey[] {
  const sources: Array<VerbatimSource & { kind: "description" | "comment" }> = []
  if (description) sources.push({ text: description, date: "", kind: "description" })
  for (const c of comments) if (c.text) sources.push({ text: c.text, date: c.date ?? "", kind: "comment" })

  const found = new Map<string, JsonKey>()
  for (const src of sources) {
    const text = plainText(src.text)
    const lines = text.split("\n")
    const offsets: number[] = []
    let pos = 0
    for (const l of lines) {
      offsets.push(pos)
      pos += l.length + 1
    }
    let skipUntil = -1
    for (let i = 0; i < lines.length; i++) {
      if (offsets[i] < skipUntil) continue
      const m = KEY_LINE.exec(lines[i])
      if (!m) continue
      const key = m[1]
      let rest = m[2].trim()
      let value: string
      let snippet: string | null = null
      const lineStart = offsets[i] + lines[i].indexOf('"')
      if (rest === "" && i + 1 < lines.length) rest = lines[i + 1].trim() // value on the next line
      if (rest.startsWith("{") || rest.startsWith("[")) {
        const at = text.indexOf(rest[0], lineStart)
        const end = at >= 0 ? blockEnd(text, at) : -1
        if (end > 0) skipUntil = end // nested keys belong to this block
        value = rest[0] === "{" ? "{…}" : "[…]"
        snippet = findVerbatim([src], key, "")
        if (!snippet && end > 0) snippet = text.slice(lineStart, end)
      } else {
        const v = rest.match(/^("(?:[^"\\]|\\.)*"|true|false|null|-?\d+(?:\.\d+)?)/i)
        if (!v) continue
        value = v[1]
        snippet = findVerbatim([src], key, value.replace(/^"|"$/g, "")) ?? `"${key}": ${value}`
      }
      // Later sources (newer comments) win for the same key.
      found.set(key.toLowerCase(), {
        key,
        value,
        snippet: (snippet ?? `"${key}": ${value}`).trim(),
        location: locationAbove(lines, i),
        source: src.kind,
      })
    }
  }
  return [...found.values()]
}
