"use client"

/**
 * Local AI for the Export Pack: the browser talks straight to Ollama on
 * the user's own computer (http://localhost:11434). Vercel's server can't
 * reach a laptop, but the page in the user's browser can — and the export
 * already runs in the browser. No API key, no quota, nothing leaves the PC.
 *
 * One-time setup on the PC: Ollama must allow this site's origin
 * (OLLAMA_ORIGINS) and Chrome asks once to "access devices on your local
 * network". `detectOllama()` reports whether that is done.
 */

import {
  buildTaskPayload,
  KEY_CHANGES_JSON_SCHEMA,
  KEY_CHANGES_SYSTEM,
  normalizeExtraction,
  type AiTaskInput,
  type ExtractedChange,
  type ExtractedSql,
} from "@/lib/key-changes-ai"

export const OLLAMA_URL = "http://localhost:11434"
/** Smaller requests than Gemini: a CPU model is slow with long prompts. */
export const OLLAMA_BATCH_CHARS = 8_000
export const OLLAMA_BATCH_MAX_TASKS = 4
/** Prompt + task text + answer must fit; Ollama's default (2048) is far too small. */
const NUM_CTX = 16_384
/** A CPU model can take minutes on a big batch. */
const REQUEST_TIMEOUT_MS = 6 * 60_000

/** Models on the shared team server carry this prefix (e.g. "team:qwen2.5:7b"). */
export const TEAM_PREFIX = "team:"
export const isTeamModel = (m: string) => m.startsWith(TEAM_PREFIX)
export function modelLabel(m: string): string {
  if (!isTeamModel(m)) return m
  const name = m.slice(TEAM_PREFIX.length)
  return name.startsWith("groq:") ? `${name.slice(5)} (Groq, free)` : `${name} (team server)`
}

export type OllamaStatus =
  | { state: "ready"; models: string[]; where: "pc" | "team" }
  | { state: "no-models" }
  | { state: "unreachable" }

/** Ollama on this PC first; otherwise the shared team server (through our API). */
export async function detectOllama(): Promise<OllamaStatus> {
  const pc = await detectPcOllama()
  if (pc.state === "ready") return pc
  try {
    const res = await fetch("/api/azure-tasks/ollama", { signal: AbortSignal.timeout(8000), cache: "no-store" })
    if (res.ok) {
      const body = (await res.json()) as { models?: string[] }
      const models = (body.models ?? []).map((m) => TEAM_PREFIX + m)
      if (models.length) return { state: "ready", models, where: "team" }
    }
  } catch {
    /* team server is optional */
  }
  return pc
}

/** Is Ollama running on this PC and allowing this site? Lists the installed models. */
async function detectPcOllama(): Promise<OllamaStatus> {
  try {
    const res = await fetch(`${OLLAMA_URL}/api/tags`, { signal: AbortSignal.timeout(3000) })
    if (!res.ok) return { state: "unreachable" }
    const body = (await res.json()) as { models?: Array<{ name: string }> }
    const models = (body.models ?? []).map((m) => m.name).filter(Boolean)
    return models.length ? { state: "ready", models, where: "pc" } : { state: "no-models" }
  } catch {
    // Not running, or OLLAMA_ORIGINS doesn't include this site (CORS), or
    // Chrome's local-network permission was declined — all look the same.
    return { state: "unreachable" }
  }
}

/** Prefer a 7B+ model when installed (better at copying SQL verbatim), else the first one. */
export function pickDefaultModel(models: string[]): string {
  return (
    models.find((m) => /groq:llama-3\.3-70b/i.test(m)) ??
    models.find((m) => /groq:/i.test(m)) ??
    models.find((m) => /qwen2\.5.*:7b/i.test(m)) ??
    models.find((m) => /qwen2\.5.*:14b/i.test(m)) ??
    models.find((m) => /qwen/i.test(m)) ??
    models[0] ??
    ""
  )
}

/** Ask the local model for key changes + SQL in one batch of tasks. */
export async function extractWithOllama(
  tasks: AiTaskInput[],
  model: string,
  signal: AbortSignal,
): Promise<{ changes: ExtractedChange[]; sql: ExtractedSql[] }> {
  if (isTeamModel(model)) return extractWithTeamServer(tasks, model.slice(TEAM_PREFIX.length), signal)
  const timeout = AbortSignal.timeout(REQUEST_TIMEOUT_MS)
  const both = typeof AbortSignal.any === "function" ? AbortSignal.any([signal, timeout]) : signal
  let res: Response
  try {
    res = await fetch(`${OLLAMA_URL}/api/chat`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        model,
        stream: false,
        format: KEY_CHANGES_JSON_SCHEMA,
        options: { temperature: 0, num_ctx: NUM_CTX },
        messages: [
          { role: "system", content: KEY_CHANGES_SYSTEM },
          { role: "user", content: buildTaskPayload(tasks, 120_000) },
        ],
      }),
      signal: both,
    })
  } catch (e) {
    if (signal.aborted) throw new DOMException("Cancelled", "AbortError")
    if (timeout.aborted) throw new Error("Local AI took longer than 6 minutes on this batch.")
    throw new Error("Couldn't reach Ollama on this computer — is it still running?")
  }
  if (!res.ok) {
    const text = await res.text().catch(() => "")
    throw new Error(`Ollama answered ${res.status}${text ? `: ${text.slice(0, 160)}` : ""}`)
  }
  const body = (await res.json()) as { message?: { content?: string } }
  try {
    return normalizeExtraction(body.message?.content ?? "{}", tasks)
  } catch {
    throw new Error("The local model returned something that isn't valid JSON.")
  }
}

/** Same request, sent to the shared team server through /api/azure-tasks/ollama. */
async function extractWithTeamServer(
  tasks: AiTaskInput[],
  model: string,
  signal: AbortSignal,
): Promise<{ changes: ExtractedChange[]; sql: ExtractedSql[] }> {
  let res: Response
  try {
    res = await fetch("/api/azure-tasks/ollama", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ model, tasks }),
      signal,
    })
  } catch {
    if (signal.aborted) throw new DOMException("Cancelled", "AbortError")
    throw new Error("Couldn't reach the team AI server.")
  }
  const body = (await res.json().catch(() => ({}))) as {
    changes?: ExtractedChange[]
    sql?: ExtractedSql[]
    error?: string
  }
  if (!res.ok) throw new Error(body.error ?? `Team AI server answered ${res.status}`)
  return { changes: body.changes ?? [], sql: body.sql ?? [] }
}
