"use client"

/**
 * Full-screen preview for one document.
 *   Word (.docx)        docx-preview, rendered as pages with the file's own styles
 *   PDF                 the browser's PDF viewer (blob URL)
 *   Excel (.xlsx/.csv)  table per sheet (values only)
 *   Images              fit-to-screen, click to zoom
 *   Text / code         monospace view
 *   anything else       file card + Download
 * ← / → move between documents, Esc closes.
 */

import * as React from "react"
import { ChevronLeft, ChevronRight, Download, ExternalLink, Loader2, X, ZoomIn, ZoomOut } from "lucide-react"
import { toast } from "sonner"

import { cn } from "@/lib/utils"
import { documentKind, extensionOf, formatBytes, type DocumentItem } from "@/lib/documents"
import { KIND_STYLE, downloadDocument, signedUrl, timeAgo } from "./doc-ui"
import { readCsv, readXlsx, type SheetPreview } from "./xlsx-lite"

type Loaded =
  | { kind: "docx"; blob: Blob }
  | { kind: "pdf"; url: string }
  | { kind: "image"; url: string }
  | { kind: "sheets"; sheets: SheetPreview[] }
  | { kind: "text"; text: string }
  | { kind: "none"; reason: string }

const MAX_TEXT = 400_000

export function DocumentPreview({
  doc,
  onClose,
  onPrev,
  onNext,
  position,
}: {
  doc: DocumentItem
  onClose: () => void
  onPrev?: () => void
  onNext?: () => void
  position?: string
}) {
  const [state, setState] = React.useState<{ loading: boolean; error?: string; data?: Loaded }>({ loading: true })
  const kind = documentKind(doc.name)
  const ext = extensionOf(doc.name)
  const style = KIND_STYLE[kind]

  React.useEffect(() => {
    let cancelled = false
    let objectUrl: string | null = null
    setState({ loading: true })
    ;(async () => {
      try {
        let data: Loaded
        if (kind === "image") {
          data = { kind: "image", url: await signedUrl(doc.id) }
        } else if (kind === "pdf") {
          const blob = await (await fetch(await signedUrl(doc.id))).blob()
          objectUrl = URL.createObjectURL(new Blob([blob], { type: "application/pdf" }))
          data = { kind: "pdf", url: objectUrl }
        } else if (ext === "docx") {
          data = { kind: "docx", blob: await (await fetch(await signedUrl(doc.id))).blob() }
        } else if (ext === "xlsx" || ext === "xlsm") {
          const buf = await (await fetch(await signedUrl(doc.id))).arrayBuffer()
          data = { kind: "sheets", sheets: await readXlsx(buf) }
        } else if (ext === "csv") {
          const text = await (await fetch(await signedUrl(doc.id))).text()
          data = { kind: "sheets", sheets: [{ name: doc.name, rows: readCsv(text), truncated: false }] }
        } else if (kind === "text") {
          const text = await (await fetch(await signedUrl(doc.id))).text()
          data = { kind: "text", text: text.length > MAX_TEXT ? `${text.slice(0, MAX_TEXT)}\n\n… (truncated — download for the full file)` : text }
        } else {
          data = {
            kind: "none",
            reason:
              ext === "doc" || ext === "xls" || ext === "ppt"
                ? `Old .${ext} files can't be shown in the browser. Download it, or save it as .${ext}x to preview here.`
                : `${style.label} files can't be previewed in the browser — download to open.`,
          }
        }
        if (!cancelled) setState({ loading: false, data })
      } catch (e) {
        if (!cancelled) setState({ loading: false, error: e instanceof Error ? e.message : String(e) })
      }
    })()
    return () => {
      cancelled = true
      if (objectUrl) URL.revokeObjectURL(objectUrl)
    }
  }, [doc.id, doc.name, kind, ext, style.label])

  // Keyboard: Esc closes, ← / → step through the list.
  React.useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement | null
      if (t && (t.tagName === "INPUT" || t.tagName === "TEXTAREA")) return
      if (e.key === "Escape") onClose()
      else if (e.key === "ArrowLeft" && onPrev) onPrev()
      else if (e.key === "ArrowRight" && onNext) onNext()
    }
    window.addEventListener("keydown", onKey)
    const prevOverflow = document.body.style.overflow
    document.body.style.overflow = "hidden"
    return () => {
      window.removeEventListener("keydown", onKey)
      document.body.style.overflow = prevOverflow
    }
  }, [onClose, onPrev, onNext])

  const Icon = style.icon
  const openInTab = async () => {
    try {
      window.open(await signedUrl(doc.id), "_blank", "noopener,noreferrer")
    } catch (e) {
      toast.error(e instanceof Error ? e.message : String(e))
    }
  }
  const download = async () => {
    try {
      await downloadDocument(doc.id)
    } catch (e) {
      toast.error(e instanceof Error ? e.message : String(e))
    }
  }

  return (
    <div className="fixed inset-0 z-[90] flex flex-col bg-gray-950/80 backdrop-blur-sm animate-in fade-in duration-150" role="dialog" aria-modal="true" aria-label={`Preview ${doc.name}`}>
      {/* Toolbar */}
      <div className="flex shrink-0 items-center gap-3 border-b border-white/10 bg-gray-900/95 px-4 py-3 text-white">
        <div className={cn("flex h-10 w-10 shrink-0 items-center justify-center rounded-xl shadow", style.tile)}>
          <Icon className="h-5 w-5" />
        </div>
        <div className="min-w-0 flex-1">
          <div className="truncate text-base font-semibold" title={doc.name}>
            {doc.name}
          </div>
          <div className="truncate text-xs text-white/60">
            {style.label} · {formatBytes(doc.sizeBytes)} · {doc.folder}
            {doc.uploaderName ? ` · uploaded by ${doc.uploaderName}` : ""} · {timeAgo(doc.createdAt)}
          </div>
        </div>
        {position ? <span className="hidden text-xs tabular-nums text-white/50 sm:inline">{position}</span> : null}
        <ToolbarButton onClick={onPrev} disabled={!onPrev} label="Previous (←)">
          <ChevronLeft className="h-5 w-5" />
        </ToolbarButton>
        <ToolbarButton onClick={onNext} disabled={!onNext} label="Next (→)">
          <ChevronRight className="h-5 w-5" />
        </ToolbarButton>
        <span className="mx-1 h-6 w-px bg-white/15" />
        <ToolbarButton onClick={openInTab} label="Open in new tab">
          <ExternalLink className="h-[18px] w-[18px]" />
        </ToolbarButton>
        <button
          type="button"
          onClick={download}
          className="inline-flex items-center gap-2 rounded-lg bg-white px-3 py-2 text-sm font-semibold text-gray-900 shadow hover:bg-gray-100"
        >
          <Download className="h-4 w-4" />
          Download
        </button>
        <ToolbarButton onClick={onClose} label="Close (Esc)">
          <X className="h-5 w-5" />
        </ToolbarButton>
      </div>

      {/* Body */}
      <div className="relative min-h-0 flex-1 overflow-auto" onClick={(e) => e.target === e.currentTarget && onClose()}>
        {state.loading ? (
          <div className="flex h-full flex-col items-center justify-center gap-3 text-white/80">
            <Loader2 className="h-8 w-8 animate-spin" />
            <span className="text-sm">Opening {doc.name}…</span>
          </div>
        ) : state.error ? (
          <Fallback doc={doc} onDownload={download} message={`Couldn't open the preview: ${state.error}`} />
        ) : state.data ? (
          <Body data={state.data} doc={doc} onDownload={download} />
        ) : null}
      </div>
    </div>
  )
}

