/**
 * Export Pack — one click for the tasks in the current filter:
 *
 *   1. read every task's detail + comments (description, attachments list)
 *   2. download every attachment
 *   3. ask Gemini (server route /api/azure-tasks/key-changes) to pull out
 *      "add / update key" style configuration changes
 *   4. bundle all of it into ONE .zip:
 *
 *        key-changes.txt     <- MongoDB / appsettings keys: name = value only
*        deployment-checklist.txt <- ONE page: per task (oldest first) the keys to add,
 *                                    SQL to run and files to apply, as tick-boxes
 *        sql-scripts.sql     <- ALL SQL in one file, oldest task first: scripts attached as .sql files
 *                               + SQL found in descriptions / comments (verbatim)
 *        attachments/<id> - <title>/<files…>
 *        _errors.txt         <- only when something could not be fetched
 *
 * Everything runs in the browser using the SAME endpoints the table
 * already uses, so no extra Azure DevOps plumbing is needed.
 *
 * Needs:  npm i jszip
 */

import JSZip from "jszip"

import { loadAiCache, saveAiCache } from "./ai-cache"
import { ATTACHMENT_AUTHOR, flatten } from "@/lib/key-changes-ai"
import { localExtract } from "./local-extract"
import { findSqlInTask, findVerbatim, missedSqlLines, type VerbatimSource } from "./verbatim"
import {
  buildRevision,
  describeKeyChange,
  keyWasThere,
  otherTextChanges,
  sqlWasThere,
  type TaskBaseline,
  type TaskRevision,
} from "./revisions"
import { extractWithOllama, isTeamModel, modelLabel, OLLAMA_BATCH_CHARS, OLLAMA_BATCH_MAX_TASKS } from "./ollama"
import type { AzureWorkItem } from "./types"

/* ------------------------------------------------------------------ */
/*  ⚠️ Confirm these two endpoint shapes against your API routes       */
/* ------------------------------------------------------------------ */
/** Task detail (same URL AzureTaskRowExpansion already probes). */
const DETAIL_URL = (id: number) => `/api/azure-tasks/${id}`
/**
 * Comments endpoint used by `useAzureTaskComments`. If your hook calls a
 * different path, change ONLY this line.
 */
const COMMENTS_URL = (id: number, page: number) =>
  `/api/azure-tasks/${id}/comments?page=${page}&pageSize=200`
/** Single attachment download (same URL the row expansion uses). */
const ATTACHMENT_URL = (taskId: number, attId: string | number) =>
  `/api/azure-tasks/${taskId}/attachments/${attId}`
/** The task as it was at a given moment (for "revised since the last build"). */
const BASELINE_URL = (id: number, at: string) => `/api/azure-tasks/${id}/baseline?at=${encodeURIComponent(at)}`
/** Gemini extraction route (new, see app/api/azure-tasks/key-changes). */
const KEY_CHANGES_URL = "/api/azure-tasks/key-changes"

const CONCURRENCY = 4
/** Attached text files read for keys / SQL (besides *.sql). */
const TEXT_ATTACHMENT = /\.(txt|json|config|xml|ya?ml|ini|ps1|md|env|properties|conf|cs|js|ts)$/i
const MAX_TEXT_ATTACHMENT_BYTES = 300_000
/** Attachment types that are already compressed — stored in the zip without re-compressing. */
const ALREADY_COMPRESSED = /\.(zip|7z|rar|gz|tgz|bz2|xz|png|jpe?g|gif|webp|heic|mp4|mov|avi|mkv|mp3|m4a|pdf|docx|xlsx|pptx|odt|ods|jar|nupkg|apk)$/i
/** Max characters of task text sent to Gemini per request (≈5k tokens in, so SQL copied back verbatim fits the output limit). */
const AI_BATCH_CHARS = 30_000
const AI_BATCH_MAX_TASKS = 12

export type KeyChangeAction = "add" | "update" | "remove" | "other"

export interface KeyChange {
  taskId: number
  taskTitle: string
  action: KeyChangeAction
  /** e.g. "MongoDB", "appsettings.json", "SQL". */
  target: string
  /** e.g. "Setup Configuration" collection / section. */
  location: string
  /** Application / service the file belongs to (e.g. "Message Hub"). May be empty. */
  project?: string
  key: string
  value: string
  /** One-line original instruction, trimmed. */
  note: string
  source: "description" | "comment" | "attachment"
}

export type SqlKind =
  | "table" | "stored_procedure" | "function" | "view" | "trigger" | "index" | "script" | "query"

export interface SqlScript {
  taskId: number
  taskTitle: string
  kind: SqlKind
  name: string
  /** Copied verbatim by Gemini. */
  sql: string
  source: "description" | "comment" | "attachment"
  /** Task ids whose older version of this same object was dropped in favour of this one. */
  replaces?: number[]
}

export interface PackTaskText {
  id: number
  /** Azure revision — changes whenever the task is edited or commented on. */
  rev: number
  title: string
  state: string
  assignedTo: string
  changedDate: string
  createdDate: string
  description: string
  comments: Array<{ id?: number; author: string; date: string; text: string }>
}

/** Tasks that existed before the last build and were changed after it. */
export interface PackRevisions {
  /** Cutoff date as shown to the user, e.g. "2026-11-01". */
  since: string
  byTask: Map<number, TaskRevision>
  /** Older tasks whose history couldn't be read — listed in full, as if new. */
  unknown: number[]
}

export interface PackProgress {
  phase: "details" | "attachments" | "ai" | "zip" | "done"
  done: number
  total: number
  message: string
  /** Raw reason shown under the progress bar (e.g. the exact Gemini error). */
  detail?: string
}

/** QA filter applied before the pack was built (see export-store.ts). */
export interface QaFilterSummary {
  fileName: string
  uploadedAt: string
  byEmail: string | null
  /** Tasks in the range that are in the QA sheet — these are in the pack. */
  matched: Array<{ id: number; title: string }>
  /** Tasks in the range that are NOT in the QA sheet — left out of the pack. */
  excluded: Array<{ id: number; title: string }>
}

export interface PackOptions {
  includeAttachments: boolean
  includeKeyChanges: boolean
  rangeLabel: string
  /** Start of the range (ISO) = the last build; older tasks are listed as "revised". */
  since?: string
  /** Client (Azure DevOps agent) the pack is for — shown in the checklist and file name. */
  client?: string
  /** QA filter result, written into the checklist and returned on the result. */
  qa?: QaFilterSummary
  signal: AbortSignal
  /** Set `.current = true` (the "Skip Gemini" button) to stop calling Gemini and read the rest locally. */
  skipAi?: { current: boolean }
  /**
   * Ollama model to use instead of Gemini (Local AI mode). The browser
   * calls Ollama on this computer directly — no quota, no server round trip.
   */
  localModel?: string
  onProgress: (p: PackProgress) => void
}

export interface PackResult {
  blob: Blob
  fileName: string
  taskCount: number
  attachmentCount: number
  attachmentsDownloaded: number
  keyChanges: KeyChange[]
  /** Plain-text content of key-changes.txt (also shown in the dialog). */
  keyChangesTxt: string
  /** All SQL (attached .sql files + descriptions / comments), written to sql-scripts.sql. */
  sqlScripts: SqlScript[]
  /** Tasks whose Gemini result was reused from the previous run (no request sent). */
  reusedFromCache: number
  /** Keys that different tasks set to different values (newest wins). */
  conflictCount: number
  /** Older versions of procedures / functions / views dropped (newest kept). */
  supersededSql: number
  /** Tasks that Gemini could not read (busy / quota) and that were read locally instead. */
  localTaskCount: number
  errors: string[]
  /** QA filter applied to this pack, if any. */
  qa?: QaFilterSummary
}

/* ------------------------------ helpers ------------------------------ */

export function htmlToText(html: string | null | undefined): string {
  if (!html) return ""
  if (typeof DOMParser === "undefined") return html
  const withBreaks = html
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/(p|div|li|tr|h[1-6])>/gi, "\n")
    .replace(/<li[^>]*>/gi, "• ")
  const doc = new DOMParser().parseFromString(withBreaks, "text/html")
  return (doc.body.textContent ?? "").replace(/\n{3,}/g, "\n\n").trim()
}

/**
 * A file / folder name Windows can create: no reserved characters, and no
 * trailing "." or space — Windows strips those, so "Report." breaks
 * Explorer's / Expand-Archive's extract of the whole zip. Cutting a title at
 * `max` can leave one, so trim after cutting. Reserved device names (CON,
 * NUL, COM1 …) get a "_" suffix.
 */
