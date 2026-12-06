/**
 * Team AI: a shared model reached through this route, so people without
 * Ollama on their own PC still get an AI engine with no Gemini daily limit.
 * Two backends, either or both (keys stay on the server):
 *
 *   - Groq (free tier, hosted, fast)       models are named "groq:<model>"
 *       GROQ_API_KEY       from console.groq.com
 *       GROQ_MODELS        optional, comma-separated (default below)
 *   - A self-hosted Ollama server          models keep their Ollama names
 *       OLLAMA_SERVER_URL  e.g. https://ai.example.com (no trailing slash)
 *       OLLAMA_SERVER_KEY  shared secret the proxy in front of Ollama expects
 *
 *   GET  → { models: string[] }            (empty when nothing is configured / reachable)
 *   POST { model, tasks } → { changes, sql }
 */
import { NextResponse } from "next/server"
import { getServerSession } from "next-auth"

import { authOptions, canAccessAzureTasks } from "@/lib/auth"
import {
  buildTaskPayload,
  KEY_CHANGES_JSON_SCHEMA,
  KEY_CHANGES_SYSTEM,
  normalizeExtraction,
  type AiTaskInput,
} from "@/lib/key-changes-ai"

export const runtime = "nodejs"
// A CPU model needs time on a batch; the client keeps team batches small.
export const maxDuration = 300

const NUM_CTX = 16_384
const GROQ_URL = "https://api.groq.com/openai/v1/chat/completions"
const GROQ_DEFAULT_MODELS = ["llama-3.3-70b-versatile", "llama-3.1-8b-instant"]
const GROQ_PREFIX = "groq:"

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

function ollamaServer() {
  const url = process.env.OLLAMA_SERVER_URL?.replace(/\/+$/, "")
  const key = process.env.OLLAMA_SERVER_KEY
  return url && key ? { url, headers: { Authorization: `Bearer ${key}` } } : null
}

/**
 * Groq's chat models for this key, best first. GROQ_MODELS pins a list;
 * otherwise Groq's own model list is read, so retired names never break it.
 */
async function groqModels(): Promise<string[]> {
  const key = process.env.GROQ_API_KEY
  if (!key) return []
  const pinned = (process.env.GROQ_MODELS ?? "")
    .split(",")
    .map((m) => m.trim())
    .filter(Boolean)
  if (pinned.length) return pinned.map((m) => GROQ_PREFIX + m)
  try {
    const r = await fetch("https://api.groq.com/openai/v1/models", {
      headers: { Authorization: `Bearer ${key}` },
      signal: AbortSignal.timeout(5000),
      cache: "no-store",
    })
    if (r.ok) {
      const j = (await r.json()) as { data?: Array<{ id?: string; active?: boolean }> }
      const ids = (j.data ?? [])
        .filter((m) => m.id && m.active !== false)
        .map((m) => String(m.id))
        .filter((id) => !/(whisper|tts|guard|playai|orpheus|compound|vision|distil)/i.test(id))
      const rank = (id: string) => {
        const i = GROQ_DEFAULT_MODELS.indexOf(id)
        if (i >= 0) return i
        return /70b|120b|32b/i.test(id) ? 10 : 20
      }
      ids.sort((a, b) => rank(a) - rank(b) || a.localeCompare(b))
      if (ids.length) return ids.slice(0, 8).map((m) => GROQ_PREFIX + m)
    }
  } catch {
    /* fall back to the defaults */
  }
  return GROQ_DEFAULT_MODELS.map((m) => GROQ_PREFIX + m)
}

async function allowed() {
  const session = await getServerSession(authOptions)
  return Boolean(session?.user && canAccessAzureTasks(session.user as any))
}

export async function GET() {
  if (!(await allowed())) return NextResponse.json({ error: "Forbidden" }, { status: 403 })
  const models = await groqModels()
  const s = ollamaServer()
  if (s) {
    try {
      const r = await fetch(`${s.url}/api/tags`, { headers: s.headers, signal: AbortSignal.timeout(5000), cache: "no-store" })
      if (r.ok) {
        const body = (await r.json()) as { models?: Array<{ name: string }> }
        models.push(...(body.models ?? []).map((m) => m.name).filter(Boolean))
      }
    } catch {
      /* the Ollama server is optional */
    }
  }
  return NextResponse.json({ models })
}

type Answer = { ok: true; text: string } | { ok: false; status: number; error: string }

