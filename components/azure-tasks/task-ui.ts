/**
 * Small presentation helpers shared by the Azure Tasks list and the task
 * detail panel: state / type / priority colours, people initials, date
 * formatting and the task deep link. UI only — nothing here touches the
 * export pack.
 */

import {
  Bug,
  BookOpen,
  CheckSquare,
  Crown,
  FileQuestion,
  Layers,
  ListTodo,
  type LucideIcon,
} from "lucide-react"

export type StateTone = "done" | "active" | "new" | "blocked" | "other"

export function stateTone(state: string): StateTone {
  const s = state.toLowerCase()
  if (["done", "closed", "resolved", "completed", "removed"].includes(s)) return "done"
  if (["active", "in progress", "committed", "doing", "ready for qa", "qa", "testing", "in review"].includes(s)) return "active"
  if (["new", "to do", "proposed", "approved", "open"].includes(s)) return "new"
  if (["blocked", "impediment", "on hold"].includes(s)) return "blocked"
  return "other"
}

/** Pill classes + a dot colour for a work-item state. */
export const STATE_STYLE: Record<StateTone, { chip: string; dot: string }> = {
  done: { chip: "bg-emerald-50 text-emerald-700 ring-emerald-200", dot: "bg-emerald-500" },
  active: { chip: "bg-blue-50 text-blue-700 ring-blue-200", dot: "bg-blue-500" },
  new: { chip: "bg-slate-50 text-slate-700 ring-slate-200", dot: "bg-slate-400" },
  blocked: { chip: "bg-red-50 text-red-700 ring-red-200", dot: "bg-red-500" },
  other: { chip: "bg-violet-50 text-violet-700 ring-violet-200", dot: "bg-violet-500" },
}

export function isOpenState(state: string): boolean {
  return stateTone(state) !== "done"
}

/** Icon + colours per work-item type (Bug, Task, User Story…). */
export function typeMeta(type: string): { icon: LucideIcon; tint: string; chip: string } {
  const t = type.toLowerCase()
  if (t.includes("bug")) return { icon: Bug, tint: "text-red-600 bg-red-50 ring-red-100", chip: "text-red-700" }
  if (t.includes("story") || t.includes("backlog") || t.includes("requirement"))
    return { icon: BookOpen, tint: "text-sky-600 bg-sky-50 ring-sky-100", chip: "text-sky-700" }
  if (t.includes("feature")) return { icon: Layers, tint: "text-violet-600 bg-violet-50 ring-violet-100", chip: "text-violet-700" }
  if (t.includes("epic")) return { icon: Crown, tint: "text-orange-600 bg-orange-50 ring-orange-100", chip: "text-orange-700" }
  if (t.includes("task")) return { icon: CheckSquare, tint: "text-amber-600 bg-amber-50 ring-amber-100", chip: "text-amber-700" }
  if (t.includes("issue") || t.includes("impediment"))
    return { icon: FileQuestion, tint: "text-pink-600 bg-pink-50 ring-pink-100", chip: "text-pink-700" }
  return { icon: ListTodo, tint: "text-slate-600 bg-slate-50 ring-slate-100", chip: "text-slate-700" }
}

export function priorityStyle(priority: number | null): string {
  if (priority == null) return "bg-gray-50 text-gray-500 ring-gray-200"
  if (priority <= 1) return "bg-red-50 text-red-700 ring-red-200"
  if (priority === 2) return "bg-amber-50 text-amber-700 ring-amber-200"
  return "bg-gray-50 text-gray-600 ring-gray-200"
}

/** First two initials of a display name, for avatar circles. */
export function initials(name: string | null | undefined): string {
  const parts = (name ?? "").trim().split(/\s+/).filter(Boolean)
  if (parts.length === 0) return "?"
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase()
  return (parts[0][0] + parts[parts.length - 1][0]).toUpperCase()
}

const AVATAR_PALETTE = [
  "bg-blue-100 text-blue-700",
  "bg-emerald-100 text-emerald-700",
  "bg-amber-100 text-amber-700",
  "bg-rose-100 text-rose-700",
  "bg-violet-100 text-violet-700",
  "bg-indigo-100 text-indigo-700",
  "bg-teal-100 text-teal-700",
  "bg-fuchsia-100 text-fuchsia-700",
]