export function safeName(s: string, max = 80): string {
  let n = s
    .replace(/[\\/:*?"<>|\u0000-\u001f]/g, "_")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, max)
    .replace(/[. ]+$/, "")
    .trim()
  if (/^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(n)) n = n.replace(/^([^.]+)/, "$1_")
  return n || "untitled"
}

function dateOnly(iso: string | null | undefined): string {
  if (!iso) return ""
  const d = new Date(iso)
  return Number.isNaN(d.getTime()) ? "" : d.toISOString().slice(0, 10)
}

async function pool<T>(
  items: T[],
  worker: (item: T, index: number) => Promise<void>,
  signal: AbortSignal,
) {
  let next = 0
  const runners = Array.from({ length: Math.min(CONCURRENCY, items.length) }, async () => {
    while (next < items.length) {
      if (signal.aborted) throw new DOMException("Cancelled", "AbortError")
      const i = next++
      await worker(items[i], i)
    }
  })
  await Promise.all(runners)
}

async function getJson(url: string, signal: AbortSignal): Promise<any> {
  // Azure DevOps sometimes answers 502/503/429 for a second; retry before
  // giving up, otherwise that task silently loses its attachments.
  let last = ""
  for (let attempt = 0; attempt < 4; attempt++) {
    if (attempt > 0) await new Promise((r) => setTimeout(r, attempt * 1200))
    if (signal.aborted) throw new DOMException("Cancelled", "AbortError")
    const res = await fetch(url, { signal, credentials: "same-origin" })
    if (res.ok) return res.json()
    last = `${res.status} ${res.statusText}`
    if (![429, 500, 502, 503, 504].includes(res.status)) break
  }
  throw new Error(last)
}

/* ------------------------------ main ------------------------------ */

export async function buildExportPack(
  tasks: AzureWorkItem[],
  opts: PackOptions,
): Promise<PackResult> {
  const { signal, onProgress } = opts
  const errors: string[] = []
  const zip = new JSZip()
  const texts: PackTaskText[] = []
  const attachmentJobs: Array<{ taskId: number; folder: string; id: string; name: string }> = []

  /* ---- 1. details + comments ---- */
  onProgress({ phase: "details", done: 0, total: tasks.length, message: "Reading task details & comments…" })
  let detailsDone = 0
  let commentsUnavailableNoted = false
  await pool(
    tasks,
    async (t) => {
      let detail: any = null
      let comments: any[] = []
      try {
        const j = await getJson(DETAIL_URL(t.id), signal)
        detail = j?.task ?? j?.item ?? j
      } catch (e) {
        if ((e as Error).name === "AbortError") throw e
        errors.push(`#${t.id} details: ${(e as Error).message}`)
      }
      try {
        // All comment pages (200 per page), not just the first one.
        for (let page = 1; page <= 25; page++) {
          const j = await getJson(COMMENTS_URL(t.id, page), signal)
          if (j?.commentsUnavailable && !commentsUnavailableNoted) {
            commentsUnavailableNoted = true
            errors.push("Comments are unavailable on this Azure DevOps server (the comments endpoint returned 404).")
          }
          comments.push(...(j?.items ?? j?.comments ?? (Array.isArray(j) ? j : [])))
          if (!j?.hasMore) break
        }
      } catch (e) {
        if ((e as Error).name === "AbortError") throw e
        errors.push(`#${t.id} comments: ${(e as Error).message}`)
      }

      const src = { ...t, ...(detail ?? {}) } as AzureWorkItem
      texts.push({
        id: t.id,
        rev: Number(src.rev ?? t.rev ?? 0),
        title: src.title ?? t.title,
        state: src.state ?? "",
        assignedTo: src.assignedTo?.displayName ?? "",
        changedDate: src.changedDate ?? "",
        createdDate: src.createdDate ?? "",
        description: src.description ?? "",
        comments: comments.map((c: any) => ({
          id: typeof c?.id === "number" ? c.id : undefined,
          author: c?.createdBy?.displayName ?? "Unknown",
          date: c?.createdDate ?? "",
          text: c?.text ?? "",
        })),
      })

      const folder = `attachments/${t.id} - ${safeName(src.title ?? t.title, 60)}`
      for (const a of src.attachments ?? []) {
        attachmentJobs.push({ taskId: t.id, folder, id: String(a.id), name: a.name })
      }
      detailsDone += 1
      onProgress({ phase: "details", done: detailsDone, total: tasks.length, message: "Reading task details & comments…" })
    },
    signal,
  )
  texts.sort((a, b) => b.changedDate.localeCompare(a.changedDate))

  /* ---- 1b. how older tasks looked at the last build ---- */
  const sinceMs = opts.since ? Date.parse(opts.since) : Number.NaN
  const revisions: PackRevisions = { since: opts.rangeLabel.split("_to_")[0], byTask: new Map(), unknown: [] }
  const baselines = new Map<number, TaskBaseline>()
  /** Comments as read from Azure, before attached text files are added to them. */
  const ownComments = new Map(texts.map((t) => [t.id, [...t.comments]]))
  const olderTasks = Number.isNaN(sinceMs) ? [] : texts.filter((t) => t.createdDate && Date.parse(t.createdDate) < sinceMs)
  let historyDone = 0
  await pool(
    olderTasks,
    async (t) => {
      try {
        baselines.set(t.id, (await getJson(BASELINE_URL(t.id, new Date(sinceMs).toISOString()), signal)) as TaskBaseline)
      } catch (e) {
        if ((e as Error).name === "AbortError") throw e
        revisions.unknown.push(t.id)
        errors.push(`#${t.id} history: ${(e as Error).message} — couldn't tell what changed since ${revisions.since}, so everything in it is listed as new.`)
      }
      historyDone += 1
      onProgress({ phase: "details", done: historyDone, total: olderTasks.length, message: "Checking what was revised since the last build…" })
    },
    signal,
  )

  /* ---- 2. attachments ---- */
  let attachmentsDownloaded = 0
  /** Contents of attached *.sql files — merged into sql-scripts.sql so ALL SQL is in one place. */
  const attachmentSql: SqlScript[] = []
  const titleById = new Map(texts.map((t) => [t.id, t.title]))
  const textById = new Map(texts.map((t) => [t.id, t]))
  /** Text of the attached files that were read, by "task|file id". */
  const fileText = new Map<string, string>()

  /**
   * Read what an attachment says: *.sql goes straight into sql-scripts.sql;
   * small text / config files (appsettings.json, web.config, notes.txt…)
   * are added to the task as an "Attachment: <name>" entry, so the AI and
   * the pattern reader see keys and SQL that live in attached files too.
   */
  const readAttachment = (job: (typeof attachmentJobs)[number], buf: ArrayBuffer) => {
    if (/\.sql$/i.test(job.name)) {
      if (buf.byteLength > 3_000_000) {
        errors.push(`#${job.taskId} "${job.name}" is larger than 3 MB — kept in attachments/ but not merged into sql-scripts.sql.`)
        return
      }
      const text = decodeText(buf).trim()
      if (text) {
        fileText.set(`${job.taskId}|${job.id}`, text)
        attachmentSql.push({
          taskId: job.taskId,
          taskTitle: titleById.get(job.taskId) ?? "",
          kind: "script",
          name: job.name,
          sql: text,
          source: "attachment",
        })
      }
      return
    }
    if (!TEXT_ATTACHMENT.test(job.name)) return
    // A .txt that is really a SQL script ("Alter Commands.txt",
    // "spTDPS_….txt"): keep it whole and verbatim, exactly like a .sql file.
    // Chopping it up (or asking a model to) loses DECLARE / IF / EXEC parts.
    if (/\.txt$/i.test(job.name) && buf.byteLength <= 3_000_000) {
      const txt = decodeText(buf).trim()
      if (looksLikeSqlScript(txt)) {
        fileText.set(`${job.taskId}|${job.id}`, txt)
        attachmentSql.push({
          taskId: job.taskId,
          taskTitle: titleById.get(job.taskId) ?? "",
          kind: "script",
          name: job.name,
          sql: txt,
          source: "attachment",
        })
        return
      }
    }
    if (buf.byteLength > MAX_TEXT_ATTACHMENT_BYTES) {
      errors.push(`#${job.taskId} "${job.name}" is larger than ${MAX_TEXT_ATTACHMENT_BYTES / 1000} KB — not read for keys / SQL.`)
      return
    }
    const text = decodeText(buf).trim()
    const task = textById.get(job.taskId)
    if (text) fileText.set(`${job.taskId}|${job.id}`, text)
    if (text && task) task.comments.push({ author: `${ATTACHMENT_AUTHOR}${job.name}`, date: "", text })
  }

  // Without "download all attachments", still fetch the readable ones (SQL,
  // config, text) so nothing in them is missed — they just don't go in the zip.
  const jobsToFetch = opts.includeAttachments
    ? attachmentJobs
    : attachmentJobs.filter((j) => /\.sql$/i.test(j.name) || TEXT_ATTACHMENT.test(j.name))
  if (jobsToFetch.length > 0) {
    const used = new Map<string, number>()
    let done = 0
    const label = opts.includeAttachments ? "Downloading attachments…" : "Reading attached SQL / config files…"
    onProgress({ phase: "attachments", done: 0, total: jobsToFetch.length, message: label })
    await pool(
      jobsToFetch,
      async (job) => {
        try {
          const res = await fetch(ATTACHMENT_URL(job.taskId, job.id), { signal, credentials: "same-origin" })
          if (!res.ok) throw new Error(`${res.status} ${res.statusText}`)
          const buf = await res.arrayBuffer()
          if (opts.includeAttachments) {
            let path = `${job.folder}/${safeName(job.name, 120)}`
            const n = used.get(path) ?? 0
            used.set(path, n + 1)
            if (n > 0) path = path.replace(/(\.[^./]+)?$/, ` (${n + 1})$1`)
            // Already-compressed formats gain nothing from DEFLATE but cost a
            // lot of main-thread time while zipping — store them as-is.
            zip.file(path, buf, ALREADY_COMPRESSED.test(job.name) ? { compression: "STORE" } : undefined)
            attachmentsDownloaded += 1
          }
          readAttachment(job, buf)
        } catch (e) {
          if ((e as Error).name === "AbortError") throw e
          errors.push(`#${job.taskId} attachment "${job.name}": ${(e as Error).message}`)
        }
        done += 1
        onProgress({ phase: "attachments", done, total: jobsToFetch.length, message: label })
      },
      signal,
    )
  }

  for (const [id, base] of baselines) {
    revisions.byTask.set(
      id,
      buildRevision(
        {
          id,
          description: textById.get(id)?.description ?? "",
          comments: ownComments.get(id) ?? [],
          files: attachmentJobs
            .filter((j) => j.taskId === id)
            .map((j) => ({ id: j.id, name: j.name, text: fileText.get(`${id}|${j.id}`) })),
        },
        base,
      ),
    )
  }

  /* ---- 3. Gemini: key add / update extraction ---- */
  let keyChanges: KeyChange[] = []
  let sqlScripts: SqlScript[] = []
  let quotaDead = false
  let reusedFromCache = 0
  let supersededSql = 0
  /** Every SQL script read from task text, before older object versions are dropped. */
  const sqlSeen: SqlScript[] = []
  const localTaskIds = new Set<number>()
  if (opts.includeKeyChanges) {
    // Reuse results for tasks that have not changed since the last run.
    const cache = loadAiCache()
    const fresh: PackTaskText[] = []
    for (const t of texts) {
      const hit = cache.entries[String(t.id)]
      if (hit && t.rev > 0 && hit.rev === t.rev) {
        keyChanges.push(...hit.changes)
        sqlScripts.push(...hit.sql)
        reusedFromCache += 1
      } else {
        fresh.push(t)
      }
    }
    const localModel = opts.localModel
    const engine = localModel ? `${isTeamModel(localModel) ? "Team AI" : "Local AI"} (${modelLabel(localModel)})` : "Gemini"
    // The team server is reached through a Vercel function (≤300 s per call),
    // so its batches are half the size of a PC's.
    const batches = localModel
      ? isTeamModel(localModel)
        ? buildAiBatches(fresh, OLLAMA_BATCH_CHARS / 2, 2)
        : buildAiBatches(fresh, OLLAMA_BATCH_CHARS, OLLAMA_BATCH_MAX_TASKS)
      : buildAiBatches(fresh)
    // A task can be split over several requests; only cache it once ALL parts succeeded.
    const unitsLeft = new Map<number, number>()
    for (const b of batches) for (const u of b) unitsLeft.set(u.id, (unitsLeft.get(u.id) ?? 0) + 1)
    const failedIds = new Set<number>()
    const revById = new Map(texts.map((t) => [t.id, t.rev]))
    const aiMsg = reusedFromCache
      ? `${engine} is reading new/changed tasks (${reusedFromCache} reused from the last run)…`
      : `${engine} is reading descriptions & comments…`
    let usedModel = ""
    let gapSec = 4
    const useLocal = (batch: AiTask[]) => {
      const r = localExtract(batch.map((u) => ({ id: u.id, title: u.title, description: u.description, comments: u.comments })))
      keyChanges.push(...r.changes)
      sqlScripts.push(...r.sql)
      for (const u of batch) localTaskIds.add(u.id)
    }
    onProgress({ phase: "ai", done: 0, total: batches.length, message: aiMsg })
    for (let i = 0; i < batches.length; i++) {
      if (signal.aborted) throw new DOMException("Cancelled", "AbortError")
      if (opts.skipAi?.current) {
        errors.push("Gemini was skipped by you — the remaining tasks were read with local pattern matching.")
        for (let k = i; k < batches.length; k++) {
          for (const u of batches[k]) failedIds.add(u.id)
          useLocal(batches[k])
          onProgress({ phase: "ai", done: k + 1, total: batches.length, message: "Reading tasks locally (Gemini skipped)…" })
        }
        break
      }
      try {
        if (localModel) {
          // Local AI: one request per batch, no quota or pacing to respect.
          const r = await extractWithOllama(batches[i], localModel, signal)
          // Small local models miss things (often SQL, or the key's target);
          // the pattern reader is exact on standard wording, so merge both.
          const pat = localExtract(
            batches[i].map((u) => ({ id: u.id, title: u.title, description: u.description, comments: u.comments })),
          )
          const merged = mergeLocalResults(r.changes as KeyChange[], r.sql as SqlScript[], pat.changes, pat.sql)
          keyChanges.push(...merged.changes)
          sqlScripts.push(...merged.sql)
        } else {
        // Gemini can answer 503 ("high demand") for a while. The server
        // already retries; on top of that we retry the batch here with a
        // longer pause before giving up on it.
        let lastErr = "unknown error"
        let ok = false
        let waitSec = 0
        // The server already walks through every usable Gemini model, so only
        // a short, bounded number of extra tries makes sense here.
        for (let attempt = 0; attempt < 5 && !ok && !quotaDead && !opts.skipAi?.current; attempt++) {
          for (let left = Math.ceil(waitSec); left > 0; left--) {
            onProgress({ phase: "ai", done: i, total: batches.length, message: `Gemini is limiting requests — retrying in ${left}s…`, detail: lastErr })
            if (signal.aborted) throw new DOMException("Cancelled", "AbortError")
            if (opts.skipAi?.current) break
            await new Promise((r) => setTimeout(r, 1000))
          }
          if (signal.aborted) throw new DOMException("Cancelled", "AbortError")
          if (opts.skipAi?.current) break
          const res = await fetch(KEY_CHANGES_URL, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ tasks: batches[i] }),
            signal,
          })
          const j = await res.json().catch(() => ({}))
          if (res.ok) {
            keyChanges.push(...((j.changes ?? []) as KeyChange[]))
            sqlScripts.push(...((j.sql ?? []) as SqlScript[]))
            if (j.model) usedModel = String(j.model)
            if (Number(j.gapSec) > 0) gapSec = Number(j.gapSec)
            if (j.truncated) {
              errors.push(`Gemini batch ${i + 1}/${batches.length}: output hit the length limit — some SQL may be incomplete.`)
              for (const u of batches[i]) failedIds.add(u.id)
            }
            ok = true
          } else {
            lastErr = j?.error ?? `${res.status}`
            onProgress({ phase: "ai", done: i, total: batches.length, message: "Gemini answered with an error…", detail: lastErr })
            if (j?.quota === "day" || !j?.retryable) {
              quotaDead = j?.quota === "day"
              break
            }
            const ra = Number(j?.retryAfterSec)
            if (ra > 60) break // Google wants a long wait: don't hold the export hostage
            waitSec = ra > 0 ? ra + 1 : Math.min(45, (attempt + 1) * 10)
          }
        }
        if (!ok) throw new Error(lastErr)
        }
        // Batch succeeded: finish bookkeeping for the tasks it contained.
        for (const u of batches[i]) {
          const left = (unitsLeft.get(u.id) ?? 1) - 1
          unitsLeft.set(u.id, left)
          const rev = revById.get(u.id) ?? 0
          if (left === 0 && !failedIds.has(u.id) && rev > 0) {
            cache.entries[String(u.id)] = {
              rev,
              savedAt: Date.now(),
              changes: keyChanges.filter((c) => c.taskId === u.id),
              sql: sqlScripts.filter((q) => q.taskId === u.id),
            }
          }
        }
        saveAiCache(cache) // keep progress even if the page is reloaded mid-run
      } catch (e) {
        if ((e as Error).name === "AbortError") throw e
        for (const u of batches[i]) failedIds.add(u.id)
        errors.push(`${engine} batch ${i + 1}/${batches.length}: ${(e as Error).message}`)
        useLocal(batches[i])
      }
      onProgress({ phase: "ai", done: i + 1, total: batches.length, message: aiMsg })
      if (quotaDead) {
        errors.push("Gemini quota is used up for every model on this key — the remaining tasks were read with local pattern matching instead.")
        for (let k = i + 1; k < batches.length; k++) {
          for (const u of batches[k]) failedIds.add(u.id)
          useLocal(batches[k])
          onProgress({ phase: "ai", done: k + 1, total: batches.length, message: "Reading remaining tasks locally (no Gemini)…" })
        }
        break
      }
      // Small pause between requests: free-tier keys allow only a few requests per minute.
      // Stay under the free-tier requests-per-minute limit (Flash 5/min, Flash-Lite 15/min).
      if (!localModel && i < batches.length - 1) {
        for (let left = Math.max(3, gapSec); left > 0; left--) {
          if (opts.skipAi?.current || signal.aborted) break
          onProgress({ phase: "ai", done: i + 1, total: batches.length, message: `Next Gemini request in ${left}s (free-tier limit)…` })
          await new Promise((r) => setTimeout(r, 1000))
        }
      }
    }
    saveAiCache(cache)
    if (localTaskIds.size > 0) {
      errors.push(
        `${localTaskIds.size} task(s) were read by local pattern matching, not Gemini (#${Array.from(localTaskIds).slice(0, 20).join(", #")}${localTaskIds.size > 20 ? ", …" : ""}). Please double-check key-changes.txt and sql-scripts.sql for them.`,
      )
    }
    keyChanges = dropOldVersions(dedupeChanges(keyChanges), texts, revisions)
    sqlScripts = dedupeSql(sqlScripts)
    for (const q of sqlScripts) sqlSeen.push(q)
    const sqlBefore = sqlScripts.length
    sqlScripts = keepLatestSqlObjects(sqlScripts, texts, revisions)
    supersededSql = sqlBefore - sqlScripts.length
  }

  // One SQL file for everything: attached .sql files + SQL found in text.
  if (attachmentSql.length) sqlScripts = dedupeSql([...attachmentSql, ...sqlScripts])

  // Safety net: database-changing SQL lines in a task that no script covers
  // (the AI or pattern reader missed them). Older versions dropped in favour
  // of a newer task's copy still count as covered.
  const missedSql = new Map<number, string[]>()
  if (opts.includeKeyChanges) {
    for (const t of texts) {
      const mine = [...sqlSeen, ...attachmentSql].filter((q) => q.taskId === t.id).map((q) => q.sql)
      const missed = missedSqlLines(verbatimSources(t), mine)
      if (missed.length) missedSql.set(t.id, missed)
    }
    if (missedSql.size) {
      errors.push(
        `SQL in ${missedSql.size} task(s) may not have been picked up (#${Array.from(missedSql.keys()).join(", #")}) — see "DATABASE CHANGES" in key-changes.txt and check those tasks.`,
      )
    }
  }

  /* ---- 4. key-changes.txt + zip ---- */
  onProgress({ phase: "zip", done: 0, total: 1, message: "Building zip…" })
  const keyChangesTxt = renderKeyChangesTxt(keyChanges, texts, opts.rangeLabel, { sql: sqlScripts, missed: missedSql }, revisions)
  if (opts.includeKeyChanges) zip.file("key-changes.txt", keyChangesTxt)
  if (sqlScripts.length) zip.file("sql-scripts.sql", renderSqlFile(sqlScripts, texts, revisions))
  const conflicts = findKeyConflicts(keyChanges, texts)
  zip.file(
    "deployment-checklist.txt",
    renderChecklist({
      texts,
      keyChanges,
      sqlScripts,
      attachments: attachmentJobs,
      rangeLabel: opts.rangeLabel,
      client: opts.client,
      qa: opts.qa,
      includeAttachments: opts.includeAttachments,
      includeAi: opts.includeKeyChanges,
      conflicts,
      localTaskIds: Array.from(localTaskIds),
      missedSql,
      revisions,
    }),
  )
  if (errors.length) zip.file("_errors.txt", errors.join("\n"))

  // Report zip progress (it used to sit at "Building zip…" with no movement).
  let lastPct = -1
  const blob = await zip.generateAsync(
    { type: "blob", compression: "DEFLATE", compressionOptions: { level: 6 } },
    (meta) => {
      const pct = Math.floor(meta.percent)
      if (pct === lastPct) return
      lastPct = pct
      onProgress({ phase: "zip", done: pct, total: 100, message: "Building zip…" })
    },
  )
  const clientPart = opts.client ? `${opts.client}_` : ""
  const fileName = `azure-tasks-pack_${`${clientPart}${opts.rangeLabel}`.replace(/[^\w.-]+/g, "_")}.zip`
  onProgress({ phase: "done", done: 1, total: 1, message: "Done" })

  return {
    blob,
    fileName,
    taskCount: tasks.length,
    attachmentCount: attachmentJobs.length,
    attachmentsDownloaded,
    keyChanges,
    keyChangesTxt,
    sqlScripts,
    reusedFromCache,
    conflictCount: conflicts.length,
    supersededSql,
    localTaskCount: localTaskIds.size,
    errors,
    qa: opts.qa,
  }
}

