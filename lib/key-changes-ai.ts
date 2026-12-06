/**
 * Shared "key changes + SQL" extraction contract, used by both AI engines:
 *   - Gemini, server-side in app/api/azure-tasks/key-changes/route.ts
 *   - Ollama, in the browser against the user's own local model
 *     (components/azure-tasks/ollama.ts)
 * Keeping the prompt, the task payload and the result clean-up in one
 * place means both engines are asked the same thing and return the same
 * shape. No secrets here — safe to import on the client.
 */

export interface AiTaskInput {
  id: number
  title: string
  description?: string
  /** Comments; attached text files ride along as entries whose author starts with ATTACHMENT_AUTHOR. */
  comments?: Array<{ author?: string; date?: string; text?: string }>
}

/** Author prefix that marks an attached text file inside `comments`. */
export const ATTACHMENT_AUTHOR = "Attachment: "

export const KEY_CHANGES_SYSTEM = `You read software work items (description, comments and attached text files) and extract two things.
Read ALL of it: keys and SQL can be anywhere — the description, any comment, or an ATTACHMENT section.

PART 1 — configuration-key changes ("keyChanges")
A work item may say things like:
  "Add Key in MongoDB (Setup Configuration) Key: ShowTardyInAbsenceCalendar: false"
  "Mongo key in Setup Parameters and Global Parametrs:InterventionsToBeCompletedBeforeRTO=\"WL1,WL2:'…'; AC:'…'\""
  "Update key X to true in appsettings"
Focus on MongoDB and appsettings / config-file keys. They come in many shapes — handle all of them:
  - prose: "add key X = true in appsettings", "set X to 5 in Setup Configuration"
  - JSON: {"AppSettings": {"EnableX": true}} → one entry per setting; "key" is the full path joined with ":" (e.g. "AppSettings:EnableX")
  - web.config / app.config XML: <add key="X" value="Y" /> → key "X", value "Y"
  - connection strings: <add name="Db" connectionString="…" /> or "ConnectionStrings": {"Db": "…"} → key "ConnectionStrings:Db"
  - Mongo shell: db.SetupConfiguration.updateOne({…}, {$set: {X: true}}) → target "MongoDB", location = the collection, key "X"
  - tables: rows like "X | true" or "Key | Value" (cells are separated by " | ")
  - environment variables: "set ENV_NAME=value"
  Table or column changes (ALTER TABLE, ADD/ALTER COLUMN, constraints, data types) are SQL — put them in sqlScripts, NEVER in keyChanges.
  Only report keys the text tells someone to add, change or remove. Do NOT list every setting of a whole attached config file — only the ones the task says to change, or that are clearly new.
For every EXPLICIT instruction to add, update or remove a configuration key / setting / flag, return one object.
- Only report what the text clearly says. Never invent keys or values.
- "target" = ONLY the kind of place: "MongoDB", "appsettings.json", "App.config", "Web.config", "SQL"… Never put an application name here. Empty string if unknown.
- "project" = the application / service / project the file belongs to (e.g. "Message Hub", "Esign Client Project", "CourtManagement.API"). Empty string if the task does not say (do NOT guess). Always empty for MongoDB.
- "location" = the collection / section inside it (e.g. "Setup Configuration", "RabbitMQ"). Do not repeat the target or project here. Empty string if unknown.
- "value" = the FULL value exactly as written, including quotes and long strings. Never shorten it. Empty string if none given.
- "note" = the original sentence, max 200 chars.
- "source" = "description", "comment", or "attachment" (text that came from an ATTACHMENT section).
- "action" = add | update | remove | other.

PART 2 — SQL ("sqlScripts")
Work items often contain SQL: table schemas, stored procedures, functions, views, triggers, indexes, ALTER / INSERT / UPDATE / DELETE scripts, and queries.
- Copy every SQL block EXACTLY as written: every line, every column, every comment, original formatting. NEVER shorten, summarise, reformat, or replace anything with "…".
- A stored procedure / function / view / trigger must be returned COMPLETE, from CREATE/ALTER to its final END.
- A table schema must contain ALL columns and constraints.
- "kind" = table | stored_procedure | function | view | trigger | index | script | query.
- "name" = the object name if there is one (e.g. "dbo.usp_GetAbsences"), otherwise a short label.
- "source" = "description", "comment", or "attachment".
- Include a SELECT query only if the text presents it as part of the work (e.g. "Query used to get data:"). Skip prose that merely mentions a table name.

If a task has nothing for a part, return nothing for it. Return JSON only.`