/** Same name → same colour. */
export function avatarColor(name: string | null | undefined): string {
  const s = name ?? ""
  let hash = 0
  for (let i = 0; i < s.length; i++) hash = (hash * 31 + s.charCodeAt(i)) >>> 0
  return AVATAR_PALETTE[hash % AVATAR_PALETTE.length]
}

export function formatDate(iso: string | null | undefined): string {
  if (!iso) return "—"
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return "—"
  return d.toLocaleDateString(undefined, { year: "numeric", month: "short", day: "numeric" })
}

export function formatDateTime(iso: string | null | undefined): string {
  if (!iso) return "—"
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return "—"
  return d.toLocaleString(undefined, {
    year: "numeric",
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  })
}

export function formatRelative(iso: string | null | undefined): string {
  if (!iso) return "—"
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return "—"
  const diffMs = d.getTime() - Date.now()
  const absSec = Math.round(Math.abs(diffMs) / 1000)
  const rtf = new Intl.RelativeTimeFormat("en", { numeric: "auto" })
  if (absSec < 60) return rtf.format(Math.round(diffMs / 1000), "second")
  if (absSec < 3600) return rtf.format(Math.round(diffMs / 60_000), "minute")
  if (absSec < 86_400) return rtf.format(Math.round(diffMs / 3_600_000), "hour")
  if (absSec < 604_800) return rtf.format(Math.round(diffMs / 86_400_000), "day")
  if (absSec < 2_629_800) return rtf.format(Math.round(diffMs / 604_800_000), "week")
  if (absSec < 31_557_600) return rtf.format(Math.round(diffMs / 2_629_800_000), "month")
  return rtf.format(Math.round(diffMs / 31_557_600_000), "year")
}

/** "Overdue 3d" / "Due today" / "Due in 5d" for open items, else null. */
export function dueLabel(targetIso: string | null | undefined, state: string): { text: string; overdue: boolean } | null {
  if (!targetIso || !isOpenState(state)) return null
  const target = new Date(targetIso)
  if (Number.isNaN(target.getTime())) return null
  const today = new Date()
  today.setHours(0, 0, 0, 0)
  target.setHours(0, 0, 0, 0)
  const diff = Math.round((target.getTime() - today.getTime()) / 86_400_000)
  if (diff < 0) return { text: `Overdue ${Math.abs(diff)}d`, overdue: true }
  if (diff === 0) return { text: "Due today", overdue: true }
  if (diff <= 14) return { text: `Due in ${diff}d`, overdue: false }
  return null
}

/** `Project\Team\Sprint 23` → `Team\Sprint 23`. */
export function iterationShort(path: string): string {
  const parts = path.split("\\").filter(Boolean)
  if (parts.length <= 1) return path
  return parts.slice(-2).join("\\")
}

/** Link that reopens this screen with the task's detail panel open. */
export function taskDeepLink(id: number): string {
  if (typeof window === "undefined") return `/azure-tasks?task=${id}`
  const url = new URL(window.location.href)
  url.searchParams.set("task", String(id))
  return url.toString()
}

export function humanFileSize(bytes: number | null | undefined): string {
  if (bytes == null) return ""
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}

export function fileKind(name: string): "image" | "pdf" | "sheet" | "doc" | "archive" | "video" | "audio" | "text" | "code" | "other" {
  const ext = name.split(".").pop()?.toLowerCase() ?? ""
  if (["png", "jpg", "jpeg", "gif", "webp", "svg", "bmp"].includes(ext)) return "image"
  if (ext === "pdf") return "pdf"
  if (["xls", "xlsx", "csv"].includes(ext)) return "sheet"
  if (["doc", "docx", "rtf"].includes(ext)) return "doc"
  if (["zip", "7z", "rar", "tar", "gz"].includes(ext)) return "archive"
  if (["mp4", "mov", "avi", "mkv", "webm"].includes(ext)) return "video"
  if (["mp3", "wav", "ogg"].includes(ext)) return "audio"
  if (["txt", "log", "md"].includes(ext)) return "text"
  if (["json", "xml", "yml", "yaml", "sql", "config", "js", "ts", "cs", "html", "css"].includes(ext)) return "code"
  return "other"
}

/** Copy text; resolves false when the clipboard is not available. */
export async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text)
    return true
  } catch {
    try {
      const ta = document.createElement("textarea")
      ta.value = text
      ta.style.position = "fixed"
      ta.style.opacity = "0"
      document.body.appendChild(ta)
      ta.select()
      const ok = document.execCommand("copy")
      ta.remove()
      return ok
    } catch {
      return false
    }
  }
}
