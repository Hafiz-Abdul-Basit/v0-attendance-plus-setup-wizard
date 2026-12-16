"use client"

/**
 * AzureTaskTable — sortable list of Azure work items.
 *
 *   - Sticky header inside the panel's scroller.
 *   - Type icon, state pill with dot, QA badge, assignee avatar, due badge.
 *   - Click a row (or Enter on the keyboard-active row) to open the detail
 *     panel; the panel owns j / k navigation and tells us which row is
 *     "active" so it gets a focus ring and is scrolled into view.
 *   - Hover a row for a moment → quick peek card with the description.
 *   - Hover actions: copy link, open in Azure DevOps.
 *
 * Sort is client-side; the panel uses `sortAzureTasks` too so prev / next
 * follows the order on screen.
 */

import * as React from "react"
import { ArrowDown, ArrowUp, ArrowUpDown, ExternalLink, Inbox, Link2, Loader2, MessageSquare, Paperclip } from "lucide-react"
import { toast } from "sonner"

import { cn } from "@/lib/utils"
import {
  STATE_STYLE,
  avatarColor,
  copyText,
  dueLabel,
  formatDate,
  formatRelative,
  initials,
  iterationShort,
  priorityStyle,
  stateTone,
  taskDeepLink,
  typeMeta,
} from "./task-ui"
import type { AzureWorkItem } from "./types"

export type AzureTaskSortKey =
  | "id"
  | "title"
  | "type"
  | "state"
  | "assignedTo"
  | "changedDate"
  | "createdDate"
  | "priority"
  | "targetDate"
  | "iteration"

export type SortDir = "asc" | "desc"

export interface AzureTaskSort {
  key: AzureTaskSortKey
  dir: SortDir
}

export interface AzureTaskExpansionState {
  /** Which row is currently expanded (null = none). */
  expandedTaskId: number | null
  /** Single-item (relations-expanded) fetches keyed by id. */
  expandedTasks: Record<number, AzureWorkItem>
  /** True while the single-item fetch is in flight. */
  isExpansionLoading: boolean
  /** True if the latest single-item fetch failed. */
  isExpansionError: boolean
  /** Last expansion error (if any). */
  expansionError: unknown
  /** Trigger a refetch of the currently-expanded work item. */
  onExpansionRetry: () => void
}

interface AzureTaskTableProps {
  tasks: AzureWorkItem[]
  isLoading: boolean
  isError: boolean
  errorMessage?: string
  sort: AzureTaskSort
  onSortChange: (next: AzureTaskSort) => void
  expansion: AzureTaskExpansionState
  onRowToggle: (task: AzureWorkItem) => void
  onRetry?: () => void
  /** Lazy-load sentinel — rendered after the rows, inside the scroll container. */
  scrollSentinel?: React.ReactNode
  /** End-of-list footer. */
  caughtUp?: React.ReactNode
  /** Drop the outer card chrome when the table sits inside another card. */
  bare?: boolean
  /** Task IDs in the QA sheet; undefined = don't show badges. */
  qaIds?: ReadonlySet<number>
  /** Keyboard-highlighted row (j / k). */
  activeTaskId?: number | null
  /** Rows hovered get prefetched by the parent (optional). */
  onRowHover?: (task: AzureWorkItem) => void
  /** Detail panel is open beside the list: hide the less important columns. */
  compact?: boolean
}

const columnHeaderClass =
  "px-3 py-2.5 text-left text-xs font-semibold text-gray-500 uppercase tracking-wider select-none whitespace-nowrap"

const cellClass = "px-3 py-3 text-[15px] text-gray-900 align-middle"

export function sortAzureTasks(items: AzureWorkItem[], key: AzureTaskSortKey, dir: SortDir): AzureWorkItem[] {
  const sorted = [...items]
  const factor = dir === "asc" ? 1 : -1
  sorted.sort((a, b) => {
    const av = valueFor(a, key)
    const bv = valueFor(b, key)
    if (av == null && bv == null) return 0
    if (av == null) return 1
    if (bv == null) return -1
    if (typeof av === "number" && typeof bv === "number") return (av - bv) * factor
    return String(av).localeCompare(String(bv)) * factor
  })
  return sorted
}

