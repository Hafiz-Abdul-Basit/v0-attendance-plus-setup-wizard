"use client"

/**
 * AzureTaskDetail — the tabbed body of the task detail panel.
 *
 *   Overview     people, dates timeline, classification, tags, QA status,
 *                quick tiles that jump to the other tabs
 *   Description  rendered nicely (paragraphs, lists, code-like blocks with
 *                copy, links), find-in-text highlight, raw view, copy all
 *   Comments     timeline (AzureTaskCommentsSection)
 *   Attachments  image thumbnails + lightbox, open / download
 *   Keys & SQL   config keys and SQL found in the description and comments
 *                by the same local rules the export pack falls back to —
 *                shown with copy buttons. Read-only: the export pack does
 *                its own extraction and is not affected by this view.
 */

import * as React from "react"
import {
  AlertTriangle,
  CalendarRange,
  Check,
  ChevronLeft,
  ChevronRight,
  Code2,
  Copy,
  Database,
  Download,
  ExternalLink,
  Eye,
  FileText,
  GitBranch,
  ImageIcon,
  KeyRound,
  Loader2,
  MapPin,
  MessageSquare,
  Paperclip,
  Search,
  ShieldCheck,
  ShieldX,
  Tag,
  X,
} from "lucide-react"
import { toast } from "sonner"

import { cn } from "@/lib/utils"
import { useAzureTaskComments } from "@/hooks/use-azure-tasks"
import { AzureTaskCommentsSection } from "./AzureTaskCommentsSection"
import { localExtract } from "./local-extract"
import { findJsonKeys, type JsonKey } from "./task-keys"
import {
  avatarColor,
  copyText,
  dueLabel,
  fileKind,
  formatDate,
  formatDateTime,
  formatRelative,
  initials,
  priorityStyle,
} from "./task-ui"
import type { AzureWorkItem } from "./types"

export type DetailTab = "overview" | "description" | "comments" | "attachments" | "keys"

export const DETAIL_TABS: DetailTab[] = ["overview", "description", "comments", "attachments", "keys"]

interface Props {
  /** Full (relations-expanded) task, or the list copy while that loads. */
  task: AzureWorkItem
  /** False while only the list copy is available. */
  isDetailLoaded: boolean
  isDetailLoading: boolean
  isDetailError: boolean
  onRetry: () => void
  /** True / false = in / not in the QA sheet; undefined = sheet not loaded. */
  inQa: boolean | undefined
  tab: DetailTab
  onTabChange: (tab: DetailTab) => void
}

export function AzureTaskDetail({
  task,
  isDetailLoaded,
  isDetailLoading,
  isDetailError,
  onRetry,
  inQa,
  tab,
  onTabChange,
}: Props) {
  const commentsState = useAzureTaskComments(task.id)
  const attachments = task.attachments ?? []
  const attachmentCount = attachments.length || task.attachmentCount || 0

  // Keys & SQL found in the task text (description + comments).
  const found = React.useMemo(() => {
    if (!isDetailLoaded) return null
    try {
      const base = localExtract([
        {
          id: task.id,
          title: task.title,
          description: task.description ?? undefined,
          comments: commentsState.comments.map((c) => ({ text: c.text, author: c.createdBy?.displayName })),
        },
      ])
      // Plus JSON-style "Key": value lines the rules above don't catch.
      let json: JsonKey[] = []
      try {
        const known = new Set(base.changes.map((c) => c.key.toLowerCase()))
        json = findJsonKeys(
          task.description,
          commentsState.comments.filter((c) => !c.isDeleted).map((c) => ({ text: c.text, date: c.createdDate })),
        ).filter((k) => !known.has(k.key.toLowerCase()))
      } catch {
        /* preview only */
      }
      return { ...base, json }
    } catch {
      return { changes: [], sql: [], json: [] as JsonKey[] }
    }
  }, [isDetailLoaded, task.id, task.title, task.description, commentsState.comments])
  const keyTotal = found ? found.changes.length + found.json.length : null
  const foundCount = found ? found.changes.length + found.json.length + found.sql.length : null

  const tabs: Array<{ id: DetailTab; label: string; icon: React.ComponentType<{ className?: string }>; count?: number | null }> = [
    { id: "overview", label: "Overview", icon: Eye },
    { id: "description", label: "Description", icon: FileText },
    { id: "comments", label: "Comments", icon: MessageSquare, count: commentsState.isLoading ? null : commentsState.total },
    { id: "attachments", label: "Files", icon: Paperclip, count: attachmentCount },
    { id: "keys", label: "Keys & SQL", icon: KeyRound, count: foundCount },
  ]

  return (
    <div className="flex flex-col min-h-full">
      <div
        role="tablist"
        aria-label="Task details"
        className="sticky top-0 z-10 flex items-center gap-1 overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden border-b border-gray-200 bg-white/95 px-3 backdrop-blur supports-[backdrop-filter]:bg-white/80"
      >
        {tabs.map((t, i) => {
          const active = t.id === tab
          const Icon = t.icon
          return (
            <button
              key={t.id}
              type="button"
              role="tab"
              aria-selected={active}
              title={`${t.label} (${i + 1})`}
              onClick={() => onTabChange(t.id)}
              className={cn(
                "relative inline-flex shrink-0 items-center gap-1.5 px-2.5 py-2.5 text-xs font-semibold transition-colors",
                active ? "text-blue-700" : "text-gray-500 hover:text-gray-900",
              )}
            >
              <Icon className="h-3.5 w-3.5" />
              {t.label}
              {t.count != null && t.count > 0 ? (
                <span
                  className={cn(
                    "rounded-full px-1.5 py-px text-[10px] tabular-nums",
                    active ? "bg-blue-100 text-blue-700" : "bg-gray-100 text-gray-600",
                  )}
                >
                  {t.count}
                </span>
              ) : null}
              <span
                className={cn(
                  "absolute inset-x-1.5 -bottom-px h-0.5 rounded-full transition-all",
                  active ? "bg-blue-600 opacity-100" : "bg-transparent opacity-0",
                )}
              />
            </button>
          )
        })}
      </div>

      {isDetailError && !isDetailLoaded ? (
        <div className="mx-5 mt-4 flex items-center gap-2 rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-800">
          <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
          Could not load the full work item (description, files).
          <button type="button" onClick={onRetry} className="ml-auto font-semibold text-blue-700 hover:text-blue-900">
            Retry
          </button>
        </div>
      ) : null}

      <div key={tab} className="flex-1 px-5 py-4 animate-in fade-in-0 slide-in-from-bottom-1 duration-200">
        {tab === "overview" ? (
          <OverviewTab
            task={task}
            inQa={inQa}
            isDetailLoaded={isDetailLoaded}
            commentCount={commentsState.isLoading ? null : commentsState.total}
            attachmentCount={attachmentCount}
            keyCount={keyTotal}
            sqlCount={found?.sql.length ?? null}
            onTabChange={onTabChange}
          />
        ) : tab === "description" ? (
          isDetailLoaded ? <DescriptionTab text={task.description} /> : <LoadingBlock busy={isDetailLoading} />
        ) : tab === "comments" ? (
          <AzureTaskCommentsSection workItemId={task.id} variant="timeline" />
        ) : tab === "attachments" ? (
          isDetailLoaded ? <AttachmentsTab task={task} /> : <LoadingBlock busy={isDetailLoading} />
        ) : isDetailLoaded && found ? (
          <KeysTab found={found} commentsLoading={commentsState.isLoading} />
        ) : (
          <LoadingBlock busy={isDetailLoading} />
        )}
      </div>
    </div>
  )
}