/**
 * Local AI + pattern reader: keep every model result, fill a model key's
 * missing target / location / project from the pattern reader's match for
 * the same task + key, and add whatever the pattern reader found that the
 * model missed (keys by task + key name, SQL by whitespace-normalised text).
 */
function mergeLocalResults(
  aiChanges: KeyChange[],
  aiSql: SqlScript[],
  patChanges: KeyChange[],
  patSql: SqlScript[],
): { changes: KeyChange[]; sql: SqlScript[] } {
  const keyOf = (c: KeyChange) => `${c.taskId}|${c.key.trim().toLowerCase()}`
  const patByKey = new Map(patChanges.map((c) => [keyOf(c), c]))
  // Small models sometimes turn table / column changes into "keys" with
  // target "SQL"; those belong in the SQL output, which the pattern reader
  // and attached scripts already cover.
  const realKeys = aiChanges.filter((c) => !/^sql$/i.test(c.target.trim()))
  const changes = realKeys.map((c) => {
    const p = patByKey.get(keyOf(c))
    return p
      ? { ...c, target: c.target || p.target, location: c.location || p.location, project: c.project || p.project }
      : c
  })
  const seenKeys = new Set(changes.map(keyOf))
  for (const p of patChanges) if (!seenKeys.has(keyOf(p))) changes.push(p)

  const norm = (q: SqlScript) => `${q.taskId}|${q.sql.replace(/\s+/g, " ").trim().toLowerCase()}`
  const sql = [...aiSql]
  const seenSql = new Set(sql.map(norm))
  for (const q of patSql) if (!seenSql.has(norm(q))) sql.push(q)
  return { changes, sql }
}

