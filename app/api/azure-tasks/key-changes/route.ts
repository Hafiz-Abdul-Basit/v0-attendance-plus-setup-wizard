/**
 * POST /api/azure-tasks/key-changes
 *
 * Body: { tasks: [{ id, title, description, comments: [{author,date,text}] }] }
 * Returns: { changes: KeyChange[], sql: SqlScript[] }
 *
 * Sends the task text to Gemini and asks it to pull out
 *   1. explicit "add / update a config key" instructions, e.g.
 *   "Add Key in MongoDB (Setup Configuration) Key: ShowTardyInAbsenceCalendar: false"
 *   2. SQL: table schemas, stored procedures, functions, views, scripts
 *      (copied verbatim).
 *
 * Env:
 *   GEMINI_API_KEY   (or GOOGLE_API_KEY)  — the key you already use
 *   GEMINI_MODEL     optional, default "gemini-3.8-flash"
 *   GEMINI_FALLBACK_MODEL  optional — tried when the main model keeps
 *                          answering 503 / 429 (overloaded)
 */
import { NextResponse } from "next/server"
import { getServerSession } from "next-auth"

// ⚠️ Use the SAME auth check as app/api/azure-tasks/route.ts.
// These two imports are what the page uses; adjust the path if your
// authOptions live elsewhere.
import { authOptions, canAccessAzureTasks } from "@/lib/auth"
import { buildTaskPayload, KEY_CHANGES_SYSTEM, normalizeExtraction } from "@/lib/key-changes-ai"

export const runtime = "nodejs"
export const maxDuration = 60

interface InTask {
  id: number
  title: string
  description?: string
  comments?: Array<{ author?: string; date?: string; text?: string }>
}

// Safety cap only. The client already splits big tasks into ≤ ~20k-char
// chunks, so nothing is normally cut. (Previously 6000 — too small for
// long comments that hold SQL.)
const MAX_CHARS_PER_TASK = 120_000

/** Prompt shared with the local (Ollama) engine — see lib/key-changes-ai.ts. */
const SYSTEM = KEY_CHANGES_SYSTEM

// ---------------------------------------------------------------------------
// Model selection. Quotas are PER MODEL, so when one model answers 429
// (quota exhausted / "limit: 0" on a free key) or 404 (retired), the next
// usable model is tried automatically. The usable list comes from Google's
// own ListModels for THIS key, so we never guess model names.
// ---------------------------------------------------------------------------
let workingModel: string | null = null
let modelCache: { at: number; names: string[] } | null = null

/**
 * Free-tier quotas differ a lot: Flash-Lite models allow ~15 requests/min and
 * ~500/day, regular Flash models only ~5/min and ~20/day. So Flash-Lite goes
 * FIRST, then the Flash models (newest first), then the rest.
 */
function rankModels(names: string[]): string[] {
  // "-latest" names are aliases of a model that is also listed by its own name
  // (same quota), so they go last.
  const score = (n: string) => (/latest/i.test(n) ? 3 : /flash-lite/i.test(n) ? 0 : /flash/i.test(n) ? 1 : 2)
  return [...names].sort((a, b) => score(a) - score(b) || b.localeCompare(a, undefined, { numeric: true }))
}

/** Used only when Google's ListModels is unreachable. */
const STATIC_MODELS = ["gemini-3.5-flash-lite", "gemini-3.8-flash", "gemini-3.7-flash", "gemini-3.6-flash", "gemini-3.5-flash"]

// A model that answered 429 / 404 is skipped for a while, so the next batches
// do not waste a request (and the per-minute budget) on a model known to be full.
const cooldown = new Map<string, { until: number; kind: "day" | "minute" | "other" }>()
const coolDownModel = (model: string, kind: "day" | "minute" | "other", sec: number) =>
  cooldown.set(model, { until: Date.now() + sec * 1000, kind })
const isCooling = (model: string) => {
  const c = cooldown.get(model)
  if (!c) return false
  if (c.until <= Date.now()) {
    cooldown.delete(model)
    return false
  }
  return true
}

/**
 * Every Gemini key configured. Free-tier quotas are per Google Cloud
 * project, so keys from different projects add up: GEMINI_API_KEYS (or
 * GEMINI_API_KEY) may hold several, comma-separated.
 */
