// C3-INQUIRY-SETTINGS-PG：商户后台询价表单必填与英简双语文案设置 HTTP GET/PUT 接口。
// 复用 @/server/api-http 公共守卫（会话认证、同源 Origin 校验、Cache-Control: private, no-store、有界 UTF-8 请求体与原型污染防护）。

import { isValidUuid, jsonFailure, jsonOk, mapRouteError, requireApiSession, requireJsonMutationSession } from '@/server/api-http'
import { readMerchantSiteInquirySettings, saveC3InquirySettingsPayloadSchema, saveMerchantSiteInquirySettings } from '@/server/c3-inquiry-settings'
import { getDb } from '@/server/db'

export const dynamic = 'force-dynamic'

export async function GET(request: Request): Promise<Response> {
  try {
    const session = await requireApiSession()
    if (session instanceof Response) return session

    const searchParams = new URL(request.url).searchParams
    let siteId: string | undefined
    if (searchParams.size > 0) {
      if (searchParams.size !== 1 || !searchParams.has('siteId')) {
        return jsonFailure('invalid_input')
      }
      const rawSiteId = searchParams.get('siteId')
      if (!isValidUuid(rawSiteId)) {
        return jsonFailure('invalid_input')
      }
      siteId = rawSiteId
    }

    const result = await readMerchantSiteInquirySettings(await getDb(), session, siteId ? { siteId } : undefined)
    return jsonOk(result)
  } catch (error) {
    return mapRouteError(error)
  }
}

export async function PUT(request: Request): Promise<Response> {
  try {
    const auth = await requireJsonMutationSession(request, { maxBytes: 16_384 })
    if (auth instanceof Response) return auth

    const parsed = saveC3InquirySettingsPayloadSchema.safeParse(auth.body)
    if (!parsed.success) {
      return jsonFailure('invalid_input')
    }

    const result = await saveMerchantSiteInquirySettings(await getDb(), auth.session, parsed.data)
    return jsonOk(result)
  } catch (error) {
    return mapRouteError(error)
  }
}
