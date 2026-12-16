/**
 * Documents library — rules shared by the API and the browser.
 *
 * Files go straight from the browser to the private Supabase Storage
 * bucket through a signed upload URL (Vercel functions cap request bodies
 * at ~4.5 MB, so they can't proxy the bytes). The API only signs URLs and
 * keeps the `documents` table row.
 */

export const DOCUMENTS_BUCKET = "documents"
export const MAX_DOCUMENT_BYTES = 50 * 1024 * 1024
export const DEFAULT_FOLDER = "General"

export type DocumentKind = "word" | "pdf" | "excel" | "powerpoint" | "image" | "text" | "archive" | "other"

const KIND_BY_EXT: Record<string, DocumentKind> = {
  doc: "word",
  docx: "word",
  rtf: "word",
  odt: "word",
  pdf: "pdf",
  xls: "excel",
  xlsx: "excel",
  xlsm: "excel",
  csv: "excel",
  ods: "excel",
  ppt: "powerpoint",
  pptx: "powerpoint",
  odp: "powerpoint",
  png: "image",
  jpg: "image",
  jpeg: "image",
  gif: "image",
  webp: "image",
  bmp: "image",
  svg: "image",
  txt: "text",
  md: "text",
  json: "text",
  xml: "text",
  sql: "text",
  log: "text",
  yml: "text",
  yaml: "text",
  zip: "archive",
  "7z": "archive",
  rar: "archive",
}

export const ALLOWED_EXTENSIONS = Object.keys(KIND_BY_EXT)

export function extensionOf(name: string): string {
  const m = /\.([a-z0-9]+)$/i.exec(name.trim())
  return m ? m[1].toLowerCase() : ""
}

export function documentKind(name: string): DocumentKind {
  return KIND_BY_EXT[extensionOf(name)] ?? "other"
}

export function isAllowedDocument(name: string): boolean {
  return extensionOf(name) in KIND_BY_EXT
}

/** File name safe for a storage key (keeps the extension). */
export function storageSafeName(name: string): string {
  const cleaned = name
    .normalize("NFKD")
    .replace(/[^\w.\- ]+/g, "")
    .replace(/\s+/g, "_")
    .replace(/_+/g, "_")
    .replace(/^[._]+/, "")
    .slice(-120)
  return cleaned || `file.${extensionOf(name) || "bin"}`
}

export function cleanFolder(folder: string | undefined | null): string {
  const f = (folder ?? "").replace(/[\u0000-\u001f]/g, "").replace(/\s+/g, " ").trim().slice(0, 60)
  return f || DEFAULT_FOLDER
}

export function formatBytes(n: number): string {
  if (!Number.isFinite(n) || n <= 0) return "0 B"
  const units = ["B", "KB", "MB", "GB"]
  const i = Math.min(units.length - 1, Math.floor(Math.log(n) / Math.log(1024)))
  const v = n / 1024 ** i
  return `${v >= 10 || i === 0 ? Math.round(v) : v.toFixed(1)} ${units[i]}`
}

export interface DocumentItem {
  id: string
  name: string
  folder: string
  description: string | null
  mimeType: string | null
  sizeBytes: number
  createdAt: string
  updatedAt: string
  uploadedBy: string | null
  uploaderName: string | null
  /** Caller may rename / move / delete it (uploader, admin, or edit-all). */
  canManage: boolean
}
