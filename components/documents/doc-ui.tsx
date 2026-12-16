"use client"

import {
  FileArchive,
  FileImage,
  FileSpreadsheet,
  FileText,
  File as FileIcon,
  Presentation,
  FileType2,
  type LucideIcon,
} from "lucide-react"

import type { DocumentKind } from "@/lib/documents"

export const KIND_STYLE: Record<DocumentKind, { icon: LucideIcon; label: string; tile: string; chip: string }> = {
  word: { icon: FileText, label: "Word", tile: "bg-blue-600 text-white", chip: "bg-blue-50 text-blue-700 ring-blue-200" },
  pdf: { icon: FileType2, label: "PDF", tile: "bg-red-600 text-white", chip: "bg-red-50 text-red-700 ring-red-200" },
  excel: { icon: FileSpreadsheet, label: "Excel", tile: "bg-emerald-600 text-white", chip: "bg-emerald-50 text-emerald-700 ring-emerald-200" },
  powerpoint: { icon: Presentation, label: "PowerPoint", tile: "bg-orange-500 text-white", chip: "bg-orange-50 text-orange-700 ring-orange-200" },
  image: { icon: FileImage, label: "Image", tile: "bg-fuchsia-600 text-white", chip: "bg-fuchsia-50 text-fuchsia-700 ring-fuchsia-200" },
  text: { icon: FileText, label: "Text", tile: "bg-slate-600 text-white", chip: "bg-slate-100 text-slate-700 ring-slate-200" },
  archive: { icon: FileArchive, label: "Archive", tile: "bg-amber-600 text-white", chip: "bg-amber-50 text-amber-800 ring-amber-200" },
  other: { icon: FileIcon, label: "File", tile: "bg-gray-500 text-white", chip: "bg-gray-100 text-gray-700 ring-gray-200" },
}

export function timeAgo(iso: string): string {
  const t = new Date(iso).getTime()
  if (!Number.isFinite(t)) return ""
  const s = Math.round((Date.now() - t) / 1000)
  if (s < 60) return "just now"
  const m = Math.round(s / 60)
  if (m < 60) return `${m} min ago`
  const h = Math.round(m / 60)
  if (h < 24) return `${h} hour${h === 1 ? "" : "s"} ago`
  const d = Math.round(h / 24)
  if (d < 30) return `${d} day${d === 1 ? "" : "s"} ago`
  return new Date(iso).toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" })
}

/** Fetch a fresh signed URL for a document (view or download). */
export async function signedUrl(id: string, download = false): Promise<string> {
  const res = await fetch(`/api/documents/${id}${download ? "?download=1" : ""}`, { cache: "no-store" })
  const body = await res.json().catch(() => ({}))
  if (!res.ok || !body.url) throw new Error(body.error ?? `Could not open the file (${res.status})`)
  return body.url as string
}

export async function downloadDocument(id: string) {
  const url = await signedUrl(id, true)
  const a = document.createElement("a")
  a.href = url
  a.rel = "noopener"
  document.body.appendChild(a)
  a.click()
  a.remove()
}