function geminiKeys(): string[] {
  // GEMINI_API_KEYS may hold several comma-separated keys; GEMINI_API_KEYS_2,
  // _3 … (one key each) are read too, which is easier to paste in Vercel.
  const numbered = Object.keys(process.env)
    .filter((k) => /^GEMINI_API_KEYS?_\d+$/.test(k))
    .sort((a, b) => Number(a.split("_").pop()) - Number(b.split("_").pop()))
    .map((k) => process.env[k])
  const raw = [process.env.GEMINI_API_KEY, process.env.GEMINI_API_KEYS, ...numbered, process.env.GOOGLE_API_KEY]
    .filter(Boolean)
    .join(",")
  return Array.from(new Set(raw.split(/[\s,]+/).map((k) => k.trim()).filter(Boolean)))
}

/** A candidate is "<key index>|<model>"; quotas and cool-downs are tracked per pair. */
const pairKey = (pair: string) => Number(pair.split("|")[0])
const pairModel = (pair: string) => pair.slice(pair.indexOf("|") + 1)
const pairLabel = (pair: string, keyCount: number) =>
  keyCount > 1 ? `key ${pairKey(pair) + 1}/${pairModel(pair)}` : pairModel(pair)

const modelCacheByKey = new Map<string, { at: number; names: string[] }>()

async function candidatePairs(keys: string[], primary?: string, fallback?: string): Promise<string[]> {
  const pairs: string[] = []
  for (let i = 0; i < keys.length; i++) {
    modelCache = modelCacheByKey.get(keys[i]) ?? null
    const models = await candidateModels(keys[i], primary, fallback)
    modelCacheByKey.set(keys[i], modelCache ?? { at: 0, names: [] })
    pairs.push(...models.map((m) => `${i}|${m}`))
  }
  const all = [workingModel, ...pairs].filter((p): p is string => Boolean(p) && pairKey(p as string) < keys.length)
  return Array.from(new Set(all))
}

async function candidateModels(apiKey: string, primary?: string, fallback?: string): Promise<string[]> {
  const now = Date.now()
  if (!modelCache || now - modelCache.at > 60 * 60 * 1000) {
    try {
      const r = await fetch("https://generativelanguage.googleapis.com/v1beta/models?pageSize=200", {
        headers: { "x-goog-api-key": apiKey },
      })
      if (r.ok) {
        const j = (await r.json()) as { models?: Array<{ name?: string; supportedGenerationMethods?: string[] }> }
        const names = (j.models ?? [])
          .filter((m) => (m.supportedGenerationMethods ?? []).includes("generateContent"))
          .map((m) => String(m.name ?? "").replace(/^models\//, ""))
          .filter(
            (n) =>
              /^gemini/i.test(n) &&
              !/(embedding|image|tts|live|audio|robotics|computer-use|preview|exp|thinking|learnlm|aqa|nano|banana|veo)/i.test(n),
          )
        modelCache = { at: now, names: rankModels(names) }
      }
    } catch {
      /* ListModels is best-effort */
    }
  }
  const listed = modelCache?.names?.length ? modelCache.names : STATIC_MODELS
  const all = [primary, fallback, ...listed].filter(Boolean) as string[]
  return Array.from(new Set(all)).slice(0, 8)
}

/** GET = diagnostics: which models this key can use and which one is active. */
export async function GET() {
  const session = await getServerSession(authOptions)
  if (!session?.user || !canAccessAzureTasks(session.user as any)) {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 })
  }
  const keys = geminiKeys()
  if (keys.length === 0) return NextResponse.json({ error: "GEMINI_API_KEY is not set" }, { status: 500 })
  const pairs = await candidatePairs(keys, process.env.GEMINI_MODEL, process.env.GEMINI_FALLBACK_MODEL)
  return NextResponse.json({
    keys: keys.length,
    candidates: pairs.map((p) => pairLabel(p, keys.length)),
    working: workingModel,
    cooling: Array.from(cooldown.entries()).map(([m, c]) => ({ model: m, kind: c.kind, secondsLeft: Math.max(0, Math.round((c.until - Date.now()) / 1000)) })),
  })
}

