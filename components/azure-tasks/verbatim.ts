/**
 * Find a key exactly as the task wrote it, so key-changes.txt can show a
 * snippet that is ready to copy / paste / replace:
 *
 *   "InputDetailsTitle": "Chronic Input Details"
 *   "Azure": { "ServiceBus": { "Enabled": true, … } }      (whole block)
 *   showHistoryData  : true
 *
 * The AI only tells us WHICH key and value; the text itself always comes
 * from the task (description, comments, attached text files).
 */

export interface VerbatimSource {
  /** Description, comment or attachment text (HTML or plain). */
  text: string
  /** ISO date; later sources win when several hold the same key. "" = description. */
  date: string
  /** Where the text is, for headers: "description", "comment 2026-10-23", "attached file x.txt". */
  label?: string
}

const MAX_BLOCK = 20_000

/** HTML → plain text with line breaks kept (works without a DOM, e.g. in tests). */
export function plainText(s: string): string {
  let t = s ?? ""
  // Only real HTML tags — "<QA-MessageHub-Host>" in a URL is text, not a tag.
  const TAG = /<\/?(?:div|p|br|span|li|ul|ol|table|tbody|thead|tr|td|th|b|i|u|s|strong|em|pre|code|a|h[1-6]|img|font|blockquote|hr|sup|sub)\b[^>]*>/gi
  if (TAG.test(t)) {
    t = t
      .replace(/<br\s*\/?>/gi, "\n")
      .replace(/<\/(p|div|li|tr|h[1-6]|pre)>/gi, "\n")
      .replace(TAG, "")
  }
  return t
    .replace(/&nbsp;/g, " ")
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n)))
    .replace(/&amp;/g, "&")
    .replace(/[​‌‍﻿]/g, "")
    .replace(/ /g, " ")
    .replace(/[“”]/g, '"')
    .replace(/[‘’]/g, "'")
    .replace(/\r\n?/g, "\n")
}

const flat = (s: string) => s.toLowerCase().replace(/[\s"'`\\]/g, "")
const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")

/** End index (exclusive) of the bracketed value starting at `i` ({ or [), or -1. */
function blockEnd(text: string, i: number): number {
  const open = text[i]
  const close = open === "{" ? "}" : "]"
  let depth = 0
  let inStr = false
  for (let k = i; k < text.length && k - i < MAX_BLOCK; k++) {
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
      if (depth === 0) return ch === close ? k + 1 : -1
    }
  }
  return -1
}

/** Snippet for `name` (as a property / setting) at every place it occurs. */
function snippetsFor(text: string, name: string, value: string): string[] {
  const out: string[] = []
  const re = new RegExp(`(["']?)${esc(name)}\\1[ \\t]*[:=][ \\t]*`, "gi")
  for (const m of text.matchAll(re)) {
    const start = m.index ?? 0
    // Must start a token, not sit inside a longer name ("XShowY").
    if (start > 0 && /[\w$]/.test(text[start - 1])) continue
    let i = start + m[0].length
    while (i < text.length && text[i] === "\n") i++ // value on the next line
    let end: number
    const ch = text[i]
    if (ch === "{" || ch === "[") {
      end = blockEnd(text, i)
      if (end < 0) continue
    } else if (ch === '"' || ch === "'") {
      end = i + 1
      while (end < text.length && text[end] !== ch && text[end] !== "\n") end += text[end] === "\\" ? 2 : 1
      if (text[end] !== ch) continue
      end += 1
    } else {
      end = text.indexOf("\n", i)
      if (end < 0) end = text.length
      // Unquoted value: stop right after it, so prose after it on the same
      // line ("FooMode = A or FooMode = B") isn't copied as part of the value.
      const rest = text.slice(i, end)
      const want = (value ?? "").trim()
      if (want && rest.toLowerCase().startsWith(want.toLowerCase())) {
        const after = rest.slice(want.length)
        if (!/^[\w.\-]/.test(after)) end = i + want.length
      }
    }
    out.push(tidy(text.slice(start, end)))
  }
  return out
}

/**
 * The key as written in the LATEST source that has it, whatever its value
 * (nested keys: the whole top-level block). `value` only helps to end an
 * unquoted value at the right place.
 */
export function keySnippets(sources: VerbatimSource[], key: string, value: string): string[] {
  const segs = key.split(/\s*(?::|>|›|\/)\s*/).map((s) => s.trim()).filter(Boolean)
  if (!segs.length) return []
  const ordered = [...sources].sort((a, b) => (b.date || "").localeCompare(a.date || ""))
  for (const name of new Set([segs[0], key, segs[segs.length - 1]])) {
    for (const src of ordered) {
      const found = snippetsFor(plainText(src.text), name, value)
      if (found.length) return found
    }
  }
  return []
}

/** Drop blank lines (HTML often doubles them) and the common indent; trim line ends and a trailing comma. */
function tidy(s: string): string {
  const lines = s.split("\n").map((l) => l.replace(/\s+$/, "")).filter((l) => l.trim() !== "")
  if (lines.length > 1) {
    const indent = Math.min(...lines.slice(1).map((l) => l.match(/^ */)![0].length))
    for (let k = 1; k < lines.length; k++) lines[k] = lines[k].slice(indent)
  }
  return lines.join("\n").replace(/,\s*$/, "")
}

/**
 * A SQL script exactly as the task wrote it, or null if the task has no
 * such text. Whitespace / line breaks may differ (HTML loses them), and
 * the model may have trimmed a trailing GO or ";" — everything else must
 * match character for character. Returns the task's own slice of text.
 */
export function findVerbatimSql(sources: VerbatimSource[], sql: string): string | null {
  return findSqlInTask(sources, sql)?.text ?? null
}

/**
 * Smallest edit distance between `want` and some prefix of `text`, and that
 * prefix's length. Gives up (null) as soon as the distance must exceed `max`.
 */
function bestPrefix(want: string, text: string, max: number): { dist: number; len: number } | null {
  let prev = new Uint32Array(text.length + 1)
  let cur = new Uint32Array(text.length + 1)
  for (let j = 0; j <= text.length; j++) prev[j] = j
  for (let i = 1; i <= want.length; i++) {
    cur[0] = i
    let rowMin = i
    for (let j = 1; j <= text.length; j++) {
      const v = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (want[i - 1] === text[j - 1] ? 0 : 1))
      cur[j] = v
      if (v < rowMin) rowMin = v
    }
    if (rowMin > max) return null
    ;[prev, cur] = [cur, prev]
  }
  let best = { dist: Number.MAX_SAFE_INTEGER, len: 0 }
  for (let j = 1; j <= text.length; j++) if (prev[j] < best.dist) best = { dist: prev[j], len: j }
  return best
}