function LoadingBlock({ busy }: { busy: boolean }) {
  return (
    <div className="space-y-3">
      {busy ? (
        <div className="flex items-center gap-2 text-xs text-gray-500">
          <Loader2 className="h-3.5 w-3.5 animate-spin" /> Loading work item…
        </div>
      ) : null}
      {[90, 75, 82, 60].map((w, i) => (
        <div key={i} className="h-3 animate-pulse rounded bg-gray-100" style={{ width: `${w}%` }} />
      ))}
    </div>
  )
}

// ---------------------------------------------------------------- Overview

function SectionLabel({ icon: Icon, children }: { icon?: React.ComponentType<{ className?: string }>; children: React.ReactNode }) {
  return (
    <div className="mb-2 flex items-center gap-1.5 text-[10px] font-semibold uppercase tracking-wider text-gray-500">
      {Icon ? <Icon className="h-3 w-3" /> : null}
      {children}
    </div>
  )
}

function Person({ label, name, sub }: { label: string; name: string | null | undefined; sub?: string }) {
  return (
    <div className="flex min-w-0 items-center gap-2.5">
      <div
        className={cn(
          "flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-[11px] font-bold",
          name ? avatarColor(name) : "bg-gray-100 text-gray-400",
        )}
        aria-hidden
      >
        {name ? initials(name) : "–"}
      </div>
      <div className="min-w-0">
        <div className="text-[10px] font-medium uppercase tracking-wider text-gray-500">{label}</div>
        <div className={cn("truncate text-sm", name ? "font-medium text-gray-900" : "text-gray-400")}>{name ?? "Unassigned"}</div>
        {sub ? <div className="text-[11px] text-gray-500">{sub}</div> : null}
      </div>
    </div>
  )
}

