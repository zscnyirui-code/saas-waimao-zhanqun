/** The product PATCH refuses to put a product live while a spec of it is unconfirmed; null when it failed for another reason. */
export async function unconfirmedSpecsText(res: Response, locale: string): Promise<string | null> {
  const body = (await res.json().catch(() => null)) as { reason?: unknown; specs?: unknown } | null
  if (body?.reason !== 'specs_unconfirmed' || !Array.isArray(body.specs)) return null
  const specs = body.specs.map((key) => String(key).replaceAll('_', ' '))
  return locale === 'en'
    ? `Not saved. These specs are not confirmed yet: ${specs.join(', ')}. Confirm or reject them under Facts, then put the product live.`
    : `未保存：这些参数还没有确认：${specs.join('、')}。请先到“事实账本”确认或拒绝，再上架。`
}
