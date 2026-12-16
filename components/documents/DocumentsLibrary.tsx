"use client"

/**
 * DocumentsLibrary — the "Documents" tab of the Snippets screen.
 *
 * Upload (drag & drop or browse, several at once, with progress), folders,
 * type filter, search, grid / list view, preview (DocumentPreview),
 * download, rename / move, delete. Files are uploaded straight to private
 * Supabase Storage via signed URLs; see lib/documents.ts.
 */

import * as React from "react"
import useSWR from "swr"
import { useSession } from "next-auth/react"
import {
  AlertTriangle,
  CheckCircle2,
  Code2,
  Download,
  Eye,
  FolderOpen,
  Grid3X3,
  List,
  Loader2,
  MoreVertical,
  Pencil,
  Search,
  Trash2,
  UploadCloud,
  X,
} from "lucide-react"
import { toast } from "sonner"

import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { ConfirmDialog } from "@/components/ui/confirm-dialog"
import { cn } from "@/lib/utils"
import {
  ALLOWED_EXTENSIONS,
  DEFAULT_FOLDER,
  MAX_DOCUMENT_BYTES,
  documentKind,
  formatBytes,
  isAllowedDocument,
  type DocumentItem,
  type DocumentKind,
} from "@/lib/documents"
import { KIND_STYLE, downloadDocument, timeAgo } from "./doc-ui"
import { DocumentPreview } from "./DocumentPreview"

type ListResponse = { items: DocumentItem[] }

const fetcher = async (url: string): Promise<ListResponse> => {
  const res = await fetch(url, { cache: "no-store" })
  const body = await res.json().catch(() => ({}))
  if (!res.ok) {
    const err = new Error(body.error ?? `Request failed (${res.status})`) as Error & { setupPending?: boolean }
    err.setupPending = Boolean(body.setupPending)
    throw err
  }
  return body as ListResponse
}

interface UploadJob {
  key: string
  name: string
  size: number
  progress: number
  status: "uploading" | "saving" | "done" | "error"
  error?: string
}

type ViewMode = "grid" | "list"
const KIND_FILTERS: Array<{ value: DocumentKind | "all"; label: string }> = [
  { value: "all", label: "All" },
  { value: "word", label: "Word" },
  { value: "pdf", label: "PDF" },
  { value: "excel", label: "Excel" },
  { value: "powerpoint", label: "PowerPoint" },
  { value: "image", label: "Images" },
  { value: "text", label: "Text" },
  { value: "other", label: "Other" },
]

/** PUT the file to the signed URL with upload progress. */
function putWithProgress(url: string, file: File, onProgress: (pct: number) => void): Promise<void> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest()
    xhr.open("PUT", url)
    xhr.setRequestHeader("content-type", file.type || "application/octet-stream")
    xhr.setRequestHeader("x-upsert", "false")
    xhr.upload.onprogress = (e) => e.lengthComputable && onProgress(Math.round((e.loaded / e.total) * 100))
    xhr.onload = () => {
      if (xhr.status >= 200 && xhr.status < 300) resolve()
      else {
        let msg = `Upload failed (${xhr.status})`
        try {
          msg = JSON.parse(xhr.responseText)?.message ?? msg
        } catch {
          /* keep default */
        }
        reject(new Error(msg))
      }
    }
    xhr.onerror = () => reject(new Error("Network error during upload"))
    xhr.send(file)
  })
}