/** Groq (OpenAI-compatible). Free tier has per-minute token limits: wait briefly and retry on 429. */
async function askGroq(model: string, tasks: AiTaskInput[]): Promise<Answer> {
  const key = process.env.GROQ_API_KEY
  if (!key) return { ok: false, status: 500, error: "GROQ_API_KEY is not set" }
  const body = JSON.stringify({
    model,
    temperature: 0,
    response_format: { type: "json_object" },
    max_tokens: 8000,
    messages: [
      {
        role: "system",
        content: `${KEY_CHANGES_SYSTEM}\n\nAnswer with one JSON object of exactly this JSON Schema:\n${JSON.stringify(KEY_CHANGES_JSON_SCHEMA)}`,
      },
      { role: "user", content: buildTaskPayload(tasks, 120_000) },
    ],
  })
  const started = Date.now()
  for (let attempt = 0; attempt < 4; attempt++) {
    const r = await fetch(GROQ_URL, {
      method: "POST",
      headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
      body,
      signal: AbortSignal.timeout(120_000),
    })
    if (r.ok) {
      const j = (await r.json()) as { choices?: Array<{ message?: { content?: string } }> }
      return { ok: true, text: j.choices?.[0]?.message?.content ?? "{}" }
    }
    const text = await r.text().catch(() => "")
    const retryAfter = Number(r.headers.get("retry-after"))
    const wait = Number.isFinite(retryAfter) && retryAfter > 0 ? retryAfter : 10
    const temporary = r.status === 429 || r.status >= 500
    if (!temporary || wait > 60 || Date.now() - started + wait * 1000 > 240_000) {
      let message = text.slice(0, 200)
      try {
        message = JSON.parse(text)?.error?.message ?? message
      } catch {
        /* keep raw */
      }
      return { ok: false, status: r.status, error: `Groq answered ${r.status}: ${message}` }
    }
    await sleep(wait * 1000 + 500)
  }
  return { ok: false, status: 429, error: "Groq is busy (rate limit) — try again in a minute." }
}

async function askOllama(model: string, tasks: AiTaskInput[]): Promise<Answer> {
  const s = ollamaServer()
  if (!s) return { ok: false, status: 500, error: "The team Ollama server is not configured" }
  try {
    const r = await fetch(`${s.url}/api/chat`, {
      method: "POST",
      headers: { ...s.headers, "Content-Type": "application/json" },
      body: JSON.stringify({
        model,
        stream: false,
        keep_alive: "30m",
        format: KEY_CHANGES_JSON_SCHEMA,
        options: { temperature: 0, num_ctx: NUM_CTX },
        messages: [
          { role: "system", content: KEY_CHANGES_SYSTEM },
          { role: "user", content: buildTaskPayload(tasks, 120_000) },
        ],
      }),
      signal: AbortSignal.timeout(285_000),
    })
    if (!r.ok) return { ok: false, status: 502, error: `Team AI server answered ${r.status}: ${(await r.text().catch(() => "")).slice(0, 160)}` }
    const j = (await r.json()) as { message?: { content?: string } }
    return { ok: true, text: j.message?.content ?? "{}" }
  } catch {
    return { ok: false, status: 504, error: "Team AI server didn't answer in time" }
  }
}

export async function POST(req: Request) {
  if (!(await allowed())) return NextResponse.json({ error: "Forbidden" }, { status: 403 })

  let model = ""
  let tasks: AiTaskInput[] = []
  try {
    const body = (await req.json()) as { model?: string; tasks?: AiTaskInput[] }
    model = String(body.model ?? "")
    tasks = Array.isArray(body.tasks) ? body.tasks : []
  } catch {
    return NextResponse.json({ error: "Bad JSON" }, { status: 400 })
  }
  if (!model || tasks.length === 0) return NextResponse.json({ changes: [], sql: [] })

  const answer = model.startsWith(GROQ_PREFIX)
    ? await askGroq(model.slice(GROQ_PREFIX.length), tasks)
    : await askOllama(model, tasks)
  if (!answer.ok) return NextResponse.json({ error: answer.error }, { status: answer.status === 429 ? 429 : 502 })
  try {
    return NextResponse.json(normalizeExtraction(answer.text, tasks))
  } catch {
    return NextResponse.json({ error: "The team model returned something that isn't valid JSON." }, { status: 502 })
  }
}