function OverviewTab({
  task,
  inQa,
  isDetailLoaded,
  commentCount,
  attachmentCount,
  keyCount,
  sqlCount,
  onTabChange,
}: {
  task: AzureWorkItem
  inQa: boolean | undefined
  isDetailLoaded: boolean
  commentCount: number | null
  attachmentCount: number
  keyCount: number | null
  sqlCount: number | null
  onTabChange: (t: DetailTab) => void
}) {
  const due = dueLabel(task.targetDate, task.state)
  const excerpt = (task.description ?? "").trim()

  // Progress from start (or created) to target.
  const progress = React.useMemo(() => {
    const startIso = task.startDate ?? task.createdDate
    if (!startIso || !task.targetDate) return null
    const s = new Date(startIso).getTime()
    const e = new Date(task.targetDate).getTime()
    if (!(e > s)) return null
    return Math.min(100, Math.max(0, ((Date.now() - s) / (e - s)) * 100))
  }, [task.startDate, task.createdDate, task.targetDate])

  const tiles: Array<{ label: string; value: number | null; icon: React.ComponentType<{ className?: string }>; tab: DetailTab; tone: string }> = [
    { label: "Comments", value: commentCount, icon: MessageSquare, tab: "comments", tone: "text-blue-600 bg-blue-50" },
    { label: "Files", value: attachmentCount, icon: Paperclip, tab: "attachments", tone: "text-violet-600 bg-violet-50" },
    { label: "Keys", value: keyCount, icon: KeyRound, tab: "keys", tone: "text-amber-600 bg-amber-50" },
    { label: "SQL", value: sqlCount, icon: Database, tab: "keys", tone: "text-emerald-600 bg-emerald-50" },
  ]

  return (
    <div className="space-y-5">
      {/* QA status */}
      {inQa !== undefined ? (
        <div
          className={cn(
            "flex items-start gap-3 rounded-xl border px-3.5 py-3",
            inQa ? "border-emerald-200 bg-emerald-50/70" : "border-amber-200 bg-amber-50/70",
          )}
        >
          {inQa ? (
            <ShieldCheck className="mt-0.5 h-5 w-5 shrink-0 text-emerald-600" />
          ) : (
            <ShieldX className="mt-0.5 h-5 w-5 shrink-0 text-amber-600" />
          )}
          <div className="text-xs">
            <div className={cn("font-semibold", inQa ? "text-emerald-800" : "text-amber-800")}>
              {inQa ? "In the QA sheet" : "Not in the QA sheet"}
            </div>
            <div className={inQa ? "text-emerald-700" : "text-amber-700"}>
              {inQa
                ? "This task is included when you build an export pack."
                : "Export packs leave this task out until QA adds it to the Att Plus sheet."}
            </div>
          </div>
        </div>
      ) : null}

      {/* Quick tiles */}
      <div className="grid grid-cols-4 gap-2">
        {tiles.map((t) => {
          const Icon = t.icon
          return (
            <button
              key={t.label}
              type="button"
              onClick={() => onTabChange(t.tab)}
              className="group rounded-xl border border-gray-200 bg-white px-2.5 py-2 text-left transition-all hover:-translate-y-0.5 hover:border-blue-300 hover:shadow-sm"
            >
              <div className={cn("mb-1.5 inline-flex h-6 w-6 items-center justify-center rounded-md", t.tone)}>
                <Icon className="h-3.5 w-3.5" />
              </div>
              <div className="text-lg font-bold leading-none tabular-nums text-gray-900">
                {t.value == null ? <span className="inline-block h-4 w-5 animate-pulse rounded bg-gray-100" /> : t.value}
              </div>
              <div className="mt-0.5 text-[10px] font-medium uppercase tracking-wider text-gray-500 group-hover:text-blue-700">
                {t.label}
              </div>
            </button>
          )
        })}
      </div>

      {/* Description excerpt */}
      <div>
        <SectionLabel icon={FileText}>Description</SectionLabel>
        {!isDetailLoaded ? (
          <LoadingBlock busy={false} />
        ) : excerpt ? (
          <button
            type="button"
            onClick={() => onTabChange("description")}
            className="group block w-full rounded-xl border border-gray-200 bg-gray-50/60 px-3.5 py-3 text-left transition-colors hover:border-blue-300 hover:bg-blue-50/40"
          >
            <p className="line-clamp-5 whitespace-pre-wrap break-words text-[13px] leading-relaxed text-gray-700">{excerpt}</p>
            <span className="mt-2 inline-flex items-center gap-1 text-xs font-semibold text-blue-700">
              Read full description <ChevronRight className="h-3 w-3 transition-transform group-hover:translate-x-0.5" />
            </span>
          </button>
        ) : (
          <div className="text-xs italic text-gray-400">No description provided.</div>
        )}
      </div>

      {/* People */}
      <div>
        <SectionLabel>People</SectionLabel>
        <div className="grid grid-cols-1 gap-3 rounded-xl border border-gray-200 p-3.5 sm:grid-cols-2">
          <Person label="Assigned to" name={task.assignedTo?.displayName} />
          <Person label="Created by" name={task.createdBy?.displayName ?? null} sub={formatRelative(task.createdDate)} />
          {task.changedBy?.displayName ? (
            <Person label="Last changed by" name={task.changedBy.displayName} sub={formatRelative(task.changedDate)} />
          ) : null}
        </div>
      </div>

      {/* Dates */}
      <div>
        <SectionLabel icon={CalendarRange}>Timeline</SectionLabel>
        <div className="rounded-xl border border-gray-200 p-3.5">
          <ol className="relative space-y-3 border-l border-gray-200 pl-4">
            <TimelineDot label="Created" value={formatDateTime(task.createdDate)} tone="bg-slate-400" />
            {task.startDate ? <TimelineDot label="Start" value={formatDate(task.startDate)} tone="bg-blue-500" /> : null}
            {task.targetDate ? (
              <TimelineDot
                label="Target"
                value={formatDate(task.targetDate)}
                tone={due?.overdue ? "bg-red-500" : "bg-amber-500"}
                badge={due ? <span className={cn("text-[10px] font-semibold uppercase tracking-wider", due.overdue ? "text-red-600" : "text-amber-600")}>{due.text}</span> : null}
              />
            ) : null}
            <TimelineDot
              label="Last changed"
              value={`${formatDateTime(task.changedDate)} · ${formatRelative(task.changedDate)}`}
              tone="bg-emerald-500"
            />
          </ol>
          {progress != null ? (
            <div className="mt-3.5">
              <div className="mb-1 flex justify-between text-[10px] font-medium uppercase tracking-wider text-gray-500">
                <span>Time used</span>
                <span className="tabular-nums">{Math.round(progress)}%</span>
              </div>
              <div className="h-1.5 overflow-hidden rounded-full bg-gray-100">
                <div
                  className={cn("h-full rounded-full transition-all duration-500", progress >= 100 ? "bg-red-500" : progress > 75 ? "bg-amber-500" : "bg-blue-500")}
                  style={{ width: `${progress}%` }}
                />
              </div>
            </div>
          ) : null}
        </div>
      </div>

      {/* Classification */}
      <div>
        <SectionLabel>Details</SectionLabel>
        <dl className="grid grid-cols-2 gap-x-4 gap-y-3 rounded-xl border border-gray-200 p-3.5 text-xs">
          <Field label="Type" value={task.type} />
          <Field
            label="Priority"
            value={
              task.priority != null ? (
                <span className={cn("rounded-full px-2 py-0.5 text-[10px] font-bold ring-1", priorityStyle(task.priority))}>P{task.priority}</span>
              ) : (
                "—"
              )
            }
          />
          <Field label="State" value={task.state} />
          <Field label="Reason" value={task.reason ?? "—"} />
          <Field label="Revision" value={`rev ${task.rev}`} />
          <Field label="Files" value={String(attachmentCount)} />
          <Field wide icon={GitBranch} label="Iteration" value={task.iterationPath ?? "—"} />
          {task.areaPath ? <Field wide icon={MapPin} label="Area" value={task.areaPath} /> : null}
        </dl>
      </div>

      {/* Tags */}
      {task.tags.length > 0 ? (
        <div>
          <SectionLabel icon={Tag}>Tags</SectionLabel>
          <div className="flex flex-wrap gap-1.5">
            {task.tags.map((t) => (
              <span key={t} className="rounded-full bg-blue-50 px-2.5 py-0.5 text-xs font-medium text-blue-700 ring-1 ring-blue-100">
                {t}
              </span>
            ))}
          </div>
        </div>
      ) : null}
    </div>
  )
}

