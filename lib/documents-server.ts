/** Server-only helpers for the documents API routes. */
import { loadTabVisibilityFlags } from "@/lib/auth"
import type { DocumentItem } from "@/lib/documents"

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function rowToDocument(row: any, viewer: { userId: string; canManageAll: boolean }): DocumentItem {
  const u = row.uploader ?? null
  return {
    id: row.id,
    name: row.name,
    folder: row.folder,
    description: row.description ?? null,
    mimeType: row.mime_type ?? null,
    sizeBytes: Number(row.size_bytes ?? 0),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    uploadedBy: row.uploaded_by ?? null,
    uploaderName: u?.name ?? u?.email?.split("@")[0] ?? null,
    canManage: viewer.canManageAll || row.uploaded_by === viewer.userId,
  }
}

export async function canManageAllDocuments(auth: { userId: string; role: string }): Promise<boolean> {
  if (auth.role === "admin") return true
  try {
    return (await loadTabVisibilityFlags(auth.userId)).canEditAllSnippets
  } catch {
    return false
  }
}

export function missingTable(message: string | undefined): boolean {
  return /relation .*documents.* does not exist|Could not find the table/i.test(message ?? "")
}
