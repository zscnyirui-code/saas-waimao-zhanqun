// B4-07 文案起草：后台还没有接模型起草。这里只做身份、权限与对象校验，然后如实回“不可用”，不写任何文案。
import { OPEN_SITE_LOCALES } from '@platform/core'
import { z } from 'zod'
import { isValidUuid, jsonFailure, mapRouteError, requireJsonMutationSession } from '@/server/api-http'
import { getDb } from '@/server/db'

export const dynamic = 'force-dynamic'

const locales = z.enum(OPEN_SITE_LOCALES)

export async function POST(request: Request, { params }: { params: Promise<{ productId: string; locale: string }> }): Promise<Response> {
  try {
    const auth = await requireJsonMutationSession(request)
    if (auth instanceof Response) return auth
    const { productId, locale } = await params
    const body = z.strictObject({ locale: locales }).safeParse(auth.body)
    if (!isValidUuid(productId) || !locales.safeParse(locale).success || !body.success || body.data.locale !== locale) {
      return jsonFailure('invalid_input')
    }
    const refusal = await (await getDb()).asTenant({ ...auth.session, actor: 'MEMBER', readOnly: true }, async (tx) => {
      const perm = await tx.query<{ allowed: boolean }>(`SELECT app_member_can(app_tenant_id(), 'product.manage', 'write') AS allowed`)
      if (perm.rows[0]?.allowed !== true) return 'forbidden' as const
      const product = await tx.query(`SELECT 1 FROM product WHERE tenant_id = app_tenant_id() AND id = $1::uuid`, [productId])
      return product.rows.length ? null : ('not_found' as const)
    })
    if (refusal) return jsonFailure(refusal)
    const configured = ['AI_GATEWAY_API_KEY', 'AI_GATEWAY_BASE_URL', 'AI_GATEWAY_MODEL'].every((key) => Boolean(process.env[key]?.trim()))
    return jsonFailure('external_unavailable', 503, { reason: configured ? 'drafting_not_available' : 'model_unconfigured' })
  } catch (error) {
    return mapRouteError(error)
  }
}