function TimelineDot({ label, value, tone, badge }: { label: string; value: string; tone: string; badge?: React.ReactNode }) {
  return (
    <li className="relative">
      <span className={cn("absolute -left-[21px] top-1 h-2.5 w-2.5 rounded-full ring-4 ring-white", tone)} />
      <div className="flex items-center gap-2 text-[10px] font-medium uppercase tracking-wider text-gray-500">
        {label} {badge}
      </div>
      <div className="text-xs text-gray-800">{value}</div>
    </li>
  )
}

function Field({
  label,
  value,
  wide,
  icon: Icon,
}: {
  label: string
  value: React.ReactNode
  wide?: boolean
  icon?: React.ComponentType<{ className?: string }>
}) {
  return (
    <div className={cn("min-w-0", wide && "col-span-2")}>
      <dt className="flex items-center gap-1 text-[10px] font-medium uppercase tracking-wider text-gray-500">
        {Icon ? <Icon className="h-3 w-3" /> : null}
        {label}
      </dt>
      <dd className="mt-0.5 break-words text-gray-800">{value}</dd>
    </div>
  )
}

// ------------------------------------------------------------- Description

const URL_RE = /(https?:\/\/[^\s<>"')\]]+)/g
const CODE_START =
  /^\s*(select|update|insert|delete|create|alter|drop|exec|execute|declare|begin|if\s+(not\s+)?exists|use\s+\[|go\s*$|with\s+\w+\s+as|db\.|<\??[a-z]|\{|\[\s*\{|"[\w.-]+"\s*:)/i

type Block = { kind: "p"; text: string } | { kind: "list"; items: string[] } | { kind: "code"; text: string }

function toBlocks(text: string): Block[] {
  const blocks: Block[] = []
  for (const chunk of text.replace(/\r\n/g, "\n").split(/\n\s*\n/)) {
    const raw = chunk.replace(/^\n+|\n+$/g, "")
    if (!raw.trim()) continue
    const lines = raw.split("\n")
    const codeLines = lines.filter((l) => CODE_START.test(l) || /;\s*$/.test(l) || /^\s{2,}\S/.test(l)).length
    if (codeLines >= Math.max(1, Math.ceil(lines.length / 2)) && CODE_START.test(lines[0])) {
      blocks.push({ kind: "code", text: raw })
      continue
    }
    // Split into runs of list lines ("- x", "* x", "1. x") and plain lines.
    const LIST = /^\s*([-*•]|\d+[.)])\s+/
    let run: string[] = []
    let runIsList = false
    const flush = () => {
      if (run.length === 0) return
      if (runIsList) blocks.push({ kind: "list", items: run.map((l) => l.replace(LIST, "")) })
      else blocks.push({ kind: "p", text: run.join("\n") })
      run = []
    }
    for (const line of lines) {
      const isList = LIST.test(line)
      if (run.length > 0 && isList !== runIsList) flush()
      runIsList = isList
      run.push(line)
    }
    flush()
  }
  return blocks
}

/** Linkify URLs and highlight `needle` (case-insensitive). */
function RichText({ text, needle }: { text: string; needle: string }) {
  const parts = text.split(URL_RE)
  return (
    <>
      {parts.map((part, i) =>
        i % 2 === 1 ? (
          <a key={i} href={part} target="_blank" rel="noopener noreferrer" className="break-all text-blue-700 underline decoration-blue-300 underline-offset-2 hover:decoration-blue-700">
            <Highlight text={part} needle={needle} />
          </a>
        ) : (
          <Highlight key={i} text={part} needle={needle} />
        ),
      )}
    </>
  )
}

function Highlight({ text, needle }: { text: string; needle: string }) {
  if (!needle) return <>{text}</>
  const esc = needle.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
  const parts = text.split(new RegExp(`(${esc})`, "gi"))
  return (
    <>
      {parts.map((p, i) =>
        i % 2 === 1 ? (
          <mark key={i} className="rounded bg-yellow-200 px-0.5 text-gray-900">
            {p}
          </mark>
        ) : (
          <React.Fragment key={i}>{p}</React.Fragment>
        ),
      )}
    </>
  )
}

export function CopyButton({ text, label, className }: { text: string; label?: string; className?: string }) {
  const [done, setDone] = React.useState(false)
  return (
    <button
      type="button"
      onClick={async (e) => {
        e.stopPropagation()
        if (await copyText(text)) {
          setDone(true)
          setTimeout(() => setDone(false), 1400)
        } else toast.error("Could not copy")
      }}
      title={label ?? "Copy"}
      aria-label={label ?? "Copy"}
      className={cn(
        "inline-flex items-center gap-1 rounded-md px-1.5 py-1 text-[11px] font-medium transition-colors",
        done ? "text-emerald-700" : "text-gray-500 hover:bg-gray-100 hover:text-gray-900",
        className,
      )}
    >
      {done ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
      {label ? <span>{done ? "Copied" : label}</span> : null}
    </button>
  )
}

function DescriptionTab({ text }: { text: string | null }) {
  const [needle, setNeedle] = React.useState("")
  const [raw, setRaw] = React.useState(false)
  const blocks = React.useMemo(() => toBlocks(text ?? ""), [text])
  const matchCount = React.useMemo(() => {
    if (!needle || !text) return 0
    const esc = needle.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
    return (text.match(new RegExp(esc, "gi")) ?? []).length
  }, [needle, text])

  if (!text?.trim()) {
    return (
      <div className="flex flex-col items-center gap-2 py-10 text-center text-sm text-gray-400">
        <FileText className="h-8 w-8 text-gray-300" />
        No description provided.
      </div>
    )
  }

  return (
    <div className="space-y-3">
      <div className="flex items-center gap-2">
        <div className="flex h-8 flex-1 items-center gap-1.5 rounded-lg border border-gray-200 bg-white px-2 focus-within:border-blue-400 focus-within:ring-2 focus-within:ring-blue-100">
          <Search className="h-3.5 w-3.5 text-gray-400" />
          <input
            value={needle}
            onChange={(e) => setNeedle(e.target.value)}
            placeholder="Find in description…"
            className="min-w-0 flex-1 bg-transparent text-xs outline-none placeholder:text-gray-400"
          />
          {needle ? (
            <>
              <span className="text-[10px] tabular-nums text-gray-500">{matchCount} found</span>
              <button type="button" onClick={() => setNeedle("")} className="text-gray-400 hover:text-gray-700" aria-label="Clear">
                <X className="h-3 w-3" />
              </button>
            </>
          ) : null}
        </div>
        <div className="flex rounded-lg border border-gray-200 p-0.5 text-[11px] font-medium">
          <button
            type="button"
            onClick={() => setRaw(false)}
            className={cn("rounded-md px-2 py-1", !raw ? "bg-gray-900 text-white" : "text-gray-500 hover:text-gray-900")}
          >
            Formatted
          </button>
          <button
            type="button"
            onClick={() => setRaw(true)}
            className={cn("rounded-md px-2 py-1", raw ? "bg-gray-900 text-white" : "text-gray-500 hover:text-gray-900")}
          >
            Raw
          </button>
        </div>
        <CopyButton text={text} label="Copy" className="border border-gray-200" />
      </div>

      {raw ? (
        <pre className="whitespace-pre-wrap break-words rounded-xl border border-gray-200 bg-gray-50 p-3.5 font-mono text-xs leading-relaxed text-gray-800">
          <Highlight text={text} needle={needle} />
        </pre>
      ) : (
        <article className="space-y-3 text-[13.5px] leading-relaxed text-gray-800">
          {blocks.map((b, i) =>
            b.kind === "code" ? (
              <div key={i} className="group relative">
                <pre className="overflow-x-auto rounded-xl border border-slate-800 bg-slate-900 p-3.5 pr-10 font-mono text-xs leading-relaxed text-slate-100">
                  <Highlight text={b.text} needle={needle} />
                </pre>
                <CopyButton
                  text={b.text}
                  className="absolute right-1.5 top-1.5 text-slate-400 opacity-0 transition-opacity hover:bg-slate-700 hover:text-white group-hover:opacity-100"
                />
              </div>
            ) : b.kind === "list" ? (
              <ul key={i} className="list-disc space-y-1 pl-5 marker:text-blue-400">
                {b.items.map((it, j) => (
                  <li key={j} className="break-words">
                    <RichText text={it} needle={needle} />
                  </li>
                ))}
              </ul>
            ) : (
              <p key={i} className="whitespace-pre-wrap break-words">
                <RichText text={b.text} needle={needle} />
              </p>
            ),
          )}
        </article>
      )}
    </div>
  )
}

// ------------------------------------------------------------- Attachments

function AttachmentsTab({ task }: { task: AzureWorkItem }) {
  const attachments = task.attachments ?? []
  const [lightbox, setLightbox] = React.useState<number | null>(null)
  const images = attachments.filter((a) => fileKind(a.name) === "image")
  const others = attachments.filter((a) => fileKind(a.name) !== "image")
  const urlFor = (id: string) => `/api/azure-tasks/${task.id}/attachments/${id}`
  const [selected, setSelected] = React.useState<Set<string>>(() => new Set())
  const [zipping, setZipping] = React.useState<{ done: number; total: number } | null>(null)
  // A different task → start with nothing selected.
  React.useEffect(() => setSelected(new Set()), [task.id])
  const allSelected = attachments.length > 0 && selected.size === attachments.length
  const toggle = (id: string) =>
    setSelected((prev) => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  const toggleAll = () => setSelected(allSelected ? new Set() : new Set(attachments.map((a) => a.id)))

  /** One file → plain download; several → one zip built in the browser. */
  const downloadSelected = async () => {
    const picks = attachments.filter((a) => selected.has(a.id))
    if (picks.length === 0 || zipping) return
    const saveBlob = (blob: Blob, name: string) => {
      const href = URL.createObjectURL(blob)
      const link = document.createElement("a")
      link.href = href
      link.download = name
      document.body.appendChild(link)
      link.click()
      link.remove()
      setTimeout(() => URL.revokeObjectURL(href), 10_000)
    }
    if (picks.length === 1) {
      const link = document.createElement("a")
      link.href = `${urlFor(picks[0].id)}?download=1`
      link.download = picks[0].name
      document.body.appendChild(link)
      link.click()
      link.remove()
      return
    }
    setZipping({ done: 0, total: picks.length })
    try {
      const { default: JSZip } = await import("jszip")
      const zip = new JSZip()
      const used = new Set<string>()
      const failed: string[] = []
      let done = 0
      await Promise.all(
        picks.map(async (a) => {
          try {
            const res = await fetch(`${urlFor(a.id)}?download=1`)
            if (!res.ok) throw new Error(String(res.status))
            const data = await res.arrayBuffer()
            // Same file name twice → "name (2).ext".
            const base = a.name.replace(/[\\/:*?"<>|]/g, "_")
            let name = base
            for (let n = 2; used.has(name.toLowerCase()); n++) name = base.replace(/(\.[^.]*)?$/, ` (${n})$1`)
            used.add(name.toLowerCase())
            zip.file(name, data)
          } catch {
            failed.push(a.name)
          } finally {
            done += 1
            setZipping({ done, total: picks.length })
          }
        }),
      )
      if (failed.length === picks.length) throw new Error("no file could be downloaded")
      const blob = await zip.generateAsync({ type: "blob" })
      saveBlob(blob, `#${task.id} - files.zip`)
      if (failed.length) toast.warning(`${failed.length} file${failed.length === 1 ? "" : "s"} could not be downloaded: ${failed.join(", ")}`)
      else toast.success(`Downloaded ${picks.length} files as a zip`)
    } catch (e) {
      toast.error(`Download failed: ${e instanceof Error ? e.message : String(e)}`)
    } finally {
      setZipping(null)
    }
  }

  if (attachments.length === 0) {
    if (task.relationsUnavailable && (task.attachmentCount ?? 0) > 0) {
      return (
        <div className="space-y-1.5 rounded-xl border border-amber-200 bg-amber-50 p-3.5 text-xs text-amber-900">
          <div className="flex items-center gap-1.5 font-semibold">
            <AlertTriangle className="h-3.5 w-3.5" />
            Attachments unavailable — PAT scope gap
          </div>
          <p>
            The Azure DevOps PAT used by this app can&apos;t read this work item&apos;s relations (including attachments).
            Ask an Azure DevOps admin to enable the <strong>Work Items</strong> scope (Read) at{" "}
            <a href="https://dev.azure.com/_usersSettings/tokens" target="_blank" rel="noopener noreferrer" className="font-medium underline">
              dev.azure.com/_usersSettings/tokens
            </a>
            , then refresh. To confirm, open{" "}
            <a href={`/api/azure-tasks/${task.id}?probe=1`} target="_blank" rel="noopener noreferrer" className="font-medium underline">
              the probe response
            </a>
            .
          </p>
        </div>
      )
    }
    return (
      <div className="flex flex-col items-center gap-2 py-10 text-center text-sm text-gray-400">
        <Paperclip className="h-8 w-8 text-gray-300" />
        No attachments on this work item.
      </div>
    )
  }

  return (
    <div className="space-y-5">
      <div className="sticky top-0 z-10 -mx-1 flex items-center gap-3 rounded-xl border border-gray-200 bg-white/95 px-3 py-2 shadow-sm backdrop-blur">
        <label className="flex cursor-pointer select-none items-center gap-2 text-sm font-medium text-gray-700">
          <input
            type="checkbox"
            checked={allSelected}
            ref={(el) => {
              if (el) el.indeterminate = selected.size > 0 && !allSelected
            }}
            onChange={toggleAll}
            className="h-4 w-4 rounded border-gray-300 accent-blue-600"
            aria-label="Select all files"
          />
          Select all
          <span className="text-xs font-normal text-gray-500">
            {selected.size > 0 ? `${selected.size} of ${attachments.length} selected` : `${attachments.length} file${attachments.length === 1 ? "" : "s"}`}
          </span>
        </label>
        <button
          type="button"
          onClick={downloadSelected}
          disabled={selected.size === 0 || zipping != null}
          className="ml-auto inline-flex items-center gap-1.5 rounded-lg bg-blue-600 px-3 py-1.5 text-sm font-semibold text-white shadow-sm transition hover:bg-blue-700 disabled:cursor-not-allowed disabled:bg-gray-200 disabled:text-gray-500 disabled:shadow-none"
        >
          {zipping ? <Loader2 className="h-4 w-4 animate-spin" /> : <Download className="h-4 w-4" />}
          {zipping
            ? `Zipping ${zipping.done}/${zipping.total}…`
            : selected.size > 1
              ? `Download ${selected.size} as zip`
              : "Download selected"}
        </button>
      </div>

      {images.length > 0 ? (
        <div>
          <SectionLabel icon={ImageIcon}>Images ({images.length})</SectionLabel>
          <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-3">
            {images.map((a, i) => (
              <div
                key={a.id}
                className={cn(
                  "group relative overflow-hidden rounded-xl border bg-gray-50",
                  selected.has(a.id) ? "border-blue-500 ring-2 ring-blue-200" : "border-gray-200",
                )}
              >
                <input
                  type="checkbox"
                  checked={selected.has(a.id)}
                  onChange={() => toggle(a.id)}
                  aria-label={`Select ${a.name}`}
                  className="absolute left-2 top-2 z-10 h-4 w-4 rounded border-gray-300 accent-blue-600 shadow"
                />
                <button type="button" onClick={() => setLightbox(i)} className="block aspect-[4/3] w-full" title={`Preview ${a.name}`}>
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img
                    src={urlFor(a.id)}
                    alt={a.name}
                    loading="lazy"
                    className="h-full w-full object-cover transition-transform duration-300 group-hover:scale-105"
                  />
                </button>
                <div className="pointer-events-none absolute inset-x-0 bottom-0 flex items-center gap-1 bg-gradient-to-t from-black/70 to-transparent px-2 pb-1.5 pt-5">
                  <span className="min-w-0 flex-1 truncate text-[11px] font-medium text-white">{a.name}</span>
                  <a
                    href={`${urlFor(a.id)}?download=1`}
                    download={a.name}
                    className="pointer-events-auto rounded p-1 text-white/80 hover:bg-white/20 hover:text-white"
                    title="Download"
                    aria-label={`Download ${a.name}`}
                  >
                    <Download className="h-3.5 w-3.5" />
                  </a>
                </div>
              </div>
            ))}
          </div>
        </div>
      ) : null}

      {others.length > 0 ? (
        <div>
          <SectionLabel icon={Paperclip}>Files ({others.length})</SectionLabel>
          <ul className="space-y-1.5">
            {others.map((a) => {
              const kind = fileKind(a.name)
              const ext = a.name.split(".").pop()?.toUpperCase().slice(0, 4) ?? "FILE"
              const tone =
                kind === "pdf"
                  ? "bg-red-50 text-red-600"
                  : kind === "sheet"
                    ? "bg-emerald-50 text-emerald-600"
                    : kind === "doc"
                      ? "bg-blue-50 text-blue-600"
                      : kind === "code" || kind === "text"
                        ? "bg-slate-100 text-slate-600"
                        : "bg-violet-50 text-violet-600"
              return (
                <li
                  key={a.id}
                  className={cn(
                    "group flex items-center gap-3 rounded-xl border px-3 py-2.5 transition-all hover:border-blue-300 hover:shadow-sm",
                    selected.has(a.id) ? "border-blue-400 bg-blue-50/50" : "border-gray-200 bg-white",
                  )}
                >
                  <input
                    type="checkbox"
                    checked={selected.has(a.id)}
                    onChange={() => toggle(a.id)}
                    aria-label={`Select ${a.name}`}
                    className="h-4 w-4 shrink-0 rounded border-gray-300 accent-blue-600"
                  />
                  <div className={cn("flex h-9 w-9 shrink-0 items-center justify-center rounded-lg text-[9px] font-bold", tone)}>{ext}</div>
                  <div className="min-w-0 flex-1">
                    <div className="truncate text-sm font-medium text-gray-900">{a.name}</div>
                    <div className="truncate text-[11px] text-gray-500">
                      {a.comment || `${kind === "other" ? "file" : kind} · ${ext}`}
                    </div>
                  </div>
                  <a
                    href={urlFor(a.id)}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="rounded-md p-1.5 text-gray-400 hover:bg-gray-100 hover:text-gray-900"
                    title="Open in new tab"
                    aria-label={`Open ${a.name}`}
                  >
                    <ExternalLink className="h-4 w-4" />
                  </a>
                  <a
                    href={`${urlFor(a.id)}?download=1`}
                    download={a.name}
                    className="rounded-md p-1.5 text-gray-400 hover:bg-blue-50 hover:text-blue-700"
                    title="Download"
                    aria-label={`Download ${a.name}`}
                  >
                    <Download className="h-4 w-4" />
                  </a>
                </li>
              )
            })}
          </ul>
        </div>
      ) : null}

      {lightbox != null && images[lightbox] ? (
        <Lightbox
          items={images.map((a) => ({ name: a.name, src: urlFor(a.id) }))}
          index={lightbox}
          onIndex={setLightbox}
          onClose={() => setLightbox(null)}
        />
      ) : null}
    </div>
  )
}

function Lightbox({
  items,
  index,
  onIndex,
  onClose,
}: {
  items: Array<{ name: string; src: string }>
  index: number
  onIndex: (i: number) => void
  onClose: () => void
}) {
  React.useEffect(() => {
    // Capture phase so Esc closes the lightbox only, not the whole panel.
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose()
      else if (e.key === "ArrowRight") onIndex((index + 1) % items.length)
      else if (e.key === "ArrowLeft") onIndex((index - 1 + items.length) % items.length)
      else return
      e.stopPropagation()
      e.preventDefault()
    }
    window.addEventListener("keydown", onKey, true)
    return () => window.removeEventListener("keydown", onKey, true)
  }, [index, items.length, onClose, onIndex])
  const item = items[index]
  return (
    <div
      className="fixed inset-0 z-[60] flex flex-col bg-black/85 backdrop-blur-sm animate-in fade-in-0 duration-150"
      onClick={onClose}
      role="dialog"
      aria-label={item.name}
    >
      <div className="flex items-center gap-3 px-4 py-3 text-white" onClick={(e) => e.stopPropagation()}>
        <span className="min-w-0 flex-1 truncate text-sm font-medium">{item.name}</span>
        <span className="text-xs tabular-nums text-white/60">
          {index + 1} / {items.length}
        </span>
        <a href={`${item.src}?download=1`} download={item.name} className="rounded-md p-2 hover:bg-white/10" title="Download">
          <Download className="h-4 w-4" />
        </a>
        <button type="button" onClick={onClose} className="rounded-md p-2 hover:bg-white/10" aria-label="Close preview">
          <X className="h-5 w-5" />
        </button>
      </div>
      <div className="relative flex min-h-0 flex-1 items-center justify-center p-4">
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img
          src={item.src}
          alt={item.name}
          onClick={(e) => e.stopPropagation()}
          className="max-h-full max-w-full rounded-lg object-contain shadow-2xl animate-in zoom-in-95 duration-200"
        />
        {items.length > 1 ? (
          <>
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation()
                onIndex((index - 1 + items.length) % items.length)
              }}
              className="absolute left-4 rounded-full bg-white/10 p-2.5 text-white hover:bg-white/20"
              aria-label="Previous image"
            >
              <ChevronLeft className="h-5 w-5" />
            </button>
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation()
                onIndex((index + 1) % items.length)
              }}
              className="absolute right-4 rounded-full bg-white/10 p-2.5 text-white hover:bg-white/20"
              aria-label="Next image"
            >
              <ChevronRight className="h-5 w-5" />
            </button>
          </>
        ) : null}
      </div>
    </div>
  )
}

// ------------------------------------------------------------- Keys & SQL

type Found = ReturnType<typeof localExtract> & { json: JsonKey[] }

function KeysTab({ found, commentsLoading }: { found: Found; commentsLoading: boolean }) {
  const { changes, sql, json } = found
  const sourceBadge = (s: string) => (
    <span className="rounded bg-gray-100 px-1.5 py-px text-[9px] font-semibold uppercase tracking-wider text-gray-500">{s}</span>
  )
  return (
    <div className="space-y-5">
      <p className="rounded-lg bg-slate-50 px-3 py-2 text-[11px] leading-relaxed text-slate-600 ring-1 ring-slate-200">
        Found in this task&apos;s description and comments by simple text rules — a quick preview with copy buttons.
        The export pack still reads each task in full on its own.
        {commentsLoading ? " Comments are still loading…" : ""}
      </p>

      <div>
        <SectionLabel icon={KeyRound}>Config keys ({changes.length + json.length})</SectionLabel>
        {json.length > 0 ? (
          <ul className="mb-2 space-y-2">
            {json.map((k) => (
              <li key={k.key} className="overflow-hidden rounded-xl border border-gray-200 bg-white transition-shadow hover:shadow-sm">
                <div className="flex flex-wrap items-center gap-1.5 px-3 pt-2.5">
                  <span className="rounded-full bg-amber-50 px-2 py-0.5 text-[10px] font-semibold text-amber-700 ring-1 ring-amber-200">JSON</span>
                  {k.location ? <span className="min-w-0 truncate text-[11px] text-gray-600">{k.location}</span> : null}
                  <span className="ml-auto">{sourceBadge(k.source)}</span>
                  <CopyButton text={k.snippet} label="Copy" />
                </div>
                <pre className="mx-3 mb-3 mt-1.5 max-h-60 overflow-auto rounded-lg bg-gray-50 px-2.5 py-1.5 font-mono text-xs leading-relaxed text-gray-900">
                  {k.snippet}
                </pre>
              </li>
            ))}
          </ul>
        ) : null}
        {changes.length === 0 && json.length === 0 ? (
          <div className="text-xs italic text-gray-400">No config keys spotted.</div>
        ) : changes.length === 0 ? null : (
          <ul className="space-y-2">
            {changes.map((c, i) => (
              <li key={i} className="rounded-xl border border-gray-200 bg-white p-3 transition-shadow hover:shadow-sm">
                <div className="mb-1.5 flex flex-wrap items-center gap-1.5">
                  <span className="rounded-full bg-amber-50 px-2 py-0.5 text-[10px] font-semibold text-amber-700 ring-1 ring-amber-200">{c.target}</span>
                  {c.location ? <span className="text-[11px] text-gray-500">{c.location}</span> : null}
                  <span className="ml-auto">{sourceBadge(c.source)}</span>
                </div>
                <div className="flex items-center gap-2 rounded-lg bg-gray-50 px-2.5 py-1.5 font-mono text-xs">
                  <span className="min-w-0 break-all font-semibold text-gray-900">{c.key}</span>
                  <span className="text-gray-400">=</span>
                  <span className="min-w-0 flex-1 break-all text-blue-700">{c.value}</span>
                  <CopyButton text={`${c.key}: ${c.value}`} />
                </div>
                {c.note ? <div className="mt-1.5 line-clamp-2 text-[11px] text-gray-500">{c.note}</div> : null}
              </li>
            ))}
          </ul>
        )}
      </div>

      <div>
        <SectionLabel icon={Database}>SQL ({sql.length})</SectionLabel>
        {sql.length === 0 ? (
          <div className="text-xs italic text-gray-400">No SQL spotted.</div>
        ) : (
          <ul className="space-y-2.5">
            {sql.map((s, i) => (
              <li key={i} className="overflow-hidden rounded-xl border border-slate-800 bg-slate-900">
                <div className="flex items-center gap-2 border-b border-slate-700/70 px-3 py-1.5">
                  <Code2 className="h-3.5 w-3.5 text-emerald-400" />
                  <span className="text-[10px] font-semibold uppercase tracking-wider text-emerald-300">{s.kind.replace("_", " ")}</span>
                  {s.name ? <span className="min-w-0 truncate font-mono text-[11px] text-slate-300">{s.name}</span> : null}
                  <span className="ml-auto rounded bg-slate-800 px-1.5 py-px text-[9px] font-semibold uppercase tracking-wider text-slate-400">{s.source}</span>
                  <CopyButton text={s.sql} label="Copy" className="text-slate-400 hover:bg-slate-700 hover:text-white" />
                </div>
                <pre className="max-h-72 overflow-auto p-3 font-mono text-xs leading-relaxed text-slate-100">{s.sql}</pre>
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  )
}