/**
 * Like findVerbatimSql, and also says whether the model's copy had small
 * slips (a typo such as "AFF" for "ADD", a dropped character). In that case
 * the task's own text is still returned — never the model's — with
 * `corrected: true`. Larger differences return null.
 */
export function findSqlInTask(
  sources: VerbatimSource[],
  sql: string,
): { text: string; corrected: boolean; from?: string } | null {
  const want = sql.replace(/\s+/g, "").replace(/(;|go)+$/i, "").toLowerCase()
  if (want.length < 6) return null
  const ordered = [...sources].sort((a, b) => (a.date || "").localeCompare(b.date || ""))
  let exact: string | null = null
  let exactFrom: string | undefined
  let near: { text: string; dist: number; from?: string } | null = null
  for (const src of ordered) {
    const text = plainText(src.text)
    // Non-whitespace characters and where each one sits in the original.
    let squeezed = ""
    const pos: number[] = []
    for (let i = 0; i < text.length; i++) {
      if (/\s/.test(text[i])) continue
      squeezed += text[i].toLowerCase()
      pos.push(i)
    }
    const slice = (from: number, to: number) => {
      let end = pos[to - 1] + 1
      // Keep the ";" / GO that closes the statement in the task, if it's right there.
      const tail = text.slice(end).match(/^[ \t]*;?(?:\s*\n[ \t]*GO\b)?/i)
      if (tail) end += tail[0].length
      return text
        .slice(pos[from], end)
        .split("\n")
        .map((l) => l.replace(/\s+$/, ""))
        .filter((l, i, all) => l !== "" || (i > 0 && all[i - 1] !== "")) // collapse blank-line runs (HTML doubles them)
        .join("\n")
        .trim()
    }
    const at = squeezed.indexOf(want)
    if (at >= 0) {
      exact = slice(at, at + want.length) // later sources overwrite earlier ones
      exactFrom = src.label
      continue
    }
    if (exact || want.length > 12_000) continue
    // Near match: a few characters different anywhere. Candidate starts come
    // from a short anchor at the start, or one at the end (the typo can sit in
    // either); the end of the match is then found by alignment.
    const A = Math.min(12, Math.floor(want.length / 4))
    const allowed = Math.max(2, Math.floor(want.length * 0.03))
    const starts = new Set<number>()
    for (let s = squeezed.indexOf(want.slice(0, A)); s >= 0 && starts.size < 50; s = squeezed.indexOf(want.slice(0, A), s + 1)) starts.add(s)
    const tailKey = want.slice(-A)
    for (let e = squeezed.indexOf(tailKey); e >= 0 && starts.size < 100; e = squeezed.indexOf(tailKey, e + 1)) {
      const s = e + A - want.length
      for (let k = -allowed; k <= allowed; k += Math.max(1, allowed)) if (s + k >= 0) starts.add(s + k)
    }
    for (const s of starts) {
      const window = squeezed.slice(s, s + want.length + allowed)
      const m = bestPrefix(want, window, allowed)
      if (m && m.dist <= allowed && (!near || m.dist < near.dist)) near = { text: slice(s, s + m.len), dist: m.dist, from: src.label }
    }
  }
  if (exact) return { text: exact, corrected: false, from: exactFrom }
  if (near) return { text: near.text, corrected: near.dist > 0, from: near.from }
  return null
}

