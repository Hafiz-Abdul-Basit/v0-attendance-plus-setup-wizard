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

export type OllamaStatus =
  | { state: "ready"; models: string[] }
  | { state: "no-models" }
  | { state: "unreachable" }

/** Is Ollama running and allowing this site? Lists the installed models. */
export async function detectOllama(): Promise<OllamaStatus> {
  try {
    const res = await fetch(`${OLLAMA_URL}/api/tags`, { signal: AbortSignal.timeout(3000) })
    if (!res.ok) return { state: "unreachable" }
    const body = (await res.json()) as { models?: Array<{ name: string }> }
    const models = (body.models ?? []).map((m) => m.name).filter(Boolean)
    return models.length ? { state: "ready", models } : { state: "no-models" }
  } catch {
    // Not running, or OLLAMA_ORIGINS doesn't include this site (CORS), or
    // Chrome's local-network permission was declined — all look the same.
    return { state: "unreachable" }
  }
}

/** Prefer a 7B+ model when installed (better at copying SQL verbatim), else the first one. */
export function pickDefaultModel(models: string[]): string {
  return (
    models.find((m) => /qwen2\.5.*:(7|14)b/i.test(m)) ??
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
