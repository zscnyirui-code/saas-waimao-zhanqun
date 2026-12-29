import { publicUrl } from '@platform/access-gate'
import { ERROR_CODES, type ErrorCode, isAppError } from '@platform/core'
import { z } from 'zod'
import { KYB_MAX_LICENSE_FILE_BYTES } from '@/app/settings/verification/verification-model'
import { getDb } from '@/server/db'
import { KYB_DOC_TYPES } from '@/server/kyb-filed'
import { submitKybDocument, submitKybDossier } from '@/server/kyb-submission'
import { currentSession } from '@/server/session'

export const dynamic = 'force-dynamic'

const headers = { 'Cache-Control': 'private, no-store' }
const text = (max: number) => z.string().trim().min(1).max(max)
const country = z.string().regex(/^[A-Z]{2}$/)
const uploaded = z.object({
  name: text(255),
  type: z.enum(['application/pdf', 'image/jpeg', 'image/png']),
  contentBase64: z.base64().max(Math.ceil(KYB_MAX_LICENSE_FILE_BYTES / 3) * 4),
})
const documentSchema = z.object({
  documentOnly: z.literal(true),
  docType: z.enum(KYB_DOC_TYPES),
  file: uploaded,
  supplementRemark: z.string().trim().max(1000),
})
const schema = z.object({
  legalName: text(200),
  countryRegion: country,
  registrationNumber: text(64),
  legalRepresentative: text(100),
  registeredAddress: text(500),
  licenseFile: uploaded,
  ubos: z
    .array(
      z.object({
        fullName: text(100),
        nationality: country,
        residenceCountry: country,
        ownershipBasisPoints: z.number().int().min(1).max(10_000),
        isController: z.boolean(),
      }),
    )
    .min(1)
    .max(20)
    .refine((rows) => rows.reduce((sum, row) => sum + row.ownershipBasisPoints, 0) === 10_000),
  uboDeclaration: z.literal(true),
  supplementRemark: z.string().trim().max(1000),
})

// 文件头必须与声明的类型一致
const MAGIC = { 'application/pdf': '25504446', 'image/jpeg': 'ffd8ff', 'image/png': '89504e47' } as const

// null when the content is too large or is not what its type says
function fileOf(sent: z.infer<typeof uploaded>) {
  const bytes = Buffer.from(sent.contentBase64, 'base64')
  if (bytes.length > KYB_MAX_LICENSE_FILE_BYTES || !bytes.toString('hex', 0, 4).startsWith(MAGIC[sent.type])) return null
  return { name: sent.name, type: sent.type, bytes }
}

function failure(code: ErrorCode, reason?: string) {
  return Response.json({ error: code, reason }, { status: ERROR_CODES[code], headers })
}

export async function POST(request: Request): Promise<Response> {
  try {
    const session = await currentSession()
    if (!session) return failure('unauthenticated')
    if (request.headers.get('origin') !== publicUrl(request).origin) return failure('forbidden')
    const body = (await request.json().catch(() => null)) as { documentOnly?: unknown } | null
    if (body?.documentOnly === true) {
      const only = documentSchema.safeParse(body)
      const file = only.success ? fileOf(only.data.file) : null
      if (!only.success || !file) return failure('invalid_input')
      const receipt = await submitKybDocument(await getDb(), session, { file, docType: only.data.docType, supplementRemark: only.data.supplementRemark })
      return Response.json(receipt, { status: 201, headers })
    }
    const payload = schema.safeParse(body)
    if (!payload.success) return failure('invalid_input')
    const { licenseFile, ...fields } = payload.data
    const file = fileOf(licenseFile)
    if (!file) return failure('invalid_input')
    return Response.json(await submitKybDossier(await getDb(), session, { ...fields, file }), { status: 201, headers })
  } catch (e) {
    if (isAppError(e)) return failure(e.code, /^[a-z_]+$/.test(e.message) ? e.message : undefined)
    if (e instanceof Error && e.message === '该用户不是此租户的 ACTIVE 成员') return failure('forbidden')
    return failure('external_unavailable')
  }
}
