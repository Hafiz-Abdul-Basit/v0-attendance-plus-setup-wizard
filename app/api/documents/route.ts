/**
 * GET  /api/documents — list every document (signed-in users).
 * POST /api/documents — register a file the browser just uploaded to the
 *                        signed URL from /api/documents/upload-url.
 */
import { NextResponse } from "next/server"
import { z } from "zod"

import { requireAuth } from "@/lib/auth"
import { getSupabaseAdmin } from "@/lib/supabase"
import { DOCUMENTS_BUCKET, cleanFolder, isAllowedDocument } from "@/lib/documents"
import { canManageAllDocuments, missingTable, rowToDocument } from "@/lib/documents-server"

export const dynamic = "force-dynamic"

export async function GET(request: Request) {
  const auth = await requireAuth(request)
  if (auth instanceof NextResponse) return auth

  const supabase = getSupabaseAdmin()
  const { data, error } = await supabase
    .from("documents")
    .select("*, uploader:users!documents_uploaded_by_fkey(name, email)")
    .order("created_at", { ascending: false })
    .limit(1000)
  if (error) {
    if (missingTable(error.message)) {
      return NextResponse.json({ error: "The documents library isn't set up yet (database migration pending).", setupPending: true }, { status: 503 })
    }
    return NextResponse.json({ error: error.message }, { status: 500 })
  }
  const canManageAll = await canManageAllDocuments(auth)
  return NextResponse.json({ items: (data ?? []).map((r) => rowToDocument(r, { userId: auth.userId, canManageAll })) })
}

const CreateBody = z.object({
  path: z.string().min(1).max(400),
  name: z.string().min(1).max(200),
  folder: z.string().max(80).optional(),
  description: z.string().max(1000).optional(),
})

export async function POST(request: Request) {
  const auth = await requireAuth(request)
  if (auth instanceof NextResponse) return auth

  const parsed = CreateBody.safeParse(await request.json().catch(() => null))
  if (!parsed.success) return NextResponse.json({ error: "Invalid body" }, { status: 400 })
  const { path, name, folder, description } = parsed.data
  // Only paths this user was handed by /upload-url.
  if (!path.startsWith(`${auth.userId}/`) || path.includes("..")) {
    return NextResponse.json({ error: "Invalid upload path" }, { status: 400 })
  }
  if (!isAllowedDocument(name)) return NextResponse.json({ error: "This file type isn't allowed" }, { status: 400 })

  const supabase = getSupabaseAdmin()
  // Confirm the upload really landed and read its real size / type.
  const dir = path.slice(0, path.lastIndexOf("/"))
  const file = path.slice(path.lastIndexOf("/") + 1)
  const { data: listed, error: listErr } = await supabase.storage.from(DOCUMENTS_BUCKET).list(dir, { search: file, limit: 5 })
  const obj = listed?.find((o) => o.name === file)
  if (listErr || !obj) return NextResponse.json({ error: "Upload not found — please try again" }, { status: 400 })
  const meta = (obj.metadata ?? {}) as { size?: number; mimetype?: string }

  const { data, error } = await supabase
    .from("documents")
    .insert({
      name: name.trim(),
      folder: cleanFolder(folder),
      description: description?.trim() || null,
      storage_path: path,
      mime_type: meta.mimetype ?? null,
      size_bytes: meta.size ?? 0,
      uploaded_by: auth.userId,
    })
    .select("*, uploader:users!documents_uploaded_by_fkey(name, email)")
    .single()
  if (error || !data) {
    await supabase.storage.from(DOCUMENTS_BUCKET).remove([path])
    return NextResponse.json({ error: error?.message ?? "Save failed" }, { status: 500 })
  }
  const canManageAll = await canManageAllDocuments(auth)
  return NextResponse.json(rowToDocument(data, { userId: auth.userId, canManageAll }), { status: 201 })
}