export function downloadBlob(blob: Blob, fileName: string) {
  const url = URL.createObjectURL(blob)
  const a = document.createElement("a")
  a.href = url
  a.download = fileName
  document.body.appendChild(a)
  a.click()
  a.remove()
  setTimeout(() => URL.revokeObjectURL(url), 10_000)
}

/* ------------------------------ renderers ------------------------------ */

/** Same SQL text (ignoring whitespace/case) mentioned twice → keep one. */
/** Decode a text file the way SSMS / Notepad may have saved it (UTF-8, UTF-8 BOM, UTF-16, ANSI). */
function decodeText(buf: ArrayBuffer): string {
  const b = new Uint8Array(buf)
  if (b[0] === 0xff && b[1] === 0xfe) return new TextDecoder("utf-16le").decode(b.subarray(2))
  if (b[0] === 0xfe && b[1] === 0xff) return new TextDecoder("utf-16be").decode(b.subarray(2))
  if (b[0] === 0xef && b[1] === 0xbb && b[2] === 0xbf) return new TextDecoder("utf-8").decode(b.subarray(3))
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(b)
  } catch {
    return new TextDecoder("windows-1252").decode(b)
  }
}

/**
 * True when a text file is a SQL script: its first real line (skipping
 * blank lines and -- / slash-star comments) starts with a SQL statement, and
 * most of its non-blank lines read like SQL.
 */