function valueFor(item: AzureWorkItem, key: AzureTaskSortKey): unknown {
  switch (key) {
    case "id":
      return item.id
    case "title":
      return item.title
    case "type":
      return item.type
    case "state":
      return item.state
    case "assignedTo":
      return item.assignedTo?.displayName ?? ""
    case "changedDate":
      return item.changedDate ? new Date(item.changedDate).getTime() : null
    case "createdDate":
      return item.createdDate ? new Date(item.createdDate).getTime() : null
    case "priority":
      return item.priority ?? 9999
    case "targetDate":
      return item.targetDate ? new Date(item.targetDate).getTime() : null
    case "iteration":
      return item.iterationPath ?? ""
    default:
      return null
  }
}

interface PeekState {
  task: AzureWorkItem
  top: number
  left: number
  above: boolean
}

export function AzureTaskTable({
  tasks,
  isLoading,
  isError,
  errorMessage,
  sort,
  onSortChange,
  expansion,
  onRowToggle,
  onRetry,
  scrollSentinel,
  caughtUp,
  bare,
  qaIds,
  activeTaskId,
  onRowHover,
  compact,
}: AzureTaskTableProps) {
  // Column visibility: in compact mode (detail panel open) only ID, title,
  // state and changed stay, and only on very wide screens.
  const col = {
    state: compact ? "hidden xl:table-cell" : "hidden md:table-cell",
    assignee: compact ? "hidden" : "hidden lg:table-cell",
    changed: compact ? "hidden 2xl:table-cell" : "hidden md:table-cell",
    created: compact ? "hidden" : "hidden 2xl:table-cell",
    target: compact ? "hidden" : "hidden lg:table-cell",
    iteration: compact ? "hidden" : "hidden xl:table-cell",
  }
  const sorted = React.useMemo(() => sortAzureTasks(tasks, sort.key, sort.dir), [tasks, sort.key, sort.dir])
  const tbodyRef = React.useRef<HTMLTableSectionElement | null>(null)

  // Keep the keyboard-active row in view.
  React.useEffect(() => {
    if (activeTaskId == null) return
    const row = tbodyRef.current?.querySelector<HTMLElement>(`tr[data-task-id="${activeTaskId}"]`)
    row?.scrollIntoView({ block: "nearest" })
  }, [activeTaskId])

  // Quick peek on hover.
  const [peek, setPeek] = React.useState<PeekState | null>(null)
  const peekTimer = React.useRef<ReturnType<typeof setTimeout> | null>(null)
  const clearPeek = React.useCallback(() => {
    if (peekTimer.current) clearTimeout(peekTimer.current)
    peekTimer.current = null
    setPeek(null)
  }, [])
  React.useEffect(() => clearPeek, [clearPeek])
  const startPeek = (task: AzureWorkItem, el: HTMLElement) => {
    if (peekTimer.current) clearTimeout(peekTimer.current)
    peekTimer.current = setTimeout(() => {
      if (!el.isConnected) return
      const r = el.getBoundingClientRect()
      const titleCell = el.children[1] as HTMLElement | undefined
      const left = (titleCell?.getBoundingClientRect().left ?? r.left) + 36
      const above = r.bottom + 220 > window.innerHeight
      setPeek({ task, top: above ? r.top - 4 : r.bottom - 4, left: Math.min(left, window.innerWidth - 400), above })
    }, 650)
  }

  if (isError) {
    return (
      <div className={cn("bg-white p-6 text-sm text-red-700", !bare && "rounded-2xl border border-red-200 shadow-sm")}>
        <div className="mb-1 font-medium">Could not load work items</div>
        <div className="mb-3 text-red-600">{errorMessage || "An unexpected error occurred while talking to Azure DevOps."}</div>
        {onRetry ? (
          <button type="button" onClick={onRetry} className="text-sm font-medium text-blue-600 hover:text-blue-800">
            Try again
          </button>
        ) : null}
      </div>
    )
  }

  const header = (label: string, key: AzureTaskSortKey, className?: string) => (
    <SortableHeader label={label} sortKey={key} sort={sort} onSortChange={onSortChange} className={className} />
  )

  return (
    <div className={cn("bg-white", !bare && "overflow-hidden rounded-2xl border border-gray-200 shadow-sm")}>
      <table className="w-full border-separate border-spacing-0 text-[15px]" onMouseLeave={clearPeek}>
        <thead className="sticky top-0 z-10">
          <tr className="bg-gray-50/95 backdrop-blur supports-[backdrop-filter]:bg-gray-50/80 [&>th]:border-b [&>th]:border-gray-200">
            {header("ID", "id", "w-[92px] pl-4")}
            {header("Title", "title")}
            {header("State", "state", cn(col.state, "w-[130px]"))}
            {header("Assignee", "assignedTo", cn(col.assignee, "w-[170px]"))}
            {header("Changed", "changedDate", cn(col.changed, "w-[120px]"))}
            {header("Created", "createdDate", cn(col.created, "w-[120px]"))}
            {header("Target", "targetDate", cn(col.target, "w-[120px]"))}
            {header("Iteration", "iteration", cn(col.iteration, "w-[160px]"))}
            <th className={cn(columnHeaderClass, "w-[72px]")} aria-label="Actions" />
          </tr>
        </thead>
        <tbody ref={tbodyRef}>
          {isLoading && tasks.length === 0 ? (
            Array.from({ length: 8 }).map((_, i) => (
              <tr key={`skel-${i}`} className="[&>td]:border-b [&>td]:border-gray-100">
                <td className={cn(cellClass, "pl-4")}>
                  <div className="h-4 w-14 animate-pulse rounded bg-gray-100" />
                </td>
                <td className={cellClass}>
                  <div className="flex items-center gap-2.5">
                    <div className="h-7 w-7 animate-pulse rounded-lg bg-gray-100" />
                    <div className="flex-1 space-y-1.5">
                      <div className="h-3.5 animate-pulse rounded bg-gray-100" style={{ width: `${55 + ((i * 17) % 35)}%` }} />
                      <div className="h-2.5 w-24 animate-pulse rounded bg-gray-50" />
                    </div>
                  </div>
                </td>
                {Array.from({ length: 7 }).map((__, j) => (
                  <td key={j} className={cn(cellClass, "hidden lg:table-cell")}>
                    <div className="h-3.5 w-16 animate-pulse rounded bg-gray-100" />
                  </td>
                ))}
              </tr>
            ))
          ) : sorted.length === 0 ? (
            <tr>
              <td colSpan={9} className="px-4 py-16 text-center text-gray-500">
                <div className="flex flex-col items-center gap-2">
                  <div className="flex h-14 w-14 items-center justify-center rounded-2xl bg-gray-50 ring-1 ring-gray-100">
                    <Inbox className="h-7 w-7 text-gray-300" />
                  </div>
                  <div className="font-medium text-gray-700">No work items match these filters</div>
                  <div className="text-[13px] text-gray-500">Try clearing filters or widening the date range.</div>
                </div>
              </td>
            </tr>
          ) : (
            sorted.map((task) => {
              const isOpen = expansion.expandedTaskId === task.id
              const isActive = activeTaskId === task.id
              const tone = STATE_STYLE[stateTone(task.state)]
              const tm = typeMeta(task.type)
              const TypeIcon = tm.icon
              const due = dueLabel(task.targetDate, task.state)
              const inQa = qaIds ? qaIds.has(task.id) : undefined
              return (
                <tr
                  key={task.id}
                  data-task-id={task.id}
                  aria-selected={isOpen}
                  className={cn(
                    "group cursor-pointer transition-colors [&>td]:border-b [&>td]:border-gray-100",
                    isOpen
                      ? "bg-blue-50/80 [&>td:first-child]:shadow-[inset_3px_0_0_0_rgb(37,99,235)]"
                      : isActive
                        ? "bg-slate-50 [&>td:first-child]:shadow-[inset_3px_0_0_0_rgb(148,163,184)]"
                        : "hover:bg-slate-50/80",
                  )}
                  onClick={() => {
                    clearPeek()
                    onRowToggle(task)
                  }}
                  onMouseEnter={(e) => {
                    onRowHover?.(task)
                    if (!isOpen && task.description) startPeek(task, e.currentTarget)
                    else clearPeek()
                  }}
                >
                  <td className={cn(cellClass, "pl-4")}>
                    <div className="flex flex-col items-start gap-1">
                      <span className="font-mono text-[13px] font-semibold text-gray-600">#{task.id}</span>
                      {inQa === true ? (
                        <span
                          className="inline-flex items-center gap-0.5 rounded-full bg-emerald-500 px-1.5 py-px text-[11px] font-bold text-white shadow-sm"
                          title="In the QA sheet — will be exported"
                        >
                          QA ✓
                        </span>
                      ) : inQa === false ? (
                        <span
                          className="inline-flex items-center rounded-full px-1.5 py-px text-[11px] font-medium text-gray-400 border border-dashed border-gray-300"
                          title="Not in the QA sheet yet — left out of exports"
                        >
                          not QA
                        </span>
                      ) : null}
                    </div>
                  </td>
                  <td className={cellClass}>
                    <div className="flex items-start gap-2.5">
                      <span
                        className={cn("mt-0.5 inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-lg ring-1", tm.tint)}
                        title={task.type}
                      >
                        <TypeIcon className="h-3.5 w-3.5" />
                      </span>
                      <div className="min-w-0">
                        <div
                          className={cn(
                            "line-clamp-2 font-medium leading-snug",
                            isOpen ? "text-blue-800" : "text-gray-900 group-hover:text-blue-700",
                          )}
                        >
                          {task.title}
                        </div>
                        <div className="mt-1 flex flex-wrap items-center gap-1.5 text-xs text-gray-500">
                          <span className={cn("font-medium", tm.chip)}>{task.type}</span>
                          {task.priority != null && task.priority <= 2 ? (
                            <span className={cn("rounded px-1 text-[11px] font-bold ring-1", priorityStyle(task.priority))}>P{task.priority}</span>
                          ) : null}
                          {/* State shown here on small screens, where its column is hidden. */}
                          <span className={cn("inline-flex items-center gap-1", compact ? "xl:hidden" : "md:hidden")}>
                            <span className={cn("h-1.5 w-1.5 rounded-full", tone.dot)} />
                            {task.state}
                          </span>
                          {task.attachmentCount > 0 ? (
                            <span className="inline-flex items-center gap-0.5" title={`${task.attachmentCount} attachment(s)`}>
                              <Paperclip className="h-3 w-3" />
                              {task.attachmentCount}
                            </span>
                          ) : null}
                          {task.tags.slice(0, 3).map((t) => (
                            <span key={t} className="rounded-full bg-gray-100 px-1.5 py-px text-[11px] text-gray-600">
                              {t}
                            </span>
                          ))}
                          {task.tags.length > 3 ? (
                            <span className="rounded-full bg-gray-100 px-1.5 py-px text-[11px] text-gray-500">+{task.tags.length - 3}</span>
                          ) : null}
                        </div>
                      </div>
                    </div>
                  </td>
                  <td className={cn(cellClass, col.state)}>
                    <span className={cn("inline-flex items-center gap-1.5 whitespace-nowrap rounded-full px-2 py-0.5 text-xs font-semibold ring-1", tone.chip)}>
                      <span className={cn("h-1.5 w-1.5 rounded-full", tone.dot)} />
                      {task.state}
                    </span>
                  </td>
                  <td className={cn(cellClass, col.assignee)}>
                    {task.assignedTo?.displayName ? (
                      <div className="flex min-w-0 items-center gap-2">
                        <span
                          className={cn(
                            "flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-[11px] font-bold",
                            avatarColor(task.assignedTo.displayName),
                          )}
                        >
                          {initials(task.assignedTo.displayName)}
                        </span>
                        <span className="truncate text-[13px] text-gray-700">{task.assignedTo.displayName}</span>
                      </div>
                    ) : (
                      <span className="text-[13px] text-gray-400">Unassigned</span>
                    )}
                  </td>
                  <td className={cn(cellClass, col.changed)} title={formatDate(task.changedDate)}>
                    <div className="text-[13px] text-gray-700">{formatRelative(task.changedDate)}</div>
                    <div className="text-[11px] text-gray-400">{formatDate(task.changedDate)}</div>
                  </td>
                  <td className={cn(cellClass, col.created)}>
                    <div className="text-[13px] text-gray-700">{formatRelative(task.createdDate)}</div>
                    <div className="text-[11px] text-gray-400">{formatDate(task.createdDate)}</div>
                  </td>
                  <td className={cn(cellClass, col.target)}>
                    {task.targetDate ? (
                      <div className="flex flex-col">
                        <span className="text-[13px] text-gray-700">{formatDate(task.targetDate)}</span>
                        {due ? (
                          <span className={cn("text-[11px] font-semibold uppercase tracking-wider", due.overdue ? "text-red-600" : "text-amber-600")}>
                            {due.text}
                          </span>
                        ) : null}
                      </div>
                    ) : (
                      <span className="text-gray-300">—</span>
                    )}
                  </td>
                  <td className={cn(cellClass, "max-w-[10rem]", col.iteration)} title={task.iterationPath ?? ""}>
                    {task.iterationPath ? (
                      <span className="inline-block max-w-full truncate rounded-md bg-gray-50 px-1.5 py-0.5 align-middle text-xs text-gray-600 ring-1 ring-gray-100">
                        {iterationShort(task.iterationPath)}
                      </span>
                    ) : (
                      <span className="text-gray-300">—</span>
                    )}
                  </td>
                  <td className={cn(cellClass, "pr-3")}>
                    <div className="flex items-center justify-end gap-0.5 opacity-0 transition-opacity group-hover:opacity-100 focus-within:opacity-100">
                      <button
                        type="button"
                        title="Copy link to this task"
                        aria-label={`Copy link to task ${task.id}`}
                        onClick={async (e) => {
                          e.stopPropagation()
                          if (await copyText(taskDeepLink(task.id))) toast.success(`Link to #${task.id} copied`)
                        }}
                        className="rounded-md p-1.5 text-gray-400 hover:bg-white hover:text-gray-900 hover:shadow-sm"
                      >
                        <Link2 className="h-3.5 w-3.5" />
                      </button>
                      <a
                        href={task.webUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        title="Open in Azure DevOps"
                        aria-label={`Open task ${task.id} in Azure DevOps`}
                        onClick={(e) => e.stopPropagation()}
                        className="rounded-md p-1.5 text-gray-400 hover:bg-white hover:text-blue-700 hover:shadow-sm"
                      >
                        <ExternalLink className="h-3.5 w-3.5" />
                      </a>
                    </div>
                  </td>
                </tr>
              )
            })
          )}
        </tbody>
      </table>
      {isLoading && tasks.length > 0 ? (
        <div className="flex items-center gap-2 border-t border-gray-100 px-4 py-2 text-[13px] text-gray-500">
          <Loader2 className="h-3 w-3 animate-spin" /> Refreshing…
        </div>
      ) : null}
      {scrollSentinel}
      {caughtUp}

      {peek ? (
        <div
          className={cn(
            "pointer-events-none fixed z-40 w-[380px] rounded-xl border border-gray-200 bg-white p-3.5 shadow-xl animate-in fade-in-0 zoom-in-95 duration-150",
            peek.above && "-translate-y-full",
          )}
          style={{ top: peek.top, left: Math.max(8, peek.left) }}
        >
          <div className="mb-1.5 flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider text-gray-500">
            <MessageSquare className="h-3 w-3" />
            Quick peek · #{peek.task.id}
          </div>
          <p className="line-clamp-6 whitespace-pre-wrap break-words text-[13px] leading-relaxed text-gray-700">{peek.task.description}</p>
          <div className="mt-2 text-[11px] text-gray-400">Click to open details</div>
        </div>
      ) : null}
    </div>
  )
}

interface SortableHeaderProps {
  label: string
  sortKey: AzureTaskSortKey
  sort: AzureTaskSort
  onSortChange: (next: AzureTaskSort) => void
  className?: string
}

function SortableHeader({ label, sortKey, sort, onSortChange, className }: SortableHeaderProps) {
  const isActive = sort.key === sortKey
  const icon = !isActive ? (
    <ArrowUpDown className="h-3 w-3 opacity-0 transition-opacity group-hover/sort:opacity-50" />
  ) : sort.dir === "asc" ? (
    <ArrowUp className="h-3 w-3 text-blue-600" />
  ) : (
    <ArrowDown className="h-3 w-3 text-blue-600" />
  )
  return (
    <th className={cn(columnHeaderClass, className)} aria-sort={isActive ? (sort.dir === "asc" ? "ascending" : "descending") : undefined}>
      <button
        type="button"
        className={cn("group/sort inline-flex items-center gap-1 transition-colors hover:text-gray-900", isActive && "text-gray-900")}
        onClick={() =>
          onSortChange({
            key: sortKey,
            dir: isActive && sort.dir === "desc" ? "asc" : "desc",
          })
        }
      >
        {label}
        {icon}
      </button>
    </th>
  )
}