/** The user message: every task's description and comments, labelled by id. */
export function buildTaskPayload(tasks: AiTaskInput[], maxCharsPerTask: number): string {
  return tasks
    .slice(0, 30)
    .map((t) => {
      const body = [
        `DESCRIPTION:\n${t.description ?? ""}`,
        ...(t.comments ?? []).map((c) =>
          c.author?.startsWith(ATTACHMENT_AUTHOR)
            ? `ATTACHMENT ${c.author.slice(ATTACHMENT_AUTHOR.length)}:\n${c.text ?? ""}`
            : `COMMENT by ${c.author ?? "?"} (${c.date ?? ""}):\n${c.text ?? ""}`,
        ),
      ]
        .join("\n\n")
        .slice(0, maxCharsPerTask)
      return `=== TASK ${t.id}: ${t.title} ===\n${body}`
    })
    .join("\n\n")
}

/** JSON Schema of the answer (standard form, for Ollama's `format`). */
export const KEY_CHANGES_JSON_SCHEMA = {
  type: "object",
  properties: {
    keyChanges: {
      type: "array",
      items: {
        type: "object",
        properties: {
          taskId: { type: "integer" },
          action: { type: "string", enum: ["add", "update", "remove", "other"] },
          target: { type: "string" },
          project: { type: "string" },
          location: { type: "string" },
          key: { type: "string" },
          value: { type: "string" },
          note: { type: "string" },
          source: { type: "string", enum: ["description", "comment", "attachment"] },
        },
        required: ["taskId", "action", "key"],
      },
    },
    sqlScripts: {
      type: "array",
      items: {
        type: "object",
        properties: {
          taskId: { type: "integer" },
          kind: {
            type: "string",
            enum: ["table", "stored_procedure", "function", "view", "trigger", "index", "script", "query"],
          },
          name: { type: "string" },
          sql: { type: "string" },
          source: { type: "string", enum: ["description", "comment", "attachment"] },
        },
        required: ["taskId", "kind", "sql"],
      },
    },
  },
  required: ["keyChanges", "sqlScripts"],
} as const

export interface ExtractedChange {
  taskId: number
  taskTitle: string
  action: "add" | "update" | "remove" | "other"
  target: string
  project: string
  location: string
  key: string
  value: string
  note: string
  source: "description" | "comment" | "attachment"
}

export interface ExtractedSql {
  taskId: number
  taskTitle: string
  kind: string
  name: string
  sql: string
  source: "description" | "comment" | "attachment"
}

