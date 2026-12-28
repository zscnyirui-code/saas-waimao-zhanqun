// C5-03 产品文案机器翻译：GET 报价与可用状态（含源语言），POST 翻译已保存的源文。只回草稿，不写任何文案。
import { OPEN_SITE_LOCALES } from '@platform/core'
import { discardProductCopy, productTextRequestSchema, readProductTranslationStatus, translateProductCopy } from '@/server/ai-product-text'
import { isValidUuid, jsonFailure, jsonOk, mapRouteError, requireApiSession, requireJsonMutationSession } from '@/server/api-http'
import { getDb } from '@/server/db'

export const dynamic = 'force-dynamic'

const locales = OPEN_SITE_LOCALES as readonly string[]
type Params = { params: Promise<{ productId: string; locale: string }> }

export async function GET(_request: Request, { params }: Params): Promise<Response> {
  try {
    const session = await requireApiSession()
    if (session instanceof Response) return session
    const { productId, locale } = await params
    if (!isValidUuid(productId) || !locales.includes(locale)) return jsonFailure('invalid_input')
    return jsonOk(await readProductTranslationStatus(await getDb(), session, productId, locale as (typeof OPEN_SITE_LOCALES)[number]))
  } catch (error) {
    return mapRouteError(error)
  }
}

export async function POST(request: Request, { params }: Params): Promise<Response> {
  try {
    const auth = await requireJsonMutationSession(request)
    if (auth instanceof Response) return auth
    const { productId, locale } = await params
    const body = productTextRequestSchema.safeParse(auth.body)
    if (!isValidUuid(productId) || !locales.includes(locale) || !body.success || body.data.locale !== locale) {
      return jsonFailure('invalid_input')
    }
    return jsonOk(await translateProductCopy(await getDb(), auth.session, productId, body.data))
  } catch (error) {
    return mapRouteError(error)
  }
}

/** "Keep my text": the model's text was not taken, so saving asks for no tick */
export async function DELETE(request: Request, { params }: Params): Promise<Response> {
  try {
    const auth = await requireJsonMutationSession(request)
    if (auth instanceof Response) return auth
    const { productId, locale } = await params
    if (!isValidUuid(productId) || !locales.includes(locale)) return jsonFailure('invalid_input')
    await discardProductCopy(await getDb(), auth.session, productId, locale)
    return jsonOk({ discarded: true })
  } catch (error) {
    return mapRouteError(error)
  }
}