export function DocumentsLibrary({ onBack }: { onBack?: () => void } = {}) {
  const { data: session } = useSession()
  const isSignedIn = Boolean(session?.user)
  const { data, error, isLoading, mutate } = useSWR<ListResponse>(isSignedIn ? "/api/documents" : null, fetcher, {
    revalidateOnFocus: false,
  })
  const docs = React.useMemo(() => data?.items ?? [], [data])
  const setupPending = Boolean((error as { setupPending?: boolean } | undefined)?.setupPending)

  const [query, setQuery] = React.useState("")
  const [folder, setFolder] = React.useState<string | null>(null)
  const [kindFilter, setKindFilter] = React.useState<DocumentKind | "all">("all")
  const [view, setView] = React.useState<ViewMode>("grid")
  const [uploadFolder, setUploadFolder] = React.useState(DEFAULT_FOLDER)
  const [jobs, setJobs] = React.useState<UploadJob[]>([])
  const [dragging, setDragging] = React.useState(false)
  const [previewId, setPreviewId] = React.useState<string | null>(null)
  const [editing, setEditing] = React.useState<DocumentItem | null>(null)
  const [pendingDelete, setPendingDelete] = React.useState<DocumentItem | null>(null)
  const [deleting, setDeleting] = React.useState(false)
  const fileInput = React.useRef<HTMLInputElement | null>(null)
  const dragDepth = React.useRef(0)

  React.useEffect(() => {
    try {
      const v = window.localStorage.getItem("docs-view")
      if (v === "grid" || v === "list") setView(v)
    } catch {
      /* ignore */
    }
  }, [])
  const changeView = (v: ViewMode) => {
    setView(v)
    try {
      window.localStorage.setItem("docs-view", v)
    } catch {
      /* ignore */
    }
  }

  const folders = React.useMemo(() => {
    const m = new Map<string, number>()
    for (const d of docs) m.set(d.folder, (m.get(d.folder) ?? 0) + 1)
    return Array.from(m.entries()).sort((a, b) => a[0].localeCompare(b[0]))
  }, [docs])

  const totalBytes = React.useMemo(() => docs.reduce((n, d) => n + d.sizeBytes, 0), [docs])

  const filtered = React.useMemo(() => {
    const needle = query.trim().toLowerCase()
    return docs.filter((d) => {
      if (folder && d.folder !== folder) return false
      if (kindFilter !== "all") {
        const k = documentKind(d.name)
        if (kindFilter === "other" ? !["other", "archive"].includes(k) : k !== kindFilter) return false
      }
      if (!needle) return true
      return [d.name, d.folder, d.description ?? "", d.uploaderName ?? ""].some((s) => s.toLowerCase().includes(needle))
    })
  }, [docs, folder, kindFilter, query])

  const previewIndex = previewId ? filtered.findIndex((d) => d.id === previewId) : -1
  const previewDoc = previewIndex >= 0 ? filtered[previewIndex] : previewId ? docs.find((d) => d.id === previewId) ?? null : null

  // ---------------------------------------------------------------- upload
  const uploadFiles = React.useCallback(
    async (files: File[]) => {
      if (!files.length) return
      const target = (folder ?? uploadFolder).trim() || DEFAULT_FOLDER
      const accepted: Array<{ file: File; key: string }> = []
      const rejected: string[] = []
      for (const f of files) {
        if (!isAllowedDocument(f.name)) rejected.push(`${f.name} (type not allowed)`)
        else if (f.size > MAX_DOCUMENT_BYTES) rejected.push(`${f.name} (over ${formatBytes(MAX_DOCUMENT_BYTES)})`)
        else accepted.push({ file: f, key: `${Date.now()}-${Math.random().toString(36).slice(2)}` })
      }
      if (rejected.length) toast.error(`Skipped: ${rejected.join(", ")}`)
      if (!accepted.length) return
      setJobs((j) => [...accepted.map(({ file, key }) => ({ key, name: file.name, size: file.size, progress: 0, status: "uploading" as const })), ...j])
      const update = (key: string, patch: Partial<UploadJob>) => setJobs((j) => j.map((x) => (x.key === key ? { ...x, ...patch } : x)))

      let ok = 0
      // Three at a time keeps big batches moving without flooding the network.
      const queue = [...accepted]
      const worker = async () => {
        for (let item = queue.shift(); item; item = queue.shift()) {
          const { file, key } = item
          try {
            const res = await fetch("/api/documents/upload-url", {
              method: "POST",
              headers: { "content-type": "application/json" },
              body: JSON.stringify({ name: file.name, size: file.size }),
            })
            const signed = await res.json().catch(() => ({}))
            if (!res.ok) throw new Error(signed.error ?? `Could not start the upload (${res.status})`)
            await putWithProgress(signed.signedUrl, file, (p) => update(key, { progress: p }))
            update(key, { status: "saving", progress: 100 })
            const save = await fetch("/api/documents", {
              method: "POST",
              headers: { "content-type": "application/json" },
              body: JSON.stringify({ path: signed.path, name: file.name, folder: target }),
            })
            const saved = await save.json().catch(() => ({}))
            if (!save.ok) throw new Error(saved.error ?? `Save failed (${save.status})`)
            update(key, { status: "done" })
            ok += 1
            await mutate((cur) => ({ items: [saved as DocumentItem, ...(cur?.items ?? [])] }), { revalidate: false })
          } catch (e) {
            update(key, { status: "error", error: e instanceof Error ? e.message : String(e) })
          }
        }
      }
      await Promise.all([worker(), worker(), worker()])
      if (ok) toast.success(`${ok} document${ok === 1 ? "" : "s"} uploaded to “${target}”`)
      // Clear finished rows after a moment; keep errors visible.
      setTimeout(() => setJobs((j) => j.filter((x) => x.status !== "done")), 4000)
    },
    [folder, uploadFolder, mutate],
  )

  const onDrop = (e: React.DragEvent) => {
    e.preventDefault()
    dragDepth.current = 0
    setDragging(false)
    void uploadFiles(Array.from(e.dataTransfer.files ?? []))
  }

  // ---------------------------------------------------------------- actions
  const doDownload = async (d: DocumentItem) => {
    try {
      await downloadDocument(d.id)
    } catch (e) {
      toast.error(e instanceof Error ? e.message : String(e))
    }
  }
  const confirmDelete = async () => {
    if (!pendingDelete) return
    setDeleting(true)
    try {
      const res = await fetch(`/api/documents/${pendingDelete.id}`, { method: "DELETE" })
      const body = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(body.error ?? `Delete failed (${res.status})`)
      await mutate((cur) => ({ items: (cur?.items ?? []).filter((x) => x.id !== pendingDelete.id) }), { revalidate: false })
      if (previewId === pendingDelete.id) setPreviewId(null)
      toast.success(`Deleted ${pendingDelete.name}`)
      setPendingDelete(null)
    } catch (e) {
      toast.error(e instanceof Error ? e.message : String(e))
    } finally {
      setDeleting(false)
    }
  }
  const saveEdit = async (d: DocumentItem, patch: { name: string; folder: string; description: string }) => {
    const res = await fetch(`/api/documents/${d.id}`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(patch),
    })
    const body = await res.json().catch(() => ({}))
    if (!res.ok) throw new Error(body.error ?? `Update failed (${res.status})`)
    await mutate((cur) => ({ items: (cur?.items ?? []).map((x) => (x.id === d.id ? (body as DocumentItem) : x)) }), { revalidate: false })
    toast.success("Saved")
  }

  const activeJobs = jobs.filter((j) => j.status === "uploading" || j.status === "saving").length

  // ---------------------------------------------------------------- render
  return (
    <div
      className="relative"
      onDragEnter={(e) => {
        if (!e.dataTransfer.types.includes("Files")) return
        dragDepth.current += 1
        setDragging(true)
      }}
      onDragLeave={() => {
        dragDepth.current = Math.max(0, dragDepth.current - 1)
        if (dragDepth.current === 0) setDragging(false)
      }}
      onDragOver={(e) => e.dataTransfer.types.includes("Files") && e.preventDefault()}
      onDrop={onDrop}
    >
      <input
        ref={fileInput}
        type="file"
        multiple
        className="hidden"
        accept={ALLOWED_EXTENSIONS.map((x) => `.${x}`).join(",")}
        onChange={(e) => {
          void uploadFiles(Array.from(e.target.files ?? []))
          e.target.value = ""
        }}
      />

      {/* Header card — same look as the snippets search card */}
      <div className="mb-4 rounded-2xl border-2 border-purple-200 bg-gradient-to-br from-purple-50 via-indigo-50 to-blue-50 px-5 py-4 shadow-lg">
        <div className="mb-3 flex flex-wrap items-center gap-4">
          <div className="flex h-11 w-11 items-center justify-center rounded-xl bg-gradient-to-r from-purple-600 via-indigo-600 to-blue-600 text-white shadow-lg">
            <FolderOpen className="h-6 w-6" />
          </div>
          <div className="min-w-[220px] flex-1">
            <h3 className="text-xl font-bold text-gray-900">Documents</h3>
            <p className="text-sm text-gray-700">Upload Word, PDF, Excel, PowerPoint, images and text files — preview them right here.</p>
          </div>
          <div className="flex flex-wrap items-center gap-3">
            <Stat value={docs.length} label="Documents" tone="text-purple-600 border-purple-200" loading={isLoading} />
            <Stat value={folders.length} label="Folders" tone="text-indigo-600 border-indigo-200" loading={isLoading} />
            <Stat value={formatBytes(totalBytes)} label="Stored" tone="text-blue-600 border-blue-200" loading={isLoading} />
            {onBack ? (
              <Button
                variant="outline"
                size="sm"
                onClick={onBack}
                className="gap-2 border-purple-300 bg-white/70 text-purple-700 shadow-sm backdrop-blur-sm hover:bg-purple-100"
              >
                <Code2 className="h-4 w-4" />
                Snippets
              </Button>
            ) : null}
            <Button
              size="sm"
              onClick={() => fileInput.current?.click()}
              disabled={setupPending}
              className="gap-2 bg-gradient-to-r from-purple-600 to-indigo-600 text-white shadow-md hover:from-purple-700 hover:to-indigo-700"
            >
              <UploadCloud className="h-4 w-4" />
              Upload
            </Button>
          </div>
        </div>

        {/* Drop zone — one slim row, folder picker on the right */}
        <div className="flex flex-wrap items-center gap-3 rounded-xl border-2 border-dashed border-purple-300 bg-white/70 px-4 py-2.5 transition hover:border-purple-500">
          <button
            type="button"
            onClick={() => fileInput.current?.click()}
            disabled={setupPending}
            className="group flex min-w-[260px] flex-1 items-center gap-3 text-left disabled:cursor-not-allowed disabled:opacity-60"
          >
            <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-purple-100 text-purple-600 transition group-hover:scale-110">
              <UploadCloud className="h-5 w-5" />
            </span>
            <span className="min-w-0">
              <span className="block text-sm font-semibold text-gray-800">
                Drag &amp; drop files here, or <span className="text-purple-700 underline decoration-purple-300 underline-offset-2">browse</span>
              </span>
              <span className="block truncate text-xs text-gray-500">
                Word, PDF, Excel, PowerPoint, images, text · up to {formatBytes(MAX_DOCUMENT_BYTES)} each · several at once
              </span>
            </span>
          </button>
          <div className="flex items-center gap-2 text-sm">
            <span className="whitespace-nowrap text-gray-600">Folder:</span>
            {folder ? (
              <span className="rounded-lg bg-purple-600 px-2.5 py-1 text-xs font-medium text-white">{folder}</span>
            ) : (
              <>
                <Input
                  value={uploadFolder}
                  onChange={(e) => setUploadFolder(e.target.value)}
                  list="doc-folders"
                  placeholder={DEFAULT_FOLDER}
                  title="Pick a folder, or type a new name to create one"
                  className="h-8 w-48 bg-white text-sm"
                  aria-label="Upload into folder"
                />
                <datalist id="doc-folders">
                  {folders.map(([f]) => (
                    <option key={f} value={f} />
                  ))}
                </datalist>
              </>
            )}
          </div>
        </div>

        {/* Upload queue */}
        {jobs.length ? (
          <ul className="mt-4 space-y-2">
            {jobs.map((j) => (
              <li key={j.key} className="flex items-center gap-3 rounded-xl border border-gray-200 bg-white px-3 py-2 shadow-sm">
                <KindTile name={j.name} size="sm" />
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-2">
                    <span className="truncate text-sm font-medium text-gray-900">{j.name}</span>
                    <span className="shrink-0 text-xs text-gray-500">{formatBytes(j.size)}</span>
                  </div>
                  {j.status === "error" ? (
                    <div className="truncate text-xs text-red-600">{j.error}</div>
                  ) : (
                    <div className="mt-1 h-1.5 overflow-hidden rounded-full bg-gray-100">
                      <div
                        className={cn("h-full rounded-full transition-all", j.status === "done" ? "bg-emerald-500" : "bg-gradient-to-r from-purple-500 to-indigo-500")}
                        style={{ width: `${j.progress}%` }}
                      />
                    </div>
                  )}
                </div>
                <span className="shrink-0 text-xs text-gray-500">
                  {j.status === "uploading" ? (
                    `${j.progress}%`
                  ) : j.status === "saving" ? (
                    <Loader2 className="h-4 w-4 animate-spin text-purple-600" />
                  ) : j.status === "done" ? (
                    <CheckCircle2 className="h-4 w-4 text-emerald-600" />
                  ) : (
                    <button type="button" onClick={() => setJobs((x) => x.filter((y) => y.key !== j.key))} aria-label="Dismiss" className="rounded p-1 hover:bg-gray-100">
                      <X className="h-4 w-4" />
                    </button>
                  )}
                </span>
              </li>
            ))}
          </ul>
        ) : null}
      </div>

      {setupPending ? (
        <div className="mb-6 flex items-start gap-3 rounded-2xl border border-amber-200 bg-amber-50 p-4 text-sm text-amber-900">
          <AlertTriangle className="mt-0.5 h-5 w-5 shrink-0" />
          <div>
            <div className="font-semibold">Documents aren&apos;t set up yet</div>
            The database migration <code className="rounded bg-amber-100 px-1">20261217000000_documents.sql</code> has to be applied once (it creates the
            <code className="mx-1 rounded bg-amber-100 px-1">documents</code> table and the private storage bucket).
          </div>
        </div>
      ) : error ? (
        <div className="mb-6 rounded-2xl border border-red-200 bg-red-50 p-4 text-sm text-red-800">
          Couldn&apos;t load documents: {error.message}{" "}
          <button type="button" onClick={() => mutate()} className="font-semibold underline">
            Retry
          </button>
        </div>
      ) : null}

      {/* Toolbar: search, type chips, folders, view */}
      <div className="mb-4 space-y-3">
        <div className="flex flex-wrap items-center gap-3">
          <div className="relative min-w-[240px] flex-1">
            <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-purple-500" />
            <Input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search documents by name, folder or uploader…"
              className="h-10 rounded-xl border-2 border-purple-200 bg-white pl-9 pr-9 focus:border-purple-500"
            />
            {query ? (
              <button type="button" onClick={() => setQuery("")} aria-label="Clear search" className="absolute right-2 top-1/2 -translate-y-1/2 rounded p-1 text-purple-600 hover:bg-purple-100">
                <X className="h-4 w-4" />
              </button>
            ) : null}
          </div>
          <div className="flex flex-wrap items-center gap-1.5">
            {KIND_FILTERS.map((k) => (
              <button
                key={k.value}
                type="button"
                onClick={() => setKindFilter(k.value)}
                className={cn(
                  "rounded-full px-3 py-1.5 text-xs font-semibold transition",
                  kindFilter === k.value ? "bg-purple-600 text-white shadow" : "bg-white text-gray-600 ring-1 ring-gray-200 hover:ring-purple-300",
                )}
              >
                {k.label}
              </button>
            ))}
          </div>
          <div className="flex items-center overflow-hidden rounded-xl border-2 border-gray-200 bg-gray-50">
            {(["grid", "list"] as const).map((v) => (
              <button
                key={v}
                type="button"
                onClick={() => changeView(v)}
                aria-label={v === "grid" ? "Grid view" : "List view"}
                className={cn("p-2.5 transition", view === v ? "bg-gradient-to-r from-purple-500 to-indigo-500 text-white shadow-md" : "text-gray-500 hover:bg-gray-100")}
              >
                {v === "grid" ? <Grid3X3 className="h-4 w-4" /> : <List className="h-4 w-4" />}
              </button>
            ))}
          </div>
        </div>
        {folders.length ? (
          <div className="flex flex-wrap items-center gap-2">
            <FolderChip active={!folder} onClick={() => setFolder(null)} label="All folders" count={docs.length} />
            {folders.map(([f, n]) => (
              <FolderChip key={f} active={folder === f} onClick={() => setFolder(folder === f ? null : f)} label={f} count={n} />
            ))}
          </div>
        ) : null}
      </div>

      {/* Results */}
      {isLoading ? (
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
          {Array.from({ length: 8 }, (_, i) => (
            <div key={i} className="h-[180px] animate-pulse rounded-2xl border border-gray-200 bg-gray-100" />
          ))}
        </div>
      ) : filtered.length === 0 ? (
        <div className="flex flex-col items-center gap-3 rounded-2xl border-2 border-dashed border-gray-200 bg-white py-16 text-center">
          <FolderOpen className="h-10 w-10 text-gray-300" />
          <div className="text-base font-semibold text-gray-700">{docs.length ? "No documents match" : "No documents yet"}</div>
          <div className="text-sm text-gray-500">
            {docs.length ? "Try another search, type or folder." : "Drop files anywhere on this page or use Upload to add the first one."}
          </div>
        </div>
      ) : view === "grid" ? (
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
          {filtered.map((d) => (
            <DocCard
              key={d.id}
              doc={d}
              onOpen={() => setPreviewId(d.id)}
              onDownload={() => doDownload(d)}
              onEdit={() => setEditing(d)}
              onDelete={() => setPendingDelete(d)}
            />
          ))}
        </div>
      ) : (
        <div className="overflow-hidden rounded-2xl border border-gray-200 bg-white shadow-sm">
          <table className="w-full text-sm">
            <thead className="bg-gray-50 text-left text-xs font-semibold uppercase tracking-wider text-gray-500">
              <tr>
                <th className="px-4 py-3">Name</th>
                <th className="px-4 py-3">Folder</th>
                <th className="hidden px-4 py-3 md:table-cell">Size</th>
                <th className="hidden px-4 py-3 lg:table-cell">Uploaded</th>
                <th className="px-4 py-3 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-gray-100">
              {filtered.map((d) => (
                <tr key={d.id} className="group cursor-pointer hover:bg-purple-50/40" onClick={() => setPreviewId(d.id)}>
                  <td className="px-4 py-3">
                    <div className="flex items-center gap-3">
                      <KindTile name={d.name} size="sm" />
                      <div className="min-w-0">
                        <div className="truncate font-medium text-gray-900 group-hover:text-purple-700">{d.name}</div>
                        {d.description ? <div className="truncate text-xs text-gray-500">{d.description}</div> : null}
                      </div>
                    </div>
                  </td>
                  <td className="px-4 py-3 text-gray-600">{d.folder}</td>
                  <td className="hidden px-4 py-3 text-gray-600 md:table-cell">{formatBytes(d.sizeBytes)}</td>
                  <td className="hidden px-4 py-3 text-gray-600 lg:table-cell">
                    {timeAgo(d.createdAt)}
                    {d.uploaderName ? <span className="text-gray-400"> · {d.uploaderName}</span> : null}
                  </td>
                  <td className="px-4 py-3" onClick={(e) => e.stopPropagation()}>
                    <RowActions doc={d} onOpen={() => setPreviewId(d.id)} onDownload={() => doDownload(d)} onEdit={() => setEditing(d)} onDelete={() => setPendingDelete(d)} />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {/* Whole-area drop overlay */}
      {dragging ? (
        <div className="pointer-events-none fixed inset-0 z-[80] flex items-center justify-center bg-purple-900/30 backdrop-blur-[2px]">
          <div className="rounded-3xl border-4 border-dashed border-white bg-purple-600/90 px-12 py-10 text-center text-white shadow-2xl">
            <UploadCloud className="mx-auto mb-3 h-12 w-12" />
            <div className="text-xl font-bold">Drop to upload</div>
            <div className="text-sm text-white/80">into “{folder ?? (uploadFolder.trim() || DEFAULT_FOLDER)}”</div>
          </div>
        </div>
      ) : null}
      {activeJobs ? (
        <div className="fixed bottom-6 left-1/2 z-[70] -translate-x-1/2 rounded-full bg-gray-900 px-4 py-2 text-sm text-white shadow-xl">
          <Loader2 className="mr-2 inline h-4 w-4 animate-spin" />
          Uploading {activeJobs} file{activeJobs === 1 ? "" : "s"}…
        </div>
      ) : null}

      {previewDoc ? (
        <DocumentPreview
          doc={previewDoc}
          onClose={() => setPreviewId(null)}
          onPrev={previewIndex > 0 ? () => setPreviewId(filtered[previewIndex - 1].id) : undefined}
          onNext={previewIndex >= 0 && previewIndex < filtered.length - 1 ? () => setPreviewId(filtered[previewIndex + 1].id) : undefined}
          position={previewIndex >= 0 ? `${previewIndex + 1} / ${filtered.length}` : undefined}
        />
      ) : null}

      {editing ? (
        <EditDialog
          doc={editing}
          folders={folders.map(([f]) => f)}
          onClose={() => setEditing(null)}
          onSave={async (patch) => {
            await saveEdit(editing, patch)
            setEditing(null)
          }}
        />
      ) : null}

      <ConfirmDialog
        open={pendingDelete != null}
        onOpenChange={(o) => !o && !deleting && setPendingDelete(null)}
        title="Delete this document?"
        description={
          pendingDelete ? (
            <>
              <strong>{pendingDelete.name}</strong> will be removed for everyone. This can&apos;t be undone.
            </>
          ) : null
        }
        confirmLabel="Delete"
        destructive
        busy={deleting}
        onConfirm={confirmDelete}
      />
    </div>
  )
}

// ------------------------------------------------------------------ pieces

function Stat({ value, label, tone, loading }: { value: React.ReactNode; label: string; tone: string; loading?: boolean }) {
  return (
    <div className={cn("flex items-center gap-3 rounded-lg border bg-white/70 px-4 py-1 backdrop-blur-sm", tone.split(" ")[1])}>
      {loading ? <div className="h-5 w-6 animate-pulse rounded bg-gray-200" /> : <div className={cn("text-lg font-bold", tone.split(" ")[0])}>{value}</div>}
      <div className="text-sm text-gray-600">{label}</div>
    </div>
  )
}

function FolderChip({ active, onClick, label, count }: { active: boolean; onClick: () => void; label: string; count: number }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={cn(
        "inline-flex items-center gap-2 rounded-xl border-2 px-3 py-1.5 text-sm font-medium transition",
        active ? "border-purple-500 bg-purple-600 text-white shadow" : "border-purple-200 bg-white text-gray-700 hover:border-purple-300 hover:bg-purple-50",
      )}
    >
      <FolderOpen className="h-4 w-4" />
      {label}
      <span className={cn("rounded-full px-1.5 text-xs", active ? "bg-white/20" : "bg-purple-100 text-purple-700")}>{count}</span>
    </button>
  )
}

function KindTile({ name, size = "md" }: { name: string; size?: "sm" | "md" }) {
  const s = KIND_STYLE[documentKind(name)]
  const Icon = s.icon
  return (
    <div className={cn("flex shrink-0 items-center justify-center rounded-xl shadow-sm", s.tile, size === "sm" ? "h-9 w-9" : "h-12 w-12")}>
      <Icon className={size === "sm" ? "h-4 w-4" : "h-6 w-6"} />
    </div>
  )
}

function DocCard({
  doc,
  onOpen,
  onDownload,
  onEdit,
  onDelete,
}: {
  doc: DocumentItem
  onOpen: () => void
  onDownload: () => void
  onEdit: () => void
  onDelete: () => void
}) {
  const kind = documentKind(doc.name)
  const s = KIND_STYLE[kind]
  const ext = doc.name.split(".").pop()?.toUpperCase() ?? ""
  return (
    <div
      role="button"
      tabIndex={0}
      onClick={onOpen}
      onKeyDown={(e) => (e.key === "Enter" || e.key === " ") && (e.preventDefault(), onOpen())}
      className="group relative flex cursor-pointer flex-col rounded-2xl border-2 border-gray-100 bg-white p-4 shadow-sm transition-all hover:-translate-y-0.5 hover:border-purple-300 hover:shadow-lg focus:outline-none focus-visible:ring-4 focus-visible:ring-purple-200"
    >
      <div className="mb-3 flex items-start gap-3">
        <KindTile name={doc.name} />
        <div className="min-w-0 flex-1">
          <div className="line-clamp-2 break-words font-semibold leading-snug text-gray-900 group-hover:text-purple-700" title={doc.name}>
            {doc.name}
          </div>
          <div className="mt-1 flex flex-wrap items-center gap-1.5">
            <span className={cn("rounded-full px-2 py-0.5 text-[11px] font-semibold ring-1", s.chip)}>{ext || s.label}</span>
            <span className="text-xs text-gray-500">{formatBytes(doc.sizeBytes)}</span>
          </div>
        </div>
        <div onClick={(e) => e.stopPropagation()}>
          <MenuButton doc={doc} onDownload={onDownload} onEdit={onEdit} onDelete={onDelete} />
        </div>
      </div>
      {doc.description ? <p className="mb-3 line-clamp-2 text-xs text-gray-600">{doc.description}</p> : null}
      <div className="mt-auto flex items-center justify-between gap-2 border-t border-gray-100 pt-3 text-xs text-gray-500">
        <span className="inline-flex min-w-0 items-center gap-1 truncate">
          <FolderOpen className="h-3.5 w-3.5 shrink-0 text-purple-400" />
          <span className="truncate">{doc.folder}</span>
        </span>
        <span className="shrink-0" title={new Date(doc.createdAt).toLocaleString()}>
          {timeAgo(doc.createdAt)}
          {doc.uploaderName ? ` · ${doc.uploaderName}` : ""}
        </span>
      </div>
      <div className="pointer-events-none absolute inset-x-4 bottom-12 flex justify-center opacity-0 transition group-hover:opacity-100">
        <span className="inline-flex items-center gap-1.5 rounded-full bg-gray-900/85 px-3 py-1 text-xs font-medium text-white shadow">
          <Eye className="h-3.5 w-3.5" /> Preview
        </span>
      </div>
    </div>
  )
}

function MenuButton({ doc, onDownload, onEdit, onDelete }: { doc: DocumentItem; onDownload: () => void; onEdit: () => void; onDelete: () => void }) {
  const [open, setOpen] = React.useState(false)
  const ref = React.useRef<HTMLDivElement | null>(null)
  React.useEffect(() => {
    if (!open) return
    const close = (e: MouseEvent) => !ref.current?.contains(e.target as Node) && setOpen(false)
    document.addEventListener("mousedown", close)
    return () => document.removeEventListener("mousedown", close)
  }, [open])
  const item = "flex w-full items-center gap-2 rounded-md px-3 py-2 text-left text-sm hover:bg-gray-50"
  return (
    <div ref={ref} className="relative">
      <button type="button" onClick={() => setOpen((o) => !o)} aria-label="More actions" className="rounded-lg p-1.5 text-gray-400 hover:bg-gray-100 hover:text-gray-700">
        <MoreVertical className="h-4 w-4" />
      </button>
      {open ? (
        <div className="absolute right-0 z-30 mt-1 w-44 rounded-xl border border-gray-200 bg-white p-1 shadow-xl">
          <button type="button" className={item} onClick={() => (setOpen(false), onDownload())}>
            <Download className="h-4 w-4 text-gray-500" /> Download
          </button>
          {doc.canManage ? (
            <>
              <button type="button" className={item} onClick={() => (setOpen(false), onEdit())}>
                <Pencil className="h-4 w-4 text-gray-500" /> Rename / move
              </button>
              <button type="button" className={cn(item, "text-red-600 hover:bg-red-50")} onClick={() => (setOpen(false), onDelete())}>
                <Trash2 className="h-4 w-4" /> Delete
              </button>
            </>
          ) : null}
        </div>
      ) : null}
    </div>
  )
}

function RowActions({ doc, onOpen, onDownload, onEdit, onDelete }: { doc: DocumentItem; onOpen: () => void; onDownload: () => void; onEdit: () => void; onDelete: () => void }) {
  const btn = "rounded-lg p-1.5 text-gray-400 transition hover:bg-gray-100 hover:text-gray-800"
  return (
    <div className="flex items-center justify-end gap-1">
      <button type="button" className={btn} onClick={onOpen} title="Preview" aria-label={`Preview ${doc.name}`}>
        <Eye className="h-4 w-4" />
      </button>
      <button type="button" className={btn} onClick={onDownload} title="Download" aria-label={`Download ${doc.name}`}>
        <Download className="h-4 w-4" />
      </button>
      {doc.canManage ? (
        <>
          <button type="button" className={btn} onClick={onEdit} title="Rename / move" aria-label={`Rename ${doc.name}`}>
            <Pencil className="h-4 w-4" />
          </button>
          <button type="button" className={cn(btn, "hover:bg-red-50 hover:text-red-600")} onClick={onDelete} title="Delete" aria-label={`Delete ${doc.name}`}>
            <Trash2 className="h-4 w-4" />
          </button>
        </>
      ) : null}
    </div>
  )
}

function EditDialog({
  doc,
  folders,
  onClose,
  onSave,
}: {
  doc: DocumentItem
  folders: string[]
  onClose: () => void
  onSave: (patch: { name: string; folder: string; description: string }) => Promise<void>
}) {
  const [name, setName] = React.useState(doc.name)
  const [folder, setFolder] = React.useState(doc.folder)
  const [description, setDescription] = React.useState(doc.description ?? "")
  const [busy, setBusy] = React.useState(false)
  const submit = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!name.trim()) return
    setBusy(true)
    try {
      await onSave({ name: name.trim(), folder: folder.trim() || DEFAULT_FOLDER, description })
    } catch (err) {
      toast.error(err instanceof Error ? err.message : String(err))
    } finally {
      setBusy(false)
    }
  }
  return (
    <div className="fixed inset-0 z-[85] flex items-center justify-center bg-black/50 p-4" onMouseDown={(e) => e.target === e.currentTarget && !busy && onClose()}>
      <form onSubmit={submit} className="w-full max-w-md rounded-2xl bg-white p-6 shadow-2xl">
        <div className="mb-4 flex items-center gap-3">
          <KindTile name={doc.name} size="sm" />
          <h3 className="text-lg font-bold text-gray-900">Rename / move</h3>
        </div>
        <label className="mb-1 block text-sm font-medium text-gray-700">Name</label>
        <Input value={name} onChange={(e) => setName(e.target.value)} className="mb-4" autoFocus />
        <label className="mb-1 block text-sm font-medium text-gray-700">Folder</label>
        <Input value={folder} onChange={(e) => setFolder(e.target.value)} list="doc-edit-folders" className="mb-4" />
        <datalist id="doc-edit-folders">
          {folders.map((f) => (
            <option key={f} value={f} />
          ))}
        </datalist>
        <label className="mb-1 block text-sm font-medium text-gray-700">Description (optional)</label>
        <textarea
          value={description}
          onChange={(e) => setDescription(e.target.value)}
          rows={3}
          maxLength={1000}
          className="mb-5 w-full rounded-md border border-gray-200 px-3 py-2 text-sm focus:border-purple-500 focus:outline-none focus:ring-2 focus:ring-purple-100"
        />
        <div className="flex justify-end gap-2">
          <Button type="button" variant="outline" onClick={onClose} disabled={busy}>
            Cancel
          </Button>
          <Button type="submit" disabled={busy || !name.trim()} className="bg-gradient-to-r from-purple-600 to-indigo-600 text-white">
            {busy ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : null}
            Save
          </Button>
        </div>
      </form>
    </div>
  )
}