function ToolbarButton({ onClick, disabled, label, children }: { onClick?: () => void; disabled?: boolean; label: string; children: React.ReactNode }) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      title={label}
      aria-label={label}
      className="rounded-lg p-2 text-white/80 transition hover:bg-white/10 hover:text-white disabled:pointer-events-none disabled:opacity-30"
    >
      {children}
    </button>
  )
}

function Body({ data, doc, onDownload }: { data: Loaded; doc: DocumentItem; onDownload: () => void }) {
  switch (data.kind) {
    case "docx":
      return <DocxView blob={data.blob} onDownload={onDownload} doc={doc} />
    case "pdf":
      return <iframe src={data.url} title={doc.name} className="h-full w-full bg-white" />
    case "image":
      return <ImageView url={data.url} name={doc.name} />
    case "sheets":
      return <SheetsView sheets={data.sheets} />
    case "text":
      return (
        <div className="mx-auto my-6 max-w-5xl px-4">
          <pre className="overflow-auto whitespace-pre-wrap break-words rounded-2xl bg-white p-6 font-mono text-[13px] leading-relaxed text-gray-800 shadow-2xl">
            {data.text}
          </pre>
        </div>
      )
    default:
      return <Fallback doc={doc} onDownload={onDownload} message={data.reason} />
  }
}

function DocxView({ blob, doc, onDownload }: { blob: Blob; doc: DocumentItem; onDownload: () => void }) {
  const ref = React.useRef<HTMLDivElement | null>(null)
  const [error, setError] = React.useState<string | null>(null)
  React.useEffect(() => {
    let cancelled = false
    const el = ref.current
    if (!el) return
    el.innerHTML = ""
    import("docx-preview")
      .then(({ renderAsync }) =>
        renderAsync(blob, el, undefined, {
          className: "docx",
          inWrapper: true,
          breakPages: true,
          ignoreLastRenderedPageBreak: true,
          renderHeaders: true,
          renderFooters: true,
          useBase64URL: true,
        }),
      )
      .catch((e) => !cancelled && setError(e instanceof Error ? e.message : String(e)))
    return () => {
      cancelled = true
    }
  }, [blob])
  if (error) return <Fallback doc={doc} onDownload={onDownload} message={`This Word file couldn't be rendered: ${error}`} />
  return <div ref={ref} className="docx-host min-h-full py-6 [&_.docx-wrapper]:!bg-transparent [&_.docx-wrapper]:!p-0 [&_section.docx]:!mx-auto [&_section.docx]:!mb-6 [&_section.docx]:shadow-2xl" />
}

