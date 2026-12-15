"use client"

/**
 * AzureTaskDrawer — right-hand, full-height task detail panel.
 *
 * Docked, not an overlay on desktop: the page adds right padding equal to
 * the drawer width so the list stays visible and clickable. On small
 * screens it covers the list.
 *
 * Header: type icon, #id (click to copy), state + QA pills, prev / next
 * (also j / k), copy link, open in Azure DevOps, wide / narrow, close (Esc).
 * Body: AzureTaskDetail tabs (1–5 switch tabs).
 *
 * The list copy of the task (`previewTask`) is shown straight away so the
 * header and Overview render instantly; the full copy (description,
 * attachments) replaces it when it arrives.
 */

import * as React from "react"
import { ChevronDown, ChevronUp, ExternalLink, Link2, Maximize2, Minimize2, X } from "lucide-react"
import { toast } from "sonner"

import { cn } from "@/lib/utils"
import { AzureTaskDetail, DETAIL_TABS, type DetailTab } from "./AzureTaskDetail"
import { AzureTaskRowExpansionPlaceholder } from "./AzureTaskRowExpansion"
import { STATE_STYLE, copyText, stateTone, taskDeepLink, typeMeta } from "./task-ui"
import type { AzureWorkItem } from "./types"

/** Keep in sync with the right padding the panel adds when the drawer is open. */
export const DRAWER_WIDTH_PX = 600
export const DRAWER_WIDE_PX = 920

interface Props {
  taskId: number | null
  /** Full (relations-expanded) copy, once loaded. */
  task: AzureWorkItem | undefined
  /** The row's list copy — shown while the full copy loads. */
  previewTask?: AzureWorkItem
  isLoading: boolean
  isError: boolean
  onRetry: () => void
  onClose: () => void
  /** 0-based position of the task in the visible (sorted) list. */
  position?: { index: number; total: number }
  onPrev?: () => void
  onNext?: () => void
  inQa?: boolean
  wide: boolean
  onToggleWide: () => void
}

function isTypingTarget(el: EventTarget | null): boolean {
  if (!(el instanceof HTMLElement)) return false
  const tag = el.tagName
  return tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || el.isContentEditable
}

