/**
 * GET    /api/documents/:id            — { url } short-lived signed URL to view it
 * GET    /api/documents/:id?download=1 — { url } that downloads with its real name
 * PATCH  /api/documents/:id            — rename / move to another folder / describe
 * DELETE /api/documents/:id            — remove the file and its row
 *
 * PATCH / DELETE: the uploader, an admin, or a user allowed to edit all snippets.
 */
import { NextResponse } from "next/server"
import { z } from "zod"

import { requireAuth } from "@/lib/auth"
import { getSupabaseAdmin } from "@/lib/supabase"
import { DOCUMENTS_BUCKET, cleanFolder, extensionOf } from "@/lib/documents"
import { canManageAllDocuments, rowToDocument } from "@/lib/documents-server"

export const dynamic = "force-dynamic"

const SIGNED_URL_SECONDS = 60 * 30

async function load(id: string) {
  if (!/^[0-9a-f-]{36}$/i.test(id)) return null
  const { data } = await getSupabaseAdmin()
    .from("documents")
    .select("*, uploader:users!documents_uploaded_by_fkey(name, email)")
    .eq("id", id)
    .maybeSingle()
  return data
}

export async function GET(request: Request, { params }: { params: { id: string } }) {
  const auth = await requireAuth(request)
  if (auth instanceof NextResponse) return auth
  const row = await load(params.id)
  if (!row) return NextResponse.json({ error: "Not found" }, { status: 404 })

  const download = new URL(request.url).searchParams.get("download") === "1"
  const { data, error } = await getSupabaseAdmin()
    .storage.from(DOCUMENTS_BUCKET)
    .createSignedUrl(row.storage_path, SIGNED_URL_SECONDS, download ? { download: row.name } : undefined)
  if (error || !data) return NextResponse.json({ error: error?.message ?? "Could not open the file" }, { status: 500 })
  return NextResponse.json({ url: data.signedUrl, expiresIn: SIGNED_URL_SECONDS })
}

const PatchBody = z.object({
  name: z.string().min(1).max(200).optional(),
  folder: z.string().max(80).optional(),
  description: z.string().max(1000).nullable().optional(),
})

async function authorize(request: Request, id: string) {
  const auth = await requireAuth(request)
  if (auth instanceof NextResponse) return { error: auth }
  const row = await load(id)
  if (!row) return { error: NextResponse.json({ error: "Not found" }, { status: 404 }) }
  const canManageAll = await canManageAllDocuments(auth)
  if (!canManageAll && row.uploaded_by !== auth.userId) {
    return {
      error: NextResponse.json(
        { error: "Only the uploader, an admin, or a user with edit-all-snippets permission can change this document." },
        { status: 403 },
      ),
    }
  }
  return { auth, row, canManageAll }
}

export async function PATCH(request: Request, { params }: { params: { id: string } }) {
  const a = await authorize(request, params.id)
  if ("error" in a) return a.error
  const parsed = PatchBody.safeParse(await request.json().catch(() => null))
  if (!parsed.success) return NextResponse.json({ error: "Invalid body" }, { status: 400 })

  const patch: Record<string, unknown> = { updated_at: new Date().toISOString() }
  if (parsed.data.name !== undefined) {
    let name = parsed.data.name.trim()
    // Keep the original extension so previews and downloads still work.
    const ext = extensionOf(a.row.name)
    if (ext && extensionOf(name) !== ext) name = `${name}.${ext}`
    patch.name = name
  }
  if (parsed.data.folder !== undefined) patch.folder = cleanFolder(parsed.data.folder)
  if (parsed.data.description !== undefined) patch.description = parsed.data.description?.trim() || null

  const { data, error } = await getSupabaseAdmin()
    .from("documents")
    .update(patch)
    .eq("id", a.row.id)
    .select("*, uploader:users!documents_uploaded_by_fkey(name, email)")
    .single()
  if (error || !data) return NextResponse.json({ error: error?.message ?? "Update failed" }, { status: 500 })
  return NextResponse.json(rowToDocument(data, { userId: a.auth.userId, canManageAll: a.canManageAll }))
}

export async function DELETE(request: Request, { params }: { params: { id: string } }) {
  const a = await authorize(request, params.id)
  if ("error" in a) return a.error
  const supabase = getSupabaseAdmin()
  const { error: rmErr } = await supabase.storage.from(DOCUMENTS_BUCKET).remove([a.row.storage_path])
  if (rmErr) return NextResponse.json({ error: rmErr.message }, { status: 500 })
  const { error } = await supabase.from("documents").delete().eq("id", a.row.id)
  if (error) return NextResponse.json({ error: error.message }, { status: 500 })
  return NextResponse.json({ ok: true })
}
