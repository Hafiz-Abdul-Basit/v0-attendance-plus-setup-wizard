/**
 * GET /api/azure-tasks/[id]/baseline?at=<ISO instant>
 *
 * The work item as it was at `at`: description, ids of the attached files
 * and comments. The Export Pack compares it with the task as it is now to
 * list only what was revised since the last build.
 *
 * Auth: same gate as the rest of the Azure Tasks API.
 */
import { NextResponse } from "next/server"
import { z } from "zod"

import { requireAzureTasksAccess } from "@/lib/auth"
import { AzureApiError, getWorkItemBaseline } from "@/lib/azure-devops"

const Schema = z.object({
  id: z.string().regex(/^\d+$/).transform(Number),
  at: z.string().datetime({ offset: true }),
})

export async function GET(request: Request, { params }: { params: { id: string } }) {
  const auth = await requireAzureTasksAccess(request)
  if (auth instanceof NextResponse) return auth

  const parsed = Schema.safeParse({ id: params.id, at: new URL(request.url).searchParams.get("at") })
  if (!parsed.success) return NextResponse.json({ error: "Invalid id or date" }, { status: 400 })

  try {
    return NextResponse.json(await getWorkItemBaseline(parsed.data.id, new Date(parsed.data.at).toISOString()))
  } catch (err) {
    console.error("[azure-tasks] baseline error:", err)
    if (err instanceof AzureApiError) {
      const status = err.status === 501 || err.code === "config" ? 501 : 502
      return NextResponse.json({ error: "Couldn't read the task's history from Azure DevOps", upstreamStatus: err.status }, { status })
    }
    return NextResponse.json({ error: "Internal error reading the task's history" }, { status: 500 })
  }
}