export async function POST(req: Request) {
  const session = await getServerSession(authOptions)
  if (!session?.user || !canAccessAzureTasks(session.user as any)) {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 })
  }

  const keys = geminiKeys()
  if (keys.length === 0) {
    return NextResponse.json({ error: "GEMINI_API_KEY is not set" }, { status: 500 })
  }

  let tasks: InTask[]
  try {
    tasks = ((await req.json()) as { tasks: InTask[] }).tasks ?? []
  } catch {
    return NextResponse.json({ error: "Bad JSON" }, { status: 400 })
  }
  if (!Array.isArray(tasks) || tasks.length === 0) return NextResponse.json({ changes: [], sql: [] })

  const payload = buildTaskPayload(tasks, MAX_CHARS_PER_TASK)

  const primary = process.env.GEMINI_MODEL || undefined
  const fallback = process.env.GEMINI_FALLBACK_MODEL
  const body = JSON.stringify({
    systemInstruction: { parts: [{ text: SYSTEM }] },
    contents: [{ role: "user", parts: [{ text: payload }] }],
    generationConfig: {
      temperature: 0,
      responseMimeType: "application/json",
      maxOutputTokens: 16384,
      responseSchema: {
        type: "OBJECT",
        properties: {
          keyChanges: {
            type: "ARRAY",
            items: {
              type: "OBJECT",
              properties: {
                taskId: { type: "INTEGER" },
                action: { type: "STRING", enum: ["add", "update", "remove", "other"] },
                target: { type: "STRING" },
                project: { type: "STRING" },
                location: { type: "STRING" },
                key: { type: "STRING" },
                value: { type: "STRING" },
                note: { type: "STRING" },
                source: { type: "STRING", enum: ["description", "comment"] },
              },
              required: ["taskId", "action", "key"],
            },
          },
          sqlScripts: {
            type: "ARRAY",
            items: {
              type: "OBJECT",
              properties: {
                taskId: { type: "INTEGER" },
                kind: {
                  type: "STRING",
                  enum: ["table", "stored_procedure", "function", "view", "trigger", "index", "script", "query"],
                },
                name: { type: "STRING" },
                sql: { type: "STRING" },
                source: { type: "STRING", enum: ["description", "comment"] },
              },
              required: ["taskId", "kind", "sql"],
            },
          },
        },
      },
    },
  })

  // `pair` is "<key index>|<model>" (see candidatePairs).
  const call = (pair: string) =>
    fetch(`https://generativelanguage.googleapis.com/v1beta/models/${pairModel(pair)}:generateContent`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-goog-api-key": keys[pairKey(pair)] },
      body,
    })

  const TEMPORARY = new Set([500, 502, 503, 504])
  const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

  interface GeminiFailure {
    status: number
    message: string
    retryAfterSec: number | null
    quota: "minute" | "day" | "none" | "unknown"
  }
  const readFailure = async (r: Response): Promise<GeminiFailure> => {
    const raw = await r.text().catch(() => "")
    let message = raw.slice(0, 300)
    let retryAfterSec: number | null = null
    let quota: GeminiFailure["quota"] = r.status === 429 ? "unknown" : "none"
    try {
      const err = JSON.parse(raw)?.error
      if (err?.message) message = String(err.message)
      for (const d of err?.details ?? []) {
        const type = String(d?.["@type"] ?? "")
        if (type.endsWith("RetryInfo") && typeof d.retryDelay === "string") {
          const sec = parseFloat(d.retryDelay)
          if (Number.isFinite(sec)) retryAfterSec = Math.ceil(sec)
        }
        if (type.endsWith("QuotaFailure")) {
          const ids = (d.violations ?? []).map((v: any) => `${v?.quotaId ?? ""} ${v?.quotaMetric ?? ""}`).join(" ")
          if (/PerDay/i.test(ids)) quota = "day"
          else if (/PerMinute/i.test(ids)) quota = "minute"
        }
      }
      if (quota === "unknown" && /per day|daily/i.test(message)) quota = "day"
      if (quota === "unknown" && /limit:\s*0\b/.test(message)) quota = "day" // no quota at all on this model/key
    } catch {
      /* keep raw text */
    }
    const hdr = Number(r.headers.get("retry-after"))
    if (retryAfterSec == null && Number.isFinite(hdr) && hdr > 0) retryAfterSec = Math.ceil(hdr)
    return { status: r.status, message, retryAfterSec, quota }
  }

  // Walk the candidate models until one answers. Stay inside the 60s route budget.
  const started = Date.now()
  const allCandidates = await candidatePairs(keys, primary, fallback)
  const label = (pair: string) => pairLabel(pair, keys.length)
  const candidates = allCandidates.filter((m) => !isCooling(m))
  const tried: string[] = allCandidates
    .filter((m) => isCooling(m))
    .map((m) => `${label(m)}: skipped (${cooldown.get(m)?.kind === "day" ? "daily quota used up" : "rate-limited"}, ~${Math.ceil(((cooldown.get(m)?.until ?? 0) - Date.now()) / 1000)}s left)`)
  let res: Response | null = null
  let failure: GeminiFailure | null = null
  let usedModel = ""
  outer: for (const model of candidates) {
    for (let attempt = 0; attempt < 2; attempt++) {
      if (Date.now() - started > 45_000) break outer
      res = await call(model)
      if (res.ok) {
        workingModel = model
        usedModel = pairModel(model)
        break outer
      }
      failure = await readFailure(res)
      tried.push(`${label(model)}: ${failure.status}${failure.quota === "day" ? " daily quota used up" : failure.quota === "minute" ? " per-minute limit" : ""}`)
      // Per-minute limit with a short wait: wait once and retry the SAME model.
      const waitSec =
        failure.status === 429 && failure.quota !== "day"
          ? failure.retryAfterSec != null && failure.retryAfterSec <= 15
            ? failure.retryAfterSec + 1
            : null
          : TEMPORARY.has(failure.status)
            ? 3
            : null
      if (waitSec != null && attempt === 0) {
        await sleep(waitSec * 1000)
        continue
      }
      // Remember the dead end so the next requests skip this model.
      if (failure.status === 429) {
        if (failure.quota === "day") coolDownModel(model, "day", 6 * 3600)
        else coolDownModel(model, "minute", Math.max(20, (failure.retryAfterSec ?? 45) + 2))
      } else if (failure.status === 404 || failure.status === 400) {
        coolDownModel(model, "other", 24 * 3600)
      } else if (TEMPORARY.has(failure.status)) {
        coolDownModel(model, "other", 20)
      }
      break // move on to the next model
    }
  }

  // Everything is cooling down / used up: answer right away with the facts.
  if (!res && candidates.length === 0 && allCandidates.length > 0) {
    const remaining = allCandidates.map((m) => cooldown.get(m)).filter(Boolean) as Array<{ until: number; kind: string }>
    const soonest = Math.max(1, Math.ceil((Math.min(...remaining.map((c) => c.until)) - Date.now()) / 1000))
    const allDay = remaining.length > 0 && remaining.every((c) => c.kind === "day")
    return NextResponse.json(
      {
        error: `Every Gemini model on ${keys.length > 1 ? `all ${keys.length} keys` : "this key"} is at its limit (${tried.join(" · ")}). Free-tier Flash models allow only ~20 requests/day and 5/minute (Flash-Lite ~500/day). Wait, or enable billing in Google AI Studio.`,
        retryable: !allDay,
        retryAfterSec: allDay ? null : soonest,
        quota: allDay ? "day" : "minute",
        tried,
      },
      { status: 429 },
    )
  }

  if (!res || !res.ok) {
    const f = failure ?? { status: 502, message: "No response from Gemini", retryAfterSec: null, quota: "none" as const }
    const short = f.message.replace(/\s+/g, " ").slice(0, 200)
    const allDead = tried.length > 0 && failure?.quota === "day"
    return NextResponse.json(
      {
        error: `No Gemini model could answer (${tried.join(" · ") || "no attempt"}). Google says: ${short}`,
        retryable: !allDead && (f.status === 429 || TEMPORARY.has(f.status)),
        retryAfterSec: f.retryAfterSec,
        quota: allDead ? "day" : f.quota,
        tried,
      },
      { status: f.status === 429 ? 429 : TEMPORARY.has(f.status) ? 503 : 502 },
    )
  }

  try {
    const data = await res.json()
    const finish = data?.candidates?.[0]?.finishReason
    const text: string = data?.candidates?.[0]?.content?.parts?.map((p: any) => p.text ?? "").join("") ?? "{}"
    const { changes, sql } = normalizeExtraction(text, tasks)
    return NextResponse.json({
      changes,
      sql,
      truncated: finish === "MAX_TOKENS",
      model: usedModel,
      // Seconds the client should leave between requests to stay under the free-tier per-minute limit.
      // Several keys share the load, so the per-key minute limit is reached more slowly.
      gapSec: Math.max(1, Math.ceil((/lite/i.test(usedModel) ? 4 : 13) / keys.length)),
    })
  } catch {
    return NextResponse.json({ error: "Gemini returned unparseable output (output too long?)" }, { status: 502 })
  }
}
