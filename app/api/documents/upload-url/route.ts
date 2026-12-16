/**
 * POST /api/documents/upload-url — signed URL the browser PUTs the file to.
 *
 * Body: { name, size }. The key is `<userId>/<random>/<safe name>`, so
 * POST /api/documents can check the caller only registers their own upload.
 */
import { randomUUID } from "crypto"
import { NextResponse } from "next/server"
import { z } from "zod"

import { requireAuth } from "@/lib/auth"
import { getSupabaseAdmin } from "@/lib/supabase"
import { DOCUMENTS_BUCKET, MAX_DOCUMENT_BYTES, formatBytes, isAllowedDocument, storageSafeName } from "@/lib/documents"
import { missingTable } from "@/lib/documents-server"

export const dynamic = "force-dynamic"

const Body = z.object({
  name: z.string().min(1).max(200),
  size: z.number().int().nonnegative(),
})

export async function POST(request: Request) {
  const auth = await requireAuth(request)
  if (auth instanceof NextResponse) return auth

  const parsed = Body.safeParse(await request.json().catch(() => null))
  if (!parsed.success) return NextResponse.json({ error: "Invalid body" }, { status: 400 })
  const { name, size } = parsed.data
  if (!isAllowedDocument(name)) {
    return NextResponse.json({ error: `"${name}" — this file type isn't allowed` }, { status: 400 })
  }
  if (size > MAX_DOCUMENT_BYTES) {
    return NextResponse.json({ error: `"${name}" is larger than ${formatBytes(MAX_DOCUMENT_BYTES)}` }, { status: 400 })
  }

  const supabase = getSupabaseAdmin()
  // Fail early with a clear message if the migration hasn't run yet.
  const probe = await supabase.from("documents").select("id", { head: true, count: "exact" }).limit(1)
  if (probe.error && missingTable(probe.error.message)) {
    return NextResponse.json({ error: "The documents library isn't set up yet (database migration pending).", setupPending: true }, { status: 503 })
  }

  const path = `${auth.userId}/${randomUUID()}/${storageSafeName(name)}`
  const { data, error } = await supabase.storage.from(DOCUMENTS_BUCKET).createSignedUploadUrl(path)
  if (error || !data) {
    return NextResponse.json({ error: error?.message ?? "Could not prepare the upload" }, { status: 500 })
  }
  return NextResponse.json({ path, signedUrl: data.signedUrl })
}