function looksLikeSqlScript(text: string): boolean {
  const lines = text.split(/\r?\n/).map((l) => l.trim())
  const real = lines.filter((l) => l && !l.startsWith("--") && !l.startsWith("/*") && !l.startsWith("*"))
  if (real.length === 0) return false
  const START = /^(CREATE|ALTER|INSERT|UPDATE|DELETE|DECLARE|SELECT|EXEC(UTE)?|USE|IF|BEGIN|SET|WITH|DROP|TRUNCATE|MERGE|GO)\b/i
  if (!START.test(real[0])) return false
  const SQLISH = /^(CREATE|ALTER|INSERT|UPDATE|DELETE|DECLARE|SELECT|EXEC|USE|IF|ELSE|BEGIN|END|SET|WITH|DROP|TRUNCATE|MERGE|GO|FROM|WHERE|JOIN|INNER|LEFT|RIGHT|ON|AND|OR|GROUP|ORDER|HAVING|UNION|VALUES|RETURN|AS|CASE|WHEN|THEN|PRINT|ADD|DEFAULT|PRIMARY|CONSTRAINT|INTO|OUTER|CROSS)\b|^[()[@,;]|^\w+\s*[=,]|^\w+\s+(INT|BIGINT|NVARCHAR|VARCHAR|BIT|DATETIME|DATE|FLOAT|DECIMAL|UNIQUEIDENTIFIER)\b/i
  const sqlish = real.filter((l) => SQLISH.test(l)).length
  return sqlish / real.length >= 0.6
}

function dedupeSql(list: SqlScript[]): SqlScript[] {
  const seen = new Set<string>()
  const out: SqlScript[] = []
  for (const q of list) {
    const k = q.sql.replace(/\s+/g, " ").trim().toLowerCase()
    if (!k || seen.has(k)) continue
    seen.add(k)
    out.push(q)
  }
  return out
}

/**
 * Oldest task first, so the file can be run top-to-bottom the way the
 * changes were made. Each block is headed by a SQL comment naming the task.
 */
export function renderSqlFile(items: SqlScript[], texts: PackTaskText[], revisions?: PackRevisions): string {
  const changed = new Map(texts.map((t) => [t.id, t.changedDate]))
  const sorted = [...items].sort((a, b) =>
    (changed.get(a.taskId) ?? "").localeCompare(changed.get(b.taskId) ?? "") || a.taskId - b.taskId,
  )
  const textById = new Map(texts.map((t) => [t.id, t]))
  const out: string[] = []
  for (const q of sorted) {
    // Attached files are already the file itself. SQL read out of the task
    // text is replaced by the task's own text, so it is exactly as written.
    const t = textById.get(q.taskId)
    const found = q.source === "attachment" ? { text: q.sql.trim(), corrected: false } : t ? findSqlInTask(verbatimSources(t), q.sql) : null
    const exact = found?.text ?? null
    const body = exact ?? q.sql.trim()
    out.push(
      "-- ============================================================",
      `-- Task #${q.taskId} — ${q.taskTitle.replace(/\s+/g, " ")}`,
      q.source === "attachment"
        ? `-- attached file: ${q.name}  (task changed ${dateOnly(changed.get(q.taskId))})`
        : `-- ${q.kind}${q.name ? `: ${q.name}` : ""}  (from ${found?.from ?? q.source}, task changed ${dateOnly(changed.get(q.taskId))})`,
      ...(isOldSql(q, t, revisions) ? [`-- OLD: already in this task before ${revisions!.since} — skip it if your last build ran it`] : []),
      ...(q.replaces?.length ? [`-- latest version — replaces older version(s) from task ${q.replaces.map((i) => `#${i}`).join(", ")}`] : []),
      ...(exact ? [] : ["-- !! NOT word for word: this script was reworded or put together by the AI — compare with the task before running"]),
      ...(found?.corrected ? ["-- (the AI's copy had small typos — this is the task's own text)"] : []),
      "-- ============================================================",
      body,
      ...(/\bGO\s*$/i.test(body) ? [] : ["GO"]),
      "",
    )
  }
  return out.join("\n")
}

interface AiTask {
  id: number
  title: string
  description?: string
  comments?: Array<{ author: string; date: string; text: string }>
}

/**
 * Pack task text into Gemini requests of ≤ AI_BATCH_CHARS characters.
 * Nothing is cut: a task that is too big is split into several chunks
 * (description first, then its comments) that all carry the same task id.
 */
function buildAiBatches(
  texts: PackTaskText[],
  maxChars: number = AI_BATCH_CHARS,
  maxTasks: number = AI_BATCH_MAX_TASKS,
): AiTask[][] {
  const size = (t: AiTask) =>
    (t.description?.length ?? 0) + (t.comments ?? []).reduce((n, c) => n + c.text.length + 60, 0) + t.title.length + 40
  const units: AiTask[] = []
  for (const t of texts) {
    const hasText = t.description || t.comments.some((c) => c.text)
    if (!hasText) continue
    const whole: AiTask = { id: t.id, title: t.title, description: t.description, comments: t.comments }
    if (size(whole) <= maxChars) {
      units.push(whole)
      continue
    }
    let cur: AiTask = { id: t.id, title: t.title, description: t.description, comments: [] }
    for (const c of t.comments) {
      if (size(cur) + c.text.length > maxChars && (cur.comments!.length > 0 || cur.description)) {
        units.push(cur)
        cur = { id: t.id, title: t.title, comments: [] }
      }
      cur.comments!.push(c)
    }
    units.push(cur)
  }
  const batches: AiTask[][] = []
  let batch: AiTask[] = []
  let chars = 0
  for (const u of units) {
    const n = size(u)
    if (batch.length > 0 && (chars + n > maxChars || batch.length >= maxTasks)) {
      batches.push(batch)
      batch = []
      chars = 0
    }
    batch.push(u)
    chars += n
  }
  if (batch.length) batches.push(batch)
  return batches
}

/**
 * deployment-checklist.txt — the "everything in one place" page.
 *
 * Tasks are listed oldest-first (the order the changes were made, so the
 * order to apply them). Only tasks that actually carry something to apply
 * (a key, SQL, or an attachment) get a tick-box; the rest are summarised
 * as a count. Built locally — no extra Gemini request.
 */
export function renderChecklist(a: {
  texts: PackTaskText[]
  keyChanges: KeyChange[]
  sqlScripts: SqlScript[]
  attachments: Array<{ taskId: number; folder: string; name: string }>
  rangeLabel: string
  client?: string
  qa?: QaFilterSummary
  includeAttachments: boolean
  includeAi: boolean
  conflicts: KeyConflict[]
  localTaskIds: number[]
  /** Database-changing SQL lines found in a task but in none of its scripts. */
  missedSql?: Map<number, string[]>
  revisions?: PackRevisions
}): string {
  const ordered = [...a.texts].sort(
    (x, y) => x.changedDate.localeCompare(y.changedDate) || x.id - y.id,
  )
  const out: string[] = [
    "DEPLOYMENT CHECKLIST",
    ...(a.client ? [`Client   : ${a.client}`] : []),
    `Range    : ${a.rangeLabel.replace("_to_", " -> ")}`,
    `Generated: ${new Date().toISOString().replace("T", " ").slice(0, 16)} UTC`,
    `Totals   : ${a.texts.length} tasks · ${a.attachments.length} attachments · ${a.keyChanges.length} key changes · ${a.sqlScripts.length} SQL scripts`,
    "Order    : oldest task first — apply top to bottom.",
    "",
  ]
  if (a.qa) {
    const when = new Date(a.qa.uploadedAt).toISOString().replace("T", " ").slice(0, 16)
    out.push(
      "QA VERIFICATION",
      `Source   : ${a.qa.fileName} ("Att Plus" sheet), uploaded ${when} UTC${a.qa.byEmail ? ` by ${a.qa.byEmail}` : ""}`,
      `Included : ${a.qa.matched.length} QA-verified task(s) — only these are in this pack.`,
      `Excluded : ${a.qa.excluded.length} task(s) in the range that are not in the QA sheet yet:`,
      ...(a.qa.excluded.length
        ? a.qa.excluded.map((t) => `           - #${t.id} ${t.title}`)
        : ["           (none)"]),
      "",
    )
  }
  if (a.localTaskIds.length) {
    out.push(
      `NOTE — ${a.localTaskIds.length} task(s) were read by local pattern matching instead of Gemini; their keys/SQL may be incomplete: ${a.localTaskIds.slice(0, 20).map((i) => `#${i}`).join(", ")}${a.localTaskIds.length > 20 ? ", …" : ""}`,
      "",
    )
  }
  if (a.conflicts.length) {
    out.push(
      "ATTENTION — same key set to DIFFERENT values (the newest task / latest comment wins; apply only that value):",
    )
    for (const c of a.conflicts) {
      out.push(`  * ${c.label}`)
      // The newest task itself may list several values — then nothing is "the" answer.
      const latestCount = c.versions.filter((v) => v.latest).length
      const mark = latestCount > 1 ? "   <== CHECK: this task gives more than one value" : "   <== USE THIS"
      for (const v of c.versions) {
        // Within one task the description is the oldest place; between tasks the task date decides.
        const sameTask = c.versions.every((x) => x.taskId === v.taskId)
        const when = v.from.startsWith("comment") || v.from.startsWith("attachment") ? v.from : sameTask ? "description" : `task changed ${dateOnly(v.changedDate)}`
        out.push(`      #${v.taskId} (${when}): ${v.value || "<no value>"}${v.latest ? mark : ""}`)
      }
    }
    out.push("")
  }
  const latestTaskByKey = new Map(a.conflicts.map((c) => [c.id, c.latestTaskId]))
  const conflictByKey = new Map(a.conflicts.map((c) => [c.id, c]))
  const wasThere = oldKeys(a.keyChanges, a.texts, a.revisions)
  let listed = 0
  for (const t of ordered) {
    const keys = a.keyChanges.filter((c) => c.taskId === t.id)
    const sql = a.sqlScripts.filter((q) => q.taskId === t.id)
    const files = a.attachments.filter((f) => f.taskId === t.id)
    const missed = a.missedSql?.get(t.id) ?? []
    if (!keys.length && !sql.length && !files.length && !missed.length) continue
    listed += 1
    out.push(
      "------------------------------------------------------------",
      `[ ] #${t.id}  ${t.title.replace(/\s+/g, " ")}`,
      `    ${t.state || "—"} · ${t.assignedTo || "unassigned"} · changed ${dateOnly(t.changedDate)}`,
    )
    const rev = a.revisions?.byTask.get(t.id)
    const OLD = "(OLD) "
    if (rev) out.push(`    REVISED since ${a.revisions!.since} — lines marked (OLD) were there before; skip them if your last build has this task`)
    if (a.revisions?.unknown.includes(t.id)) out.push(`    ! Created before ${a.revisions.since}, history not readable — check in the task what changed since`)
    if (keys.length) {
      out.push("    Keys (exactly as written in the task — paste / replace as is):")
      const sources = verbatimSources(t)
      /** Blocks already printed for this task — several keys often share one block. */
      const printed = new Set<string>()
      for (const c of keys) {
        const where = canon(c).heading
        const newer = latestTaskByKey.get(keyId(c))
        const win = winningValue(conflictByKey.get(keyId(c)))
        const mine = c.action === "remove" ? "<remove>" : c.value
        const superseded =
          newer != null && newer !== t.id
            ? `   (superseded by #${newer} — skip)`
            : win !== undefined && win.trim() !== mine.trim()
              ? "   (older value — a later comment in this task changed it; skip)"
              : ""
        const head = `      [ ] ${wasThere.has(c) ? OLD : ""}${c.action.toUpperCase()}  ${where} >`
        const exact = c.action === "remove" ? null : findVerbatim(sources, c.key, c.value)
        if (!exact) {
          const reworded = c.action === "remove" || !c.value.trim() ? "" : "   (not word for word — check the task)"
          out.push(`${head} ${c.key} = ${c.action === "remove" ? "<remove>" : c.value || "<no value>"}${superseded || reworded}`)
        } else if (!exact.includes("\n")) {
          out.push(`${head} ${exact}${superseded}`)
        } else if (superseded) {
          // Skipped anyway — no need to print the whole block.
          out.push(`${head} ${c.key}${superseded}`)
        } else if (!printed.has(exact)) {
          // Several keys often share one block — it is printed once.
          printed.add(exact)
          out.push(`${head}`)
          for (const l of exact.split("\n")) out.push(`            ${l}`)
        }
      }
    }
    if (sql.length) {
      out.push("    SQL (full text in sql-scripts.sql):")
      for (const q of sql) {
        const box = `      [ ] ${isOldSql(q, t, a.revisions) ? OLD : ""}`
        if (q.source === "attachment") {
          out.push(`${box}attached file  ${q.name}`)
          continue
        }
        const rp = q.replaces?.length ? `   (latest — replaces ${q.replaces.map((i) => `#${i}`).join(", ")})` : ""
        const from = findSqlInTask(verbatimSources(t), q.sql)?.from
        out.push(`${box}${q.kind}${q.name ? `  ${q.name}` : ""}${from ? `   (from ${from})` : ""}${rp}`)
      }
    }
    if (missed.length) {
      out.push("    ! SQL in the task that is NOT in sql-scripts.sql — open the task and run it from there:")
      for (const l of missed) out.push(`      [ ] ${l}`)
    }
    if (files.length) {
      out.push(`    Files (${a.includeAttachments ? "in " : "folder "}${files[0].folder}/):`)
      for (const f of files) out.push(`      [ ] ${rev && !rev.newFiles.includes(f.name) ? OLD : ""}${f.name}${/\.sql$/i.test(f.name) ? "   (also merged into sql-scripts.sql)" : ""}`)
    }
    out.push("")
  }
  const rest = a.texts.length - listed
  out.push("------------------------------------------------------------")
  out.push(`${listed} task${listed === 1 ? "" : "s"} with something to apply.`)
  if (rest > 0) out.push(`${rest} other task${rest === 1 ? "" : "s"} had no keys, SQL or attachments.`)
  if (!a.includeAi) out.push("(Gemini extraction was off — keys and SQL are not included.)")
  out.push("")
  return out.join("\n")
}

const keyId = (c: KeyChange) => canon(c).id

interface KeyConflict {
  id: string
  label: string
  latestTaskId: number
  versions: Array<{ taskId: number; value: string; changedDate: string; from: string; latest: boolean }>
}

/**
 * Where in its task a key change was written, and when — so that within one
 * task a later comment beats the description and an earlier comment.
 * Returns a sortable string: task changed date | 0 = description, 1 = comment | comment date.
 */
function changeWhen(c: KeyChange, text: PackTaskText | undefined): { order: string; from: string } {
  const task = text?.changedDate ?? ""
  const v = c.action === "remove" ? "" : flatten(c.value)
  if (!text || !v) return { order: `${task}|0`, from: c.source }
  const k = flatten(c.key.split(/[:.>/]/).pop() ?? c.key)
  const comments = text.comments.map((m) => ({ date: m.date ?? "", flat: flatten(m.text), attached: m.author.startsWith(ATTACHMENT_AUTHOR) }))
  let hits = comments.filter((m) => m.flat.includes(v) && m.flat.includes(k))
  if (!hits.length && v.length > 5) hits = comments.filter((m) => m.flat.includes(v))
  if (!hits.length) return { order: `${task}|0`, from: "description" }
  const last = hits.reduce((a, b) => (b.date > a.date ? b : a))
  return { order: `${task}|1|${last.date}`, from: `${last.attached ? "attachment" : "comment"} ${dateOnly(last.date)}` }
}

/** A task's texts for findVerbatim: description first, then comments / attached files by date. */
function verbatimSources(t: PackTaskText): VerbatimSource[] {
  return [
    { text: t.description, date: "", label: "description" },
    ...t.comments.map((m) =>
      m.author.startsWith(ATTACHMENT_AUTHOR)
        ? { text: m.text, date: m.date || "9999", label: `attached file ${m.author.slice(ATTACHMENT_AUTHOR.length)}` }
        : { text: m.text, date: m.date || "9999", label: m.date ? `comment ${dateOnly(m.date)}` : "comment" },
    ),
  ]
}

/** Keys set to different values (in different tasks, or within one task); the newest wins. */
export function findKeyConflicts(changes: KeyChange[], texts: PackTaskText[]): KeyConflict[] {
  const textById = new Map(texts.map((t) => [t.id, t]))
  const changed = new Map(texts.map((t) => [t.id, t.changedDate]))
  const groups = new Map<string, KeyChange[]>()
  for (const c of changes) groups.set(keyId(c), [...(groups.get(keyId(c)) ?? []), c])
  const out: KeyConflict[] = []
  for (const [id, items] of groups) {
    const values = new Set(items.map((c) => (c.action === "remove" ? "<remove>" : c.value.trim())))
    if (values.size < 2) continue
    const timed = items.map((c) => ({ c, ...changeWhen(c, textById.get(c.taskId)) }))
    const sorted = timed.sort((x, y) => x.order.localeCompare(y.order) || x.c.taskId - y.c.taskId)
    const newest = sorted[sorted.length - 1]
    out.push({
      id,
      label: `${canon(newest.c).heading} › ${newest.c.key}`,
      latestTaskId: newest.c.taskId,
      versions: sorted.map(({ c, order, from }) => ({
        taskId: c.taskId,
        value: c.action === "remove" ? "<remove>" : c.value,
        changedDate: changed.get(c.taskId) ?? "",
        from,
        // Same task and same place/time as the newest → a genuine tie, flagged CHECK.
        latest: c.taskId === newest.c.taskId && order === newest.order,
      })),
    })
  }
  return out
}

/** The value a key should end up with (newest version), or undefined when there's no conflict / a tie. */
function winningValue(cf: KeyConflict | undefined): string | undefined {
  const latest = cf?.versions.filter((v) => v.latest) ?? []
  return latest.length === 1 ? latest[0].value : undefined
}

/**
 * A later CREATE/ALTER of the same stored procedure / function / view /
 * trigger fully replaces the earlier one, so only the newest version is
 * kept (older task ids are noted on it). Tables and ad-hoc scripts are
 * cumulative and are never dropped.
 */
function keepLatestSqlObjects(list: SqlScript[], texts: PackTaskText[], revisions?: PackRevisions): SqlScript[] {
  const REPLACEABLE = new Set<SqlKind>(["stored_procedure", "function", "view", "trigger"])
  const textById = new Map(texts.map((t) => [t.id, t]))
  // An older task that was merely touched (status, comment) must not beat
  // SQL that was really written after the last build.
  const when = new Map(
    list.map((q) => [q, `${isOldSql(q, textById.get(q.taskId), revisions) ? 0 : 1}|${textById.get(q.taskId)?.changedDate ?? ""}`]),
  )
  const norm = (n: string) => n.toLowerCase().replace(/[\[\]"`]/g, "").replace(/^dbo\./, "").trim()
  const newest = new Map<string, SqlScript>()
  const older = new Map<string, number[]>()
  for (const q of list) {
    if (!REPLACEABLE.has(q.kind) || !q.name.trim()) continue
    const k = `${q.kind}|${norm(q.name)}`
    const cur = newest.get(k)
    const isNewer =
      !cur ||
      when.get(q)! > when.get(cur)! ||
      (when.get(q) === when.get(cur) && q.taskId > cur.taskId)
    if (isNewer) {
      if (cur) older.set(k, [...(older.get(k) ?? []), cur.taskId])
      newest.set(k, q)
    } else {
      older.set(k, [...(older.get(k) ?? []), q.taskId])
    }
  }
  return list
    .filter((q) => {
      if (!REPLACEABLE.has(q.kind) || !q.name.trim()) return true
      return newest.get(`${q.kind}|${norm(q.name)}`) === q
    })
    .map((q) => {
      if (!REPLACEABLE.has(q.kind) || !q.name.trim()) return q
      const ids = Array.from(new Set(older.get(`${q.kind}|${norm(q.name)}`) ?? [])).filter((i) => i !== q.taskId)
      return ids.length ? { ...q, replaces: ids } : q
    })
}

/** The script as the task wrote it (attached files are already the file itself). */
function sqlBody(q: SqlScript, t: PackTaskText | undefined): string {
  return (q.source === "attachment" || !t ? null : findSqlInTask(verbatimSources(t), q.sql)?.text) ?? q.sql.trim()
}

/** SQL of a revised task that was already there before the last build. */
function isOldSql(q: SqlScript, t: PackTaskText | undefined, revisions?: PackRevisions): boolean {
  const rev = revisions?.byTask.get(q.taskId)
  return rev ? sqlWasThere(rev, sqlBody(q, t)) : false
}

/** Keys of revised tasks that were already there, unchanged, before the last build. */
function oldKeys(changes: KeyChange[], texts: PackTaskText[], revisions?: PackRevisions): Set<KeyChange> {
  const out = new Set<KeyChange>()
  if (!revisions?.byTask.size) return out
  const textById = new Map(texts.map((t) => [t.id, t]))
  const same = (c: KeyChange) => `${c.taskId}|${c.key.split(":").pop()}|${c.value}`.toLowerCase()
  const places = new Map<string, Set<string>>()
  for (const c of changes) places.set(same(c), (places.get(same(c)) ?? new Set<string>()).add(canon(c).heading.toLowerCase()))
  for (const c of changes) {
    const rev = revisions.byTask.get(c.taskId)
    const t = textById.get(c.taskId)
    if (!rev) continue
    const exact = c.action === "remove" || !t ? null : findVerbatim(verbatimSources(t), c.key, c.value)
    if (keyWasThere(rev, c.key, c.action === "remove" ? "" : c.value, exact, places.get(same(c))!.size > 1)) out.add(c)
  }
  return out
}

/**
 * When a key was set both before and after the last build, only the later
 * one counts — whichever task was touched last (a status change bumps the
 * task's date but not the age of its keys).
 */
function dropOldVersions(changes: KeyChange[], texts: PackTaskText[], revisions: PackRevisions): KeyChange[] {
  const old = oldKeys(changes, texts, revisions)
  if (!old.size) return changes
  const fresh = new Set(changes.filter((c) => !old.has(c)).map(keyId))
  return changes.filter((c) => !old.has(c) || !fresh.has(keyId(c)))
}

function dedupeChanges(list: KeyChange[]): KeyChange[] {
  const seen = new Set<string>()
  const out: KeyChange[] = []
  for (const c of list) {
    if (!c?.key) continue
    const k = `${c.taskId}|${c.target}|${c.location}|${c.key}|${c.value}|${c.action}`.toLowerCase()
    if (seen.has(k)) continue
    seen.add(k)
    out.push(c)
  }
  return out
}

/**
 * Notepad-friendly output: only target, key and value.
 * One line per key; if the same key appears in several tasks the value
 * from the most recently changed task wins.
 *
 *   MongoDB › Setup Parameters and Global Parametrs
 *   InterventionsToBeCompletedBeforeRTO = "WL1,WL2:'…'"
 *   ShowTardyInAbsenceCalendar = false
 *
 *   appsettings.json
 *   SomeKey = value
 */
/** Break a long JSON value into readable lines (one array item / property per line). */
function formatKeyValue(raw: string): { inline: string | null; block: string[] } {
  const v = raw.trim()
  if (/^[[{]/.test(v)) {
    try {
      const parsed: unknown = JSON.parse(v)
      const compact = JSON.stringify(parsed)
      if (compact.length <= 80) return { inline: compact, block: [] }
      if (Array.isArray(parsed)) {
        return {
          inline: null,
          block: ["[", ...parsed.map((it, i) => `  ${JSON.stringify(it)}${i < parsed.length - 1 ? "," : ""}`), "]"],
        }
      }
      if (parsed && typeof parsed === "object") {
        const entries = Object.entries(parsed as Record<string, unknown>)
        return {
          inline: null,
          block: ["{", ...entries.map(([k, val], i) => `  ${JSON.stringify(k)}: ${JSON.stringify(val)}${i < entries.length - 1 ? "," : ""}`), "}"],
        }
      }
    } catch {
      /* not valid JSON — show as written */
    }
  }
  if (v.includes("\n")) return { inline: null, block: v.split("\n").map((l) => l.trimEnd()) }
  return { inline: v, block: [] }
}

/**
 * key-changes.txt — short, made to be read top to bottom in Notepad:
 *   PART 1  keys of new tasks, by place (MongoDB › Setup Configuration …)
 *   PART 2  revised tasks: ONLY what changed since the last build
 *   PART 3  their older keys, for a build that never had those tasks
 *   DATABASE CHANGES
 * Every key / block is printed once; if several tasks set the same key only
 * the NEWEST value is shown.
 */
export function renderKeyChangesTxt(
  changes: KeyChange[],
  texts: PackTaskText[],
  rangeLabel?: string,
  db?: { sql: SqlScript[]; missed: Map<number, string[]> },
  revisions?: PackRevisions,
): string {
  const textById = new Map(texts.map((t) => [t.id, t]))
  const revised = texts.filter((t) => revisions?.byTask.has(t.id)).sort((a, b) => a.id - b.id)
  const dbLines = renderDatabaseSection(db, texts, revisions)

  const latest = new Map<string, KeyChange>()
  for (const c of changes) {
    const prev = latest.get(keyId(c))
    if (!prev || (textById.get(c.taskId)?.changedDate ?? "") > (textById.get(prev.taskId)?.changedDate ?? "")) latest.set(keyId(c), c)
  }
  const olderByKey = new Map<string, number[]>()
  for (const cf of findKeyConflicts(changes, texts)) {
    // Within the newest task, a later comment's value wins over the description's.
    const win = winningValue(cf)
    const pick = changes.find(
      (c) => keyId(c) === cf.id && c.taskId === cf.latestTaskId && (c.action === "remove" ? "<remove>" : c.value) === win,
    )
    if (pick) latest.set(cf.id, pick)
    olderByKey.set(cf.id, [...new Set(cf.versions.filter((v) => v.taskId !== cf.latestTaskId).map((v) => v.taskId))])
  }

  const exactOf = (c: KeyChange) => {
    const t = textById.get(c.taskId)
    return t && c.action !== "remove" ? findVerbatim(verbatimSources(t), c.key, c.value) : null
  }

  /** The keys of one place; keys that share a block give ONE entry. */
  const renderEntries = (items: KeyChange[], explain: boolean): string[] => {
    const entries = new Map<string, { c: KeyChange; exact: string | null; actions: Set<string>; older: Set<number> }>()
    for (const c of [...items].sort((a, b) => a.key.localeCompare(b.key))) {
      const exact = exactOf(c)
      const id = `${c.taskId}|${exact ?? `${c.key}|${c.value}`}`
      const e = entries.get(id) ?? { c, exact, actions: new Set<string>(), older: new Set<number>() }
      e.actions.add(c.action === "other" ? "SET" : c.action.toUpperCase())
      for (const n of olderByKey.get(keyId(c)) ?? []) e.older.add(n)
      entries.set(id, e)
    }
    const out: string[] = []
    for (const { c, exact, actions, older } of entries.values()) {
      const tag = `[${[...actions].join("/")} #${c.taskId}]`.padEnd(16)
      const indent = " ".repeat(tag.length)
      const from = out.length
      if (exact) {
        // Exactly as written in the task — ready to copy and paste.
        const lines = exact.split("\n")
        // A bare { … } doesn't say what it belongs to.
        if (/^[[{]/.test(exact)) out.push(`${tag}${c.key}:`, ...lines.map((l) => indent + l))
        else out.push(tag + lines[0], ...lines.slice(1).map((l) => indent + l))
      } else if (c.action === "remove") {
        out.push(`${tag}${c.key}   (remove this key)`)
      } else if (!c.value.trim()) {
        out.push(`${tag}${c.key}   (no value given — see the task)`)
      } else {
        const f = formatKeyValue(c.value)
        out.push(`${tag}${c.key} =${f.inline !== null ? ` ${f.inline}` : ""}   (not word for word — check the task)`, ...f.block.map((l) => indent + l))
      }
      const rev = explain && exact ? revisions?.byTask.get(c.taskId) : undefined
      if (rev) out.push(...describeKeyChange(rev, exact!, changes.filter((o) => o.taskId === c.taskId && o !== c).flatMap((o) => exactOf(o) ?? [])).map((l) => `${indent}^ ${l}`))
      if (older.size) out.push(`${indent}! Newest value — ignore the older one in ${[...older].map((n) => `#${n}`).join(", ")}`)
      if (out.length - from > 1) out.push("")
    }
    while (out[out.length - 1] === "") out.pop()
    return out
  }

  /** Entries grouped by place; places that need exactly the same thing are listed together. */
  const renderPlaces = (items: KeyChange[], explain = false): Array<{ heads: string[]; body: string[] }> => {
    const groups = new Map<string, { head: string; items: KeyChange[] }>()
    for (const c of items) {
      const head = canon(c).heading
      const g = groups.get(head.toLowerCase()) ?? { head, items: [] }
      g.items.push(c)
      groups.set(head.toLowerCase(), g)
    }
    const merged = new Map<string, { heads: string[]; body: string[] }>()
    for (const g of [...groups.values()].sort((a, b) => a.head.localeCompare(b.head))) {
      const body = renderEntries(g.items, explain)
      const same = merged.get(body.join("\n"))
      if (same) same.heads.push(g.head)
      else merged.set(body.join("\n"), { heads: [g.head], body })
    }
    return [...merged.values()]
  }
  const placeLines = (items: KeyChange[]) =>
    renderPlaces(items).flatMap((p) => [
      ...p.heads.map((h, i) => `${i ? "  + same in: " : "> "}${h}`),
      ...p.body,
      "",
    ])

  const fresh: KeyChange[] = []
  const old: KeyChange[] = []
  const wasThere = oldKeys(changes, texts, revisions)
  const changedByTask = new Map<number, KeyChange[]>()
  for (const c of latest.values()) {
    if (!revisions?.byTask.has(c.taskId)) fresh.push(c)
    else if (wasThere.has(c)) old.push(c)
    else changedByTask.set(c.taskId, [...(changedByTask.get(c.taskId) ?? []), c])
  }

  const LINE = "=".repeat(72)
  const title = (s: string) => [LINE, ` ${s}`, LINE, ""]
  const since = revisions?.since ?? ""
  const out: string[] = [
    LINE,
    ` KEY CHANGES${rangeLabel ? `   ${rangeLabel.replace("_to_", "  ->  ")}` : ""}`,
    LINE,
    " Copied exactly as written in the task — paste / replace as is. #1367 = task number.",
    " Same key in several tasks? Only the newest value is listed.",
    ...(revised.length
      ? [
          "",
          ` Last build taken as ${since} (start of your date range):`,
          `   PART 1  New tasks      — created after it: apply everything`,
          `   PART 2  Revised tasks  — ${revised.length} older task${revised.length === 1 ? "" : "s"} touched since: ONLY what changed`,
          `   PART 3  Older keys     — of those tasks: skip if your last build has them`,
        ]
      : []),
    ...(revisions?.unknown.length
      ? ["", ` ! History not readable for ${revisions.unknown.map((n) => `#${n}`).join(", ")} — older task(s), listed in full as if new.`]
      : []),
    "",
  ]
  if (revised.length) out.push(...title("PART 1 — NEW TASKS"))
  out.push(...(fresh.length ? placeLines(fresh) : [revised.length ? "No keys in new tasks." : "No key changes found.", ""]))

  if (revised.length) {
    out.push(...title(`PART 2 — REVISED TASKS   (only what changed since ${since})`))
    const untouched: number[] = []
    for (const t of revised) {
      const rev = revisions!.byTask.get(t.id)!
      const places = renderPlaces(changedByTask.get(t.id) ?? [], true)
      const sql = (db?.sql ?? []).filter((q) => q.taskId === t.id && !isOldSql(q, t, revisions))
      const texts = otherTextChanges(rev, [...places.flatMap((p) => p.body), ...sql.map((q) => sqlBody(q, t))])
      if (!places.length && !sql.length && !rev.newFiles.length && !texts.length) {
        untouched.push(t.id)
        continue
      }
      out.push(`#${t.id}  ${t.title.replace(/\s+/g, " ")}   (created ${dateOnly(t.createdDate)}, last change ${dateOnly(t.changedDate)})`)
      const add = (l: string) => out.push(l ? `  ${l}` : "")
      for (const p of places) {
        p.heads.forEach((h, i) => add(`${i ? "  + same in: " : "> "}${h}`))
        p.body.forEach(add)
      }
      for (const q of sql) add(`SQL:  ${sqlLabel(q)}   (text under DATABASE CHANGES)`)
      const files = rev.newFiles.filter((f) => !sql.some((q) => q.source === "attachment" && q.name === f))
      if (files.length) add(`New files:  ${files.join(", ")}`)
      for (const c of texts) {
        add(`${c.label}:`)
        // New text is always complete; of deleted text a few lines are enough.
        for (const l of c.added) add(`  + ${l}`)
        for (const l of c.removed.slice(0, MAX_REMOVED_LINES)) add(`  - ${l}`)
        if (c.removed.length > MAX_REMOVED_LINES) add(`  - … and ${c.removed.length - MAX_REMOVED_LINES} more deleted lines`)
      }
      out.push("")
    }
    if (untouched.length) {
      out.push(`Nothing new to apply (only status / assignee etc. changed): ${untouched.map((n) => `#${n}`).join(", ")}`, "")
    }
    if (old.length) {
      out.push(...title(`PART 3 — OLDER KEYS OF THE REVISED TASKS   (there before ${since})`))
      out.push(...placeLines(old))
    }
  }
  out.push(...dbLines)
  return out.join("\n")
}

/** Deleted description / comment lines shown per change in PART 2. */
const MAX_REMOVED_LINES = 5

const sqlLabel = (q: SqlScript) =>
  q.source === "attachment" ? `attached file ${q.name}` : `${q.kind}${q.name ? ` ${q.name}` : ""}`

/** Scripts this short are shown in full in key-changes.txt; longer ones are listed by name. */
const DB_INLINE_LINES = 25

/**
 * "DATABASE CHANGES" — every SQL script of the pack, oldest task first.
 * Short ones (ALTER TABLE … ADD …, INSERT INTO TDPS_SETUP …) exactly as
 * written in the task; long ones (procedures, views) by name, full text in
 * sql-scripts.sql. SQL lines the readers may have missed are listed too.
 */
function renderDatabaseSection(
  db: { sql: SqlScript[]; missed: Map<number, string[]> } | undefined,
  texts: PackTaskText[],
  revisions?: PackRevisions,
): string[] {
  if (!db || (!db.sql.length && !db.missed.size)) return []
  const textById = new Map(texts.map((t) => [t.id, t]))
  const changed = (id: number) => textById.get(id)?.changedDate ?? ""
  const LINE = "=".repeat(72)
  const out: string[] = [LINE, " DATABASE CHANGES   (full text of every script is in sql-scripts.sql)", LINE, ""]
  const sorted = [...db.sql].sort((a, b) => changed(a.taskId).localeCompare(changed(b.taskId)) || a.taskId - b.taskId)
  const old: string[] = []
  const readOnly: string[] = []
  for (const q of sorted) {
    const t = textById.get(q.taskId)
    const body = sqlBody(q, t)
    const lines = body.split("\n")
    const line = `[SQL #${q.taskId}]  ${sqlLabel(q)}`
    if (isOldSql(q, t, revisions)) old.push(line)
    else if (q.kind === "query" && !/\b(insert|update|delete|alter|create|drop|merge|truncate|exec|execute|into)\b/i.test(body)) readOnly.push(line)
    else if (lines.length <= DB_INLINE_LINES) out.push(`${line}:`, ...lines.map((l) => (l ? `    ${l}` : "")), "")
    else out.push(`${line}   (${lines.length} lines — see sql-scripts.sql)`)
  }
  const list = (head: string, items: string[]) => {
    if (!items.length) return
    if (out[out.length - 1] !== "") out.push("")
    out.push(
      head,
      ...[...new Set(items)].map((l) => {
        const n = items.filter((x) => x === l).length
        return `   ${l}${n > 1 ? `   (${n} scripts)` : ""}`
      }),
    )
  }
  list("SELECT only — changes nothing in the database:", readOnly)
  list(`OLD — in the task before ${revisions?.since}; skip if your last build ran it:`, old)
  if (db.missed.size) {
    out.push("", " ! CHECK THESE TASKS — SQL in the task that is in none of the scripts above (copy from the task):")
    for (const [id, lines] of db.missed) {
      out.push(`   #${id}:`)
      for (const l of lines) out.push(`      ${l}`)
    }
  }
  out.push("")
  return out
}

/**
 * Canonical identity of a key. Gemini (and people) label the same place
 * many ways — "SetupConfig in Mongo", "SetupConfig MongoDB", "Config ›
 * SetupConfiguration" — so identity is built from what matters:
 *   system (MongoDB / appsettings.json / App.config …)
 *   project (only for file-based settings — which app it belongs to)
 *   section (collection / section name, e.g. RabbitMQ)
 *   key name
 * For MongoDB the same key name is the same key, whatever the label.
 */
const STRIP_WORDS =
  /appsettings\.production|appsetting\.production|appsettings\.json|appsettings|appsetting|app\.config|web\.config|mongodb|mongo|setupconfiguration|setupconfig|\bconfig\b|\bin\b/gi

interface Canon {
  system: string
  project: string
  section: string
  id: string
  heading: string
}

function canon(c: KeyChange): Canon {
  const target = (c.target ?? "").trim()
  const location = (c.location ?? "").trim()
  const txt = `${target} ${location} ${c.project ?? ""}`
  let system: string
  if (/mongo|setup\s*config|setup\s*param|global\s*param/i.test(txt)) system = "MongoDB"
  else if (/appsetting/i.test(txt)) system = "appsettings.json"
  else if (/web\.config/i.test(txt)) system = "Web.config"
  else if (/app\.config/i.test(txt)) system = "App.config"
  else system = target && !/^config$/i.test(target) ? target : "Config"

  let project = (c.project ?? "").trim()
  if (!project && system !== "MongoDB" && !/^(appsettings\.json|web\.config|app\.config|config)$/i.test(system)) {
    project = ""
  } else if (!project && system !== "MongoDB") {
    project = target.replace(STRIP_WORDS, " ").replace(/\s+/g, " ").replace(/[\\/_:.\- ]+$/g, "").trim()
  }
  if (system === "MongoDB") project = ""

  let section = location.replace(/\s+section$/i, "").trim()
  const stripped = section.replace(STRIP_WORDS, " ").replace(/\s+/g, " ").trim()
  if (!stripped || stripped.toLowerCase() === system.toLowerCase()) section = ""
  if (system === "MongoDB" && (!section || /^setup\s*config(uration)?$/i.test(section)) && /setup\s*config/i.test(txt)) {
    section = "Setup Configuration"
  }

  const id =
    system === "MongoDB"
      ? `mongodb||${c.key}`.toLowerCase()
      : `${system}|${project}|${section}|${c.key}`.toLowerCase()
  const heading = `${system}${project ? ` — ${project}` : ""}${section ? ` › ${section}` : ""}`
  return { system, project, section, id, heading }
}