function ImageView({ url, name }: { url: string; name: string }) {
  const [zoom, setZoom] = React.useState(false)
  return (
    <div className={cn("flex min-h-full p-6", zoom ? "items-start justify-start" : "items-center justify-center")}>
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img
        src={url}
        alt={name}
        onClick={() => setZoom((z) => !z)}
        className={cn("rounded-lg shadow-2xl", zoom ? "max-w-none cursor-zoom-out" : "max-h-[calc(100vh-120px)] max-w-full cursor-zoom-in object-contain")}
      />
      <span className="pointer-events-none fixed bottom-5 right-6 inline-flex items-center gap-1.5 rounded-full bg-black/60 px-3 py-1.5 text-xs text-white/80">
        {zoom ? <ZoomOut className="h-3.5 w-3.5" /> : <ZoomIn className="h-3.5 w-3.5" />}
        Click the image to {zoom ? "fit to screen" : "zoom to 100%"}
      </span>
    </div>
  )
}

function SheetsView({ sheets }: { sheets: SheetPreview[] }) {
  const [active, setActive] = React.useState(0)
  const sheet = sheets[active]
  if (!sheet) return <div className="p-10 text-center text-white/70">This workbook has no sheets.</div>
  const width = Math.max(1, ...sheet.rows.map((r) => r.length))
  const colName = (i: number) => {
    let s = ""
    for (let n = i + 1; n > 0; n = Math.floor((n - 1) / 26)) s = String.fromCharCode(65 + ((n - 1) % 26)) + s
    return s
  }
  return (
    <div className="mx-auto my-6 flex max-w-[95vw] flex-col overflow-hidden rounded-2xl bg-white shadow-2xl">
      {sheets.length > 1 ? (
        <div className="flex gap-1 overflow-x-auto border-b border-gray-200 bg-gray-50 px-2 pt-2">
          {sheets.map((s, i) => (
            <button
              key={s.name + i}
              type="button"
              onClick={() => setActive(i)}
              className={cn(
                "whitespace-nowrap rounded-t-lg px-3 py-1.5 text-sm font-medium",
                i === active ? "bg-white text-emerald-700 shadow-[0_-1px_0_0_#10b981_inset]" : "text-gray-600 hover:bg-white/70",
              )}
            >
              {s.name}
            </button>
          ))}
        </div>
      ) : null}
      <div className="max-h-[calc(100vh-170px)] overflow-auto">
        <table className="border-separate border-spacing-0 text-[13px]">
          <thead className="sticky top-0 z-10">
            <tr>
              <th className="sticky left-0 z-20 border-b border-r border-gray-200 bg-gray-100 px-2 py-1" />
              {Array.from({ length: width }, (_, i) => (
                <th key={i} className="min-w-[90px] border-b border-r border-gray-200 bg-gray-100 px-2 py-1 text-xs font-semibold text-gray-500">
                  {colName(i)}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {sheet.rows.map((r, ri) => (
              <tr key={ri} className="hover:bg-emerald-50/50">
                <td className="sticky left-0 border-b border-r border-gray-200 bg-gray-50 px-2 py-1 text-right text-xs text-gray-400">{ri + 1}</td>
                {Array.from({ length: width }, (_, ci) => (
                  <td key={ci} className="max-w-[320px] truncate border-b border-r border-gray-100 px-2 py-1 text-gray-800" title={r[ci] ?? ""}>
                    {r[ci] ?? ""}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
        {sheet.rows.length === 0 ? <div className="p-8 text-center text-sm text-gray-500">This sheet is empty.</div> : null}
      </div>
      {sheet.truncated ? <div className="border-t border-gray-200 bg-amber-50 px-4 py-2 text-xs text-amber-800">Showing the first 500 rows / 50 columns — download for the full file.</div> : null}
    </div>
  )
}

function Fallback({ doc, message, onDownload }: { doc: DocumentItem; message: string; onDownload: () => void }) {
  const style = KIND_STYLE[documentKind(doc.name)]
  const Icon = style.icon
  return (
    <div className="flex h-full items-center justify-center p-6">
      <div className="w-full max-w-md rounded-2xl bg-white p-8 text-center shadow-2xl">
        <div className={cn("mx-auto mb-4 flex h-16 w-16 items-center justify-center rounded-2xl shadow", style.tile)}>
          <Icon className="h-8 w-8" />
        </div>
        <div className="truncate text-lg font-semibold text-gray-900" title={doc.name}>
          {doc.name}
        </div>
        <div className="mt-1 text-sm text-gray-500">
          {style.label} · {formatBytes(doc.sizeBytes)}
        </div>
        <p className="mt-4 text-sm text-gray-600">{message}</p>
        <button
          type="button"
          onClick={onDownload}
          className="mt-6 inline-flex items-center gap-2 rounded-xl bg-gradient-to-r from-purple-600 to-indigo-600 px-5 py-2.5 text-sm font-semibold text-white shadow-md hover:from-purple-700 hover:to-indigo-700"
        >
          <Download className="h-4 w-4" />
          Download
        </button>
      </div>
    </div>
  )
}
