/**
 * Revised tasks — a task that existed before the last build (the start of
 * the export's date range) and was changed after it. The last build may
 * already contain it, so the pack lists only what changed since.
 *
 * Pure text comparison: "before" is the task as Azure DevOps had it at the
 * cutoff (GET /api/azure-tasks/[id]/baseline), "now" is what the pack read.
 * When in doubt something counts as NEW — a real change is never hidden.
 */
import { plainText, sameSetting, type VerbatimSource } from "./verbatim"

export interface TaskBaseline {
  description: string
  attachmentIds: string[]
  comments: Array<{ id: number; date: string; text: string }>
}

export interface TextChange {
  /** "Description" or "Comment 2026-12-20 (Name)". */
  label: string
  added: string[]
  removed: string[]
}

export interface TaskRevision {
  taskId: number
  /** The task's text before the cutoff, attached text files included. */
  before: VerbatimSource[]
  /** Text added or edited since the cutoff. */
  addedText: string
  newFiles: string[]
  textChanges: TextChange[]
}

const squeeze = (s: string) => s.replace(/\s+/g, "")
const linesOf = (s: string) => plainText(s).split("\n").map((l) => l.trim()).filter((l) => /[\p{L}\p{N}]/u.test(l))

/** Lines of `a` that `b` doesn't have (whitespace ignored). */
function linesOnlyIn(a: string, b: string): string[] {
  const have = new Set(linesOf(b).map(squeeze))
  return linesOf(a).filter((l) => !have.has(squeeze(l)))
}

export function buildRevision(
  now: {
    id: number
    description: string
    comments: Array<{ id?: number; author: string; date: string; text: string }>
    /** `text` only for files that could be read (SQL, config, text). */
    files: Array<{ id: string; name: string; text?: string }>
  },
  base: TaskBaseline,
): TaskRevision {
  const oldFiles = new Set(base.attachmentIds)
  const oldComments = new Map(base.comments.map((c) => [c.id, c.text]))
  const textChanges: TextChange[] = []
  const added: string[] = []
  const note = (label: string, after: string, before: string) => {
    const change = { label, added: linesOnlyIn(after, before), removed: linesOnlyIn(before, after) }
    if (!change.added.length && !change.removed.length) return
    textChanges.push(change)
    added.push(...change.added)
  }
  note("Description", now.description, base.description)
  for (const c of [...now.comments].sort((a, b) => a.date.localeCompare(b.date))) {
    const old = c.id === undefined ? undefined : oldComments.get(c.id)
    note(`${old === undefined ? "Comment" : "Edited comment"} ${c.date.slice(0, 10)} (${c.author})`, c.text, old ?? "")
  }
  for (const f of now.files) if (!oldFiles.has(f.id) && f.text) added.push(f.text)
  return {
    taskId: now.id,
    before: [
      { text: base.description, date: "" },
      ...base.comments.map((c) => ({ text: c.text, date: c.date })),
      ...now.files.filter((f) => oldFiles.has(f.id) && f.text).map((f) => ({ text: f.text!, date: "9999" })),
    ],
    addedText: added.join("\n"),
    newFiles: now.files.filter((f) => !oldFiles.has(f.id)).map((f) => f.name),
    textChanges,
  }
}

/**
 * True when the task already said exactly this before the cutoff.
 * `exact` is the key as written in the task now (null = not word for word).
 * `severalPlaces`: the task sets this key to this value in more than one
 * app / section, so finding it before doesn't prove it was there for THIS one.
 */
export function keyWasThere(rev: TaskRevision, key: string, value: string, exact: string | null, severalPlaces = false): boolean {
  if (exact) {
    const want = squeeze(exact)
    if (severalPlaces && squeeze(rev.addedText).includes(want)) return false
    if (sameSetting(rev.before, exact, value).some((s) => squeeze(s) === want)) return true
    // A bare { … } block has no name in front of it: look for the block itself.
    return /^[[{]/.test(exact) && rev.before.some((s) => squeeze(plainText(s.text)).includes(want))
  }
  // Reworded / no value / removal: only the name can be looked up.
  const flat = (s: string) => s.toLowerCase().replace(/[\s"'`\\]/g, "")
  const name = flat(key.split(/[:>›/]/).pop() ?? key)
  const old = rev.before.map((s) => flat(plainText(s.text))).join("\n")
  return Boolean(name) && old.includes(name) && old.includes(flat(value)) && !flat(rev.addedText).includes(name)
}

/** True when this SQL text was already in the task before the cutoff. */
export function sqlWasThere(rev: TaskRevision, sql: string): boolean {
  const norm = (s: string) => s.replace(/\s+/g, " ").trim()
  const want = norm(sql).replace(/(?:\s*;|\s+GO)+$/i, "")
  if (!want) return false
  return rev.before.some((s) => {
    const text = norm(plainText(s.text))
    for (let at = text.indexOf(want); at >= 0; at = text.indexOf(want, at + 1)) {
      // "SET x = 1" must not match inside "SET x = 10".
      if (!/^[\w.]/.test(text.slice(at + want.length))) return true
    }
    return false
  })
}

/** JSON snippet (`"Name": {…}`) → flat "A:B" paths, or null if it isn't valid JSON. */
function pathsOf(snippet: string): Map<string, string> | null {
  let root: unknown
  try {
    root = JSON.parse(/^[[{]/.test(snippet) ? snippet : `{${snippet}}`)
  } catch {
    return null
  }
  const out = new Map<string, string>()
  const walk = (v: unknown, path: string) => {
    const kids = v && typeof v === "object" ? Object.entries(v) : []
    if (!kids.length) out.set(path, JSON.stringify(v))
    for (const [k, x] of kids) walk(x, path ? `${path}:${k}` : k)
  }
  walk(root, "")
  return out
}

/**
 * What is different from before, in words; empty when the key is simply new.
 * `others`: the task's other current settings — an old value that is still
 * valid for another app isn't what this one "was".
 */
export function describeKeyChange(rev: TaskRevision, exact: string, others: string[]): string[] {
  const still = new Set(others.map(squeeze))
  const old = sameSetting(rev.before, exact, "").filter((s) => !still.has(squeeze(s))).pop()
  if (!old) return []
  if (!old.includes("\n") && !exact.includes("\n")) return [`was: ${old}`]
  const a = pathsOf(old)
  const b = pathsOf(exact)
  if (!a || !b) return ["this block was different before — replace the whole block"]
  const out: string[] = []
  for (const [p, v] of b) {
    if (!a.has(p)) out.push(`new inside: ${p} = ${v}`)
    else if (a.get(p) !== v) out.push(`changed inside: ${p}: ${a.get(p)} -> ${v}`)
  }
  for (const [p] of a) if (!b.has(p)) out.push(`removed inside: ${p}`)
  return out
}

/** Text changes not already shown as a key or SQL script; empty ones dropped. */
export function otherTextChanges(rev: TaskRevision, shown: string[]): TextChange[] {
  const have = squeeze(shown.join("\n"))
  const rest = (l: string) => !have.includes(squeeze(l).replace(/[,;]$/, ""))
  return rev.textChanges
    .map((c) => ({ ...c, added: c.added.filter(rest), removed: c.removed.filter(rest) }))
    .filter((c) => c.added.length || c.removed.length)
}
