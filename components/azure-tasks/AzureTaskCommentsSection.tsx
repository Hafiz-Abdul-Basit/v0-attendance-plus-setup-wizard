"use client"

/**
 * AzureTaskCommentsSection — conversation thread for a single work item.
 *
 * Two looks:
 *   - "list" (default): compact cards, used inline.
 *   - "timeline": the task detail panel's Comments tab — a vertical
 *     timeline with author avatars, relative times, newest/oldest toggle,
 *     a text filter and a copy button per comment.
 *
 * Data comes from `useAzureTaskComments` (SWR, deduped with the detail
 * panel, which reads the same key for its counts).
 */

import * as React from "react"
import { ArrowDownUp, Loader2, MessageSquare, RefreshCw, Search, X } from "lucide-react"

import { cn } from "@/lib/utils"
import { useAzureTaskComments } from "@/hooks/use-azure-tasks"
import { avatarColor, copyText, formatDateTime, formatRelative, initials } from "./task-ui"
import type { AzureWorkItemComment } from "./types"

interface AzureTaskCommentsSectionProps {
  /** Pass null to disable the fetch (e.g. when the row is collapsed). */
  workItemId: number | null
  variant?: "list" | "timeline"
}

export function AzureTaskCommentsSection({ workItemId, variant = "list" }: AzureTaskCommentsSectionProps) {
  const { comments, total, isLoading, isError, error, commentsUnavailable, mutate } = useAzureTaskComments(workItemId)
  const [newestFirst, setNewestFirst] = React.useState(true)
  const [filter, setFilter] = React.useState("")
  const isTimeline = variant === "timeline"

  const shown = React.useMemo(() => {
    let list = comments.filter((c) => !c.isDeleted)
    const f = filter.trim().toLowerCase()
    if (f) {
      list = list.filter(
        (c) => c.text.toLowerCase().includes(f) || (c.createdBy?.displayName ?? "").toLowerCase().includes(f),
      )
    }
    if (isTimeline && newestFirst) list = [...list].reverse()
    return list
  }, [comments, filter, isTimeline, newestFirst])

  if (workItemId == null) {
    return (
      <div>
        <SectionHeader count={null} />
        <div className="px-1 py-2 text-xs italic text-gray-400">Loading conversation…</div>
      </div>
    )
  }

  const body = isError ? (
    <div className="flex items-start gap-2 rounded-lg border border-red-200 bg-red-50 px-3 py-2.5 text-xs text-red-800">
      <MessageSquare className="mt-0.5 h-3.5 w-3.5 shrink-0" />
      <div className="min-w-0 flex-1">
        <div className="mb-0.5 font-semibold">Could not load comments</div>
        <div className="break-words text-red-700">{error instanceof Error ? error.message : "Unknown error"}</div>
        <button
          type="button"
          onClick={() => void mutate()}
          className="mt-1.5 inline-flex items-center gap-1 font-medium text-blue-700 hover:text-blue-900"
        >
          <RefreshCw className="h-3 w-3" />
          Retry
        </button>
      </div>
    </div>
  ) : commentsUnavailable ? (
    <div className="flex items-start gap-2 rounded-lg border border-gray-200 bg-gray-50 px-3 py-2.5 text-xs text-gray-700">
      <MessageSquare className="mt-0.5 h-3.5 w-3.5 shrink-0 text-gray-400" />
      <div>Comments are unavailable for this work item. The Azure DevOps deployment may have the comments service disabled.</div>
    </div>
  ) : isLoading && comments.length === 0 ? (
    <div className="space-y-3">
      {[0, 1, 2].map((i) => (
        <div key={i} className="flex animate-pulse gap-3">
          <div className="h-8 w-8 rounded-full bg-gray-100" />
          <div className="flex-1 space-y-2">
            <div className="h-3 w-1/3 rounded bg-gray-100" />
            <div className="h-3 w-5/6 rounded bg-gray-100" />
          </div>
        </div>
      ))}
    </div>
  ) : comments.length === 0 ? (
    <div className={cn("flex items-center gap-1.5 text-xs italic text-gray-500", isTimeline ? "flex-col py-10 text-sm not-italic text-gray-400" : "px-1 py-2")}>
      <MessageSquare className={isTimeline ? "h-8 w-8 text-gray-300" : "h-3.5 w-3.5"} />
      No comments on this work item yet.
    </div>
  ) : shown.length === 0 ? (
    <div className="py-6 text-center text-xs text-gray-400">No comments match “{filter}”.</div>
  ) : isTimeline ? (
    <ol className="relative space-y-4 before:absolute before:bottom-2 before:left-4 before:top-2 before:w-px before:bg-gray-200">
      {shown.map((c) => (
        <TimelineItem key={c.id} comment={c} needle={filter.trim()} />
      ))}
    </ol>
  ) : (
    <ul className="space-y-2.5">
      {shown.map((c) => (
        <CommentItem key={c.id} comment={c} />
      ))}
    </ul>
  )

  if (!isTimeline) {
    return (
      <div>
        <SectionHeader count={isLoading ? null : total} />
        {body}
      </div>
    )
  }

  return (
    <div className="space-y-3">
      {comments.length > 0 ? (
        <div className="flex items-center gap-2">
          <div className="flex h-8 flex-1 items-center gap-1.5 rounded-lg border border-gray-200 bg-white px-2 focus-within:border-blue-400 focus-within:ring-2 focus-within:ring-blue-100">
            <Search className="h-3.5 w-3.5 text-gray-400" />
            <input
              value={filter}
              onChange={(e) => setFilter(e.target.value)}
              placeholder="Filter comments or authors…"
              className="min-w-0 flex-1 bg-transparent text-xs outline-none placeholder:text-gray-400"
            />
            {filter ? (
              <button type="button" onClick={() => setFilter("")} className="text-gray-400 hover:text-gray-700" aria-label="Clear filter">
                <X className="h-3 w-3" />
              </button>
            ) : null}
          </div>
          <button
            type="button"
            onClick={() => setNewestFirst((v) => !v)}
            className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-gray-200 px-2.5 text-[11px] font-medium text-gray-600 hover:bg-gray-50 hover:text-gray-900"
          >
            <ArrowDownUp className="h-3.5 w-3.5" />
            {newestFirst ? "Newest first" : "Oldest first"}
          </button>
          {isLoading ? <Loader2 className="h-3.5 w-3.5 animate-spin text-gray-400" /> : null}
        </div>
      ) : null}
      {body}
    </div>
  )
}