/** Lower-case, without whitespace, quotes or backslashes — so formatting and JSON escaping don't matter when comparing. */
export const flatten = (s: unknown) =>
  String(s ?? "")
    .replace(/<[^>]*>/g, " ")
    .toLowerCase()
    .replace(/&quot;|&#39;|&apos;|&nbsp;/g, "")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/[\s"'`\\]/g, "")

/** Short words a model may fairly write for "enable" / "turn off" / a number without quoting the task. */
const PLAIN_VALUE = /^(true|false|yes|no|on|off|enabled?|disabled?|-?\d+(\.\d+)?)$/

/**
 * Does the task text really contain this key (its full name or its last
 * path segment, e.g. "EnableX" of "AppSettings:EnableX") and this value?
 */
export function isGrounded(flatTaskText: string, key: string, value: string): boolean {
  const segments = key.split(/[:.>/]/).map((s) => s.trim()).filter(Boolean)
  const last = flatten(segments[segments.length - 1] ?? key)
  if (!last || !(flatTaskText.includes(flatten(key)) || flatTaskText.includes(last))) return false
  const v = flatten(value)
  if (!v || PLAIN_VALUE.test(v) || flatTaskText.includes(v)) return true
  // A model may join several listed values ("A, B" / "A | B"): each part must be in the text.
  const parts = value.split(/[,;|]/).map(flatten).filter(Boolean)
  return parts.length > 1 && parts.every((p) => PLAIN_VALUE.test(p) || flatTaskText.includes(p))
}

const sourceOf = (v: unknown) => (v === "comment" || v === "attachment" ? v : "description")

/**
 * Turn the model's raw JSON text into clean results: drops anything for a
 * task that wasn't in the request and entries without a key / SQL, and
 * fills missing fields. Throws if the text isn't JSON.
 */
export function normalizeExtraction(
  rawText: string,
  tasks: AiTaskInput[],
): { changes: ExtractedChange[]; sql: ExtractedSql[] } {
  const parsed = JSON.parse(rawText.replace(/```json|```/g, "").trim()) as {
    keyChanges?: any[]
    sqlScripts?: any[]
  }
  const titles = new Map(tasks.map((t) => [t.id, t.title]))
  // One task can arrive split over several entries; join all of its text.
  const textById = new Map<number, string>()
  for (const t of tasks) {
    const text = [t.title, t.description, ...(t.comments ?? []).map((c) => c.text)].join(" ")
    textById.set(t.id, (textById.get(t.id) ?? "") + " " + flatten(text))
  }
  const changes = (parsed.keyChanges ?? [])
    .filter((c) => c && c.key && titles.has(Number(c.taskId)))
    .map((c) => {
      // Models sometimes glue the store onto the key ("MongoDB:X"); move it to target.
      let key = String(c.key).trim()
      let target = String(c.target ?? "")
      const prefix = key.match(/^(mongo(?:db)?|appsettings(?:\.json)?|web\.config|app\.config)\s*[:.]\s*/i)
      if (prefix) {
        key = key.slice(prefix[0].length)
        if (!target) target = /mongo/i.test(prefix[1]) ? "MongoDB" : /appsettings/i.test(prefix[1]) ? "appsettings.json" : prefix[1]
      }
      return { c, key, target }
    })
    // Drop empty keys and echoes where the "value" is just the key again
    // ("Recipient Address = Recipient Address") — small models invent those.
    .filter(({ c, key }) => key && String(c.value ?? "").trim().toLowerCase() !== key.toLowerCase())
    // Grounding: a model sometimes invents keys or values that the task never
    // mentions. Keep a key only if its name, and its value, really occur in
    // the task's own text (description, comments, attached text files).
    .filter(({ c, key }) => isGrounded(textById.get(Number(c.taskId)) ?? "", key, String(c.value ?? "")))
    .map(({ c, key, target }) => ({
      taskId: Number(c.taskId),
      taskTitle: titles.get(Number(c.taskId)) ?? "",
      action: (["add", "update", "remove"].includes(c.action) ? c.action : "other") as ExtractedChange["action"],
      target,
      project: c.project ?? "",
      location: c.location ?? "",
      key,
      value: c.value ?? "",
      note: c.note ?? "",
      source: sourceOf(c.source) as ExtractedChange["source"],
    }))
  const sql = (parsed.sqlScripts ?? [])
    .filter((c) => c && typeof c.sql === "string" && c.sql.trim() && titles.has(Number(c.taskId)))
    .map((c) => ({
      taskId: Number(c.taskId),
      taskTitle: titles.get(Number(c.taskId)) ?? "",
      kind: c.kind ?? "script",
      name: c.name ?? "",
      sql: c.sql,
      source: sourceOf(c.source) as ExtractedSql["source"],
    }))
  return { changes, sql }
}
