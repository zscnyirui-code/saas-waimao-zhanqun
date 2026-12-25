// D3-07: one reply template. Members who may reply read its text; owners and admins edit or delete it.
import { deleteManagedReplyTemplateInDb } from '@platform/db-repositories/managed-reply-template'
import { readReplyTemplateForUseInDb, updateManagedReplyTemplateContentInDb } from '@platform/db-repositories/reply-template-content'
import { renameManagedReplyTemplateInDb } from '@platform/db-repositories/reply-template-rename'
import { z } from 'zod'
import { unknownVariables } from '@/app/inquiries/templates/variables'
import { isValidUuid, jsonFailure, jsonOk, mapRouteError, requireApiSession, requireJsonMutationSession } from '@/server/api-http'
import { getDb } from '@/server/db'

export const dynamic = 'force-dynamic'

interface Context {
  readonly params: Promise<{ readonly templateId: string }>
}

const edit = z.strictObject({
  name: z.string(),
  expectedName: z.string(),
  subject: z.string().nullable(),
  expectedSubject: z.string().nullable(),
  body: z.string(),
  expectedBody: z.string(),
})

export async function GET(_request: Request, context: Context): Promise<Response> {
  try {
    const session = await requireApiSession()
    if (session instanceof Response) return session
    const { templateId } = await context.params
    if (!isValidUuid(templateId)) return jsonFailure('not_found')
    return jsonOk(await readReplyTemplateForUseInDb(await getDb(), session.tenantId, session.userId, templateId))
  } catch (error) {
    return mapRouteError(error)
  }
}

export async function PATCH(request: Request, context: Context): Promise<Response> {
  try {
    const mutation = await requireJsonMutationSession(request, { maxBytes: 200_000 })
    if (mutation instanceof Response) return mutation
    const { templateId } = await context.params
    if (!isValidUuid(templateId)) return jsonFailure('not_found')
    const parsed = edit.safeParse(mutation.body)
    if (!parsed.success) return jsonFailure('invalid_input')
    const input = parsed.data
    const unknown = unknownVariables(`${input.subject ?? ''}\n${input.body}`)
    if (unknown.length) return jsonFailure('invalid_input', 400, { unknownVariables: unknown })
    const { tenantId, userId } = mutation.session
    const db = await getDb()
    const content = await updateManagedReplyTemplateContentInDb(db, tenantId, userId, { ...input, templateId })
    const item = await renameManagedReplyTemplateInDb(db, tenantId, userId, { templateId, expectedName: input.expectedName, name: input.name })
    return jsonOk({ ...item, ...content })
  } catch (error) {
    return mapRouteError(error)
  }
}

export async function DELETE(request: Request, context: Context): Promise<Response> {
  try {
    const mutation = await requireJsonMutationSession(request)
    if (mutation instanceof Response) return mutation
    const { templateId } = await context.params
    if (!isValidUuid(templateId)) return jsonFailure('not_found')
    await deleteManagedReplyTemplateInDb(await getDb(), mutation.session.tenantId, mutation.session.userId, templateId)
    return jsonOk({ deleted: true })
  } catch (error) {
    return mapRouteError(error)
  }
}