function SectionHeader({ count }: { count: number | null }) {
  return (
    <div className="mb-1.5 flex items-center gap-1 text-[10px] font-semibold uppercase tracking-wider text-gray-500">
      <MessageSquare className="h-3 w-3" />
      Comments
      {count != null ? <span className="font-normal normal-case text-gray-400">({count})</span> : null}
    </div>
  )
}

function HighlightText({ text, needle }: { text: string; needle: string }) {
  if (!needle) return <>{text}</>
  const esc = needle.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
  const parts = text.split(new RegExp(`(${esc})`, "gi"))
  return (
    <>
      {parts.map((p, i) =>
        i % 2 === 1 ? (
          <mark key={i} className="rounded bg-yellow-200 px-0.5">
            {p}
          </mark>
        ) : (
          <React.Fragment key={i}>{p}</React.Fragment>
        ),
      )}
    </>
  )
}

function TimelineItem({ comment, needle }: { comment: AzureWorkItemComment; needle: string }) {
  const author = comment.createdBy?.displayName ?? "Unknown"
  const [copied, setCopied] = React.useState(false)
  const edited = comment.modifiedDate && comment.modifiedDate !== comment.createdDate
  return (
    <li className="group relative flex gap-3">
      <div
        className={cn(
          "relative z-[1] flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-[11px] font-bold ring-4 ring-white",
          avatarColor(author),
        )}
        aria-hidden
      >
        {initials(author)}
      </div>
      <div className="min-w-0 flex-1 rounded-xl border border-gray-200 bg-white px-3.5 py-2.5 shadow-sm transition-colors group-hover:border-gray-300">
        <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
          <span className="truncate text-xs font-semibold text-gray-900">
            <HighlightText text={author} needle={needle} />
          </span>
          <span className="text-[11px] text-gray-500" title={formatDateTime(comment.createdDate)}>
            {formatRelative(comment.createdDate)}
          </span>
          {edited ? (
            <span className="text-[10px] italic text-gray-400" title={formatDateTime(comment.modifiedDate)}>
              edited
            </span>
          ) : null}
          {comment.text.trim() ? (
            <button
              type="button"
              onClick={async () => {
                if (await copyText(comment.text)) {
                  setCopied(true)
                  setTimeout(() => setCopied(false), 1200)
                }
              }}
              className="ml-auto text-[10px] font-medium text-gray-400 opacity-0 transition-opacity hover:text-gray-800 group-hover:opacity-100"
            >
              {copied ? "Copied" : "Copy"}
            </button>
          ) : null}
        </div>
        {comment.text.trim().length > 0 ? (
          <div className="mt-1 whitespace-pre-wrap break-words text-[13px] leading-relaxed text-gray-800">
            <HighlightText text={comment.text} needle={needle} />
          </div>
        ) : (
          <div className="mt-1 text-xs italic text-gray-400">(no message body)</div>
        )}
      </div>
    </li>
  )
}

function CommentItem({ comment }: { comment: AzureWorkItemComment }) {
  const author = comment.createdBy?.displayName ?? "Unknown"
  return (
    <li className="rounded-md border border-gray-200 bg-white px-3 py-2.5">
      <div className="flex items-start gap-2.5">
        <div
          className={cn("flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-[10px] font-bold uppercase", avatarColor(author))}
          aria-hidden
        >
          {initials(author)}
        </div>
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-baseline gap-2">
            <span className="truncate text-xs font-semibold text-gray-900">{author}</span>
            <span className="text-[11px] text-gray-500">{formatDateTime(comment.createdDate)}</span>
            {comment.modifiedDate && comment.modifiedDate !== comment.createdDate ? (
              <span className="text-[10px] italic text-gray-400">(edited {formatDateTime(comment.modifiedDate)})</span>
            ) : null}
          </div>
          {comment.text.trim().length > 0 ? (
            <div className="mt-1 whitespace-pre-wrap break-words text-sm leading-relaxed text-gray-800">{comment.text}</div>
          ) : (
            <div className="mt-1 text-xs italic text-gray-400">(no message body)</div>
          )}
        </div>
      </div>
    </li>
  )
}
