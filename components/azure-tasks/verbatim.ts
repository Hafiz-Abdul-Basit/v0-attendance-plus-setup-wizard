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
  const want = sql.replace(/\s+/g, "").replace(/(;|go)+$/i, "").toLowerCase()
  if (want.length < 6) return null
  const ordered = [...sources].sort((a, b) => (a.date || "").localeCompare(b.date || ""))
  let best: string | null = null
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
    const at = squeezed.indexOf(want)
    if (at < 0) continue
    let end = pos[at + want.length - 1] + 1
    // Keep the ";" / GO that closes the statement in the task, if it's right there.
    const tail = text.slice(end).match(/^[ \t]*;?(?:\s*\n[ \t]*GO\b)?/i)
    if (tail) end += tail[0].length
    best = text
      .slice(pos[at], end)
      .split("\n")
      .map((l) => l.replace(/\s+$/, ""))
      .filter((l, i, all) => l !== "" || (i > 0 && all[i - 1] !== "")) // collapse blank-line runs (HTML doubles them)
      .join("\n")
      .trim()
  }
  return best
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