/** A line that starts a SQL statement which changes the database. */
const SQL_START =
  /^\s*(?:alter\s+(?:table|procedure|proc|view|function|trigger)\b|create\s+(?:or\s+alter\s+)?(?:unique\s+)?(?:(?:non)?clustered\s+)?(?:table|index|procedure|proc|view|function|trigger|type)\b|insert\s+into\b|update\s+[\w.\[\]]+\s+set\b|delete\s+from\b|drop\s+(?:table|index|procedure|proc|view|function|trigger)\b|exec(?:ute)?\s+sp_rename\b)/i

/**
 * Lines in the task text that start a database-changing SQL statement but
 * appear in none of the scripts we have for that task — i.e. SQL the AI (or
 * the pattern reader) missed. Returned exactly as written in the task.
 */
export function missedSqlLines(sources: VerbatimSource[], scripts: string[]): string[] {
  const have = scripts.map((s) => s.replace(/\s+/g, "").toLowerCase()).join("\n")
  const out: string[] = []
  for (const src of sources) {
    for (const line of plainText(src.text).split("\n")) {
      if (!SQL_START.test(line)) continue
      const key = line.replace(/\s+/g, "").toLowerCase()
      if (key.length < 12 || have.includes(key)) continue
      const shown = line.trim()
      if (!out.includes(shown)) out.push(shown)
    }
  }
  return out
}

/**
 * The key as written in the task, or null if it isn't there word for word.
 * For a nested key ("Azure:ServiceBus:Enabled") the whole top-level block
 * ("Azure": {…}) is returned — that is what gets pasted into the file.
 * When several places hold it, the latest one whose text contains the
 * value wins (a later comment overrides the description).
 */
export function findVerbatim(sources: VerbatimSource[], key: string, value: string): string | null {
  const segs = key
    .split(/\s*(?::|>|›|\/)\s*/)
    .map((s) => s.trim())
    .filter(Boolean)
  if (!segs.length) return null
  const last = segs[segs.length - 1]
  const v = flat(value ?? "")
  const ordered = [...sources].sort((a, b) => (a.date || "").localeCompare(b.date || ""))
  const names = segs.length > 1 ? [segs[0], key, last] : [last]
  for (const name of names) {
    let best: string | null = null
    for (const src of ordered) {
      for (const snip of snippetsFor(plainText(src.text), name, value)) {
        const f = flat(snip)
        if (name !== last && !f.includes(flat(last))) continue
        if (v && !f.includes(v)) continue
        best = snip // later sources overwrite earlier ones
      }
    }
    if (best) return best
  }
  // "Add below json in MainAppMenuCollection:" followed by a bare { … } —
  // the name isn't attached to the block, so find the block by its content.
  if (/^[[{]/.test(v)) {
    let best: string | null = null
    for (const src of ordered) {
      const text = plainText(src.text)
      for (let i = 0; i < text.length; i++) {
        if (text[i] !== "{" && text[i] !== "[") continue
        const end = blockEnd(text, i)
        if (end < 0) continue
        if (flat(text.slice(i, end)) === v) {
          best = tidy(text.slice(i, end))
          i = end - 1
        }
      }
    }
    if (best) return best
  }
  return null
}