export function AzureTaskDrawer({
  taskId,
  task,
  previewTask,
  isLoading,
  isError,
  onRetry,
  onClose,
  position,
  onPrev,
  onNext,
  inQa,
  wide,
  onToggleWide,
}: Props) {
  const bodyRef = React.useRef<HTMLDivElement | null>(null)
  const [tab, setTab] = React.useState<DetailTab>("overview")

  React.useEffect(() => {
    if (taskId == null) return
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented) return
      if (e.key === "Escape") {
        if (isTypingTarget(e.target)) return
        if (document.querySelector("[role=dialog][data-state=open]")) return
        onClose()
        return
      }
      if (e.ctrlKey || e.metaKey || e.altKey || isTypingTarget(e.target)) return
      const n = Number(e.key)
      if (n >= 1 && n <= DETAIL_TABS.length) {
        setTab(DETAIL_TABS[n - 1])
        e.preventDefault()
      }
    }
    window.addEventListener("keydown", onKey)
    return () => window.removeEventListener("keydown", onKey)
  }, [taskId, onClose])

  // New task selected → start reading from the top.
  React.useEffect(() => {
    bodyRef.current?.scrollTo({ top: 0 })
  }, [taskId, tab])

  if (taskId == null) return null

  const shown = task ?? previewTask
  const width = wide ? DRAWER_WIDE_PX : DRAWER_WIDTH_PX
  const tone = shown ? STATE_STYLE[stateTone(shown.state)] : null
  const TypeIcon = shown ? typeMeta(shown.type).icon : null

  const copyLink = async () => {
    if (await copyText(taskDeepLink(taskId))) toast.success("Link copied", { description: `Opens task #${taskId} directly.` })
    else toast.error("Could not copy the link")
  }
  const copyId = async () => {
    if (await copyText(String(taskId))) toast.success(`Copied #${taskId}`)
  }

  return (
    <aside
      aria-label={`Work item #${taskId}`}
      style={{ width }}
      className="fixed right-0 top-[65px] bottom-0 z-20 flex max-w-full flex-col border-l border-gray-200 bg-white shadow-[-12px_0_32px_-16px_rgba(15,23,42,0.25)] transition-[width] duration-300 ease-out animate-in slide-in-from-right-8 fade-in-0"
    >
      {/* Header */}
      <div className="shrink-0 border-b border-gray-200 bg-gradient-to-b from-slate-50 to-white px-5 pb-3 pt-3">
        <div className="flex items-center gap-2">
          {shown && TypeIcon ? (
            <span className={cn("inline-flex h-7 w-7 items-center justify-center rounded-lg ring-1", typeMeta(shown.type).tint)} title={shown.type}>
              <TypeIcon className="h-4 w-4" />
            </span>
          ) : null}
          <button
            type="button"
            onClick={copyId}
            title="Copy task number"
            className="rounded-md px-1 font-mono text-sm font-semibold text-gray-700 hover:bg-gray-100 hover:text-gray-900"
          >
            #{taskId}
          </button>
          {shown && tone ? (
            <span className={cn("inline-flex items-center gap-1.5 rounded-full px-2 py-0.5 text-[11px] font-semibold ring-1", tone.chip)}>
              <span className={cn("h-1.5 w-1.5 rounded-full", tone.dot)} />
              {shown.state}
            </span>
          ) : null}
          {inQa !== undefined ? (
            <span
              className={cn(
                "rounded-full px-2 py-0.5 text-[11px] font-semibold ring-1",
                inQa ? "bg-emerald-500 text-white ring-emerald-500" : "bg-white text-gray-500 ring-gray-200",
              )}
              title={inQa ? "In the QA sheet — will be exported" : "Not in the QA sheet — left out of exports"}
            >
              {inQa ? "QA ✓" : "Not in QA"}
            </span>
          ) : null}

          <div className="ml-auto flex items-center gap-0.5">
            {position && position.index >= 0 ? (
              <div className="mr-1 flex items-center rounded-lg border border-gray-200 bg-white">
                <IconBtn onClick={onPrev} disabled={!onPrev || position.index <= 0} label="Previous task (k)">
                  <ChevronUp className="h-4 w-4" />
                </IconBtn>
                <span className="px-1 text-[11px] tabular-nums text-gray-500">
                  {position.index + 1}/{position.total}
                </span>
                <IconBtn onClick={onNext} disabled={!onNext || position.index >= position.total - 1} label="Next task (j)">
                  <ChevronDown className="h-4 w-4" />
                </IconBtn>
              </div>
            ) : null}
            <IconBtn onClick={copyLink} label="Copy link to this task">
              <Link2 className="h-4 w-4" />
            </IconBtn>
            {shown?.webUrl ? (
              <a
                href={shown.webUrl}
                target="_blank"
                rel="noopener noreferrer"
                title="Open in Azure DevOps"
                aria-label="Open in Azure DevOps"
                className="rounded-md p-1.5 text-gray-500 transition-colors hover:bg-blue-50 hover:text-blue-700"
              >
                <ExternalLink className="h-4 w-4" />
              </a>
            ) : null}
            <IconBtn onClick={onToggleWide} label={wide ? "Narrow panel" : "Wide panel"} className="hidden lg:inline-flex">
              {wide ? <Minimize2 className="h-4 w-4" /> : <Maximize2 className="h-4 w-4" />}
            </IconBtn>
            <IconBtn onClick={onClose} label="Close (Esc)">
              <X className="h-4 w-4" />
            </IconBtn>
          </div>
        </div>
        {shown ? (
          <h2 key={taskId} className="mt-2 text-[17px] font-semibold leading-snug text-gray-900 animate-in fade-in-0 duration-200">
            {shown.title}
          </h2>
        ) : null}
        {shown?.assignedTo?.displayName || shown?.iterationPath ? (
          <div className="mt-1 truncate text-xs text-gray-500">
            {shown.assignedTo?.displayName ?? "Unassigned"}
            {shown.iterationPath ? ` · ${shown.iterationPath.split("\\").slice(-1)[0]}` : ""}
          </div>
        ) : null}
      </div>

      <div ref={bodyRef} className="az-task-scroller min-h-0 flex-1 overflow-y-auto">
        {shown ? (
          <AzureTaskDetail
            key={taskId}
            task={shown}
            isDetailLoaded={Boolean(task)}
            isDetailLoading={isLoading}
            isDetailError={isError}
            onRetry={onRetry}
            inQa={inQa}
            tab={tab}
            onTabChange={setTab}
          />
        ) : (
          <AzureTaskRowExpansionPlaceholder taskId={taskId} isLoading={isLoading || !isError} isError={isError} onRetry={onRetry} />
        )}
      </div>

      <div className="hidden shrink-0 items-center gap-3 border-t border-gray-100 bg-gray-50/80 px-5 py-1.5 text-[10px] text-gray-500 lg:flex">
        <Kbd>j</Kbd>/<Kbd>k</Kbd> next / previous
        <span className="text-gray-300">·</span>
        <Kbd>1</Kbd>–<Kbd>5</Kbd> tabs
        <span className="text-gray-300">·</span>
        <Kbd>Esc</Kbd> close
      </div>
    </aside>
  )
}

function IconBtn({
  onClick,
  disabled,
  label,
  children,
  className,
}: {
  onClick?: () => void
  disabled?: boolean
  label: string
  children: React.ReactNode
  className?: string
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      title={label}
      aria-label={label}
      className={cn(
        "inline-flex items-center justify-center rounded-md p-1.5 text-gray-500 transition-colors hover:bg-gray-100 hover:text-gray-900 disabled:pointer-events-none disabled:opacity-30",
        className,
      )}
    >
      {children}
    </button>
  )
}

export function Kbd({ children }: { children: React.ReactNode }) {
  return (
    <kbd className="inline-flex h-4 min-w-[16px] items-center justify-center rounded border border-gray-200 bg-white px-1 font-mono text-[10px] font-semibold text-gray-600">
      {children}
    </kbd>
  )
}
