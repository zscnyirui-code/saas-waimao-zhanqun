import { ERROR_CODES, isAppError, OPEN_SITE_LOCALES } from '@platform/core'
import { getMerchantImageAltText } from '@platform/db-repositories/merchant-image-alt'
import { z } from 'zod'
import { getDb } from '@/server/db'
import { currentSession } from '@/server/session'

export const dynamic = 'force-dynamic'

const headers = { 'Cache-Control': 'private, no-store' }
const target = z.object({ assetId: z.guid(), locale: z.enum(OPEN_SITE_LOCALES) })

function failure(code: 'unauthenticated' | 'forbidden' | 'invalid_input' | 'not_found' | 'external_unavailable') {
  return Response.json({ error: code }, { status: ERROR_CODES[code], headers })
}

export async function GET(request: Request, { params }: { params: Promise<{ assetId: string; locale: string }> }): Promise<Response> {
  try {
    const session = await currentSession()
    if (!session) return failure('unauthenticated')
    if (new URL(request.url).search) return failure('invalid_input')
    const path = target.safeParse(await params)
    if (!path.success) return failure('invalid_input')

    // 图片存在但未填写这一语言时返回 null，不取其他语言或文件名替代。
    const alt = await getMerchantImageAltText(await getDb(), session, path.data.assetId, path.data.locale)
    return Response.json({ alt }, { headers })
  } catch (e) {
    if (isAppError(e) && (e.code === 'unauthenticated' || e.code === 'forbidden' || e.code === 'invalid_input' || e.code === 'not_found'))
      return failure(e.code)
    return failure('external_unavailable')
  }
}
