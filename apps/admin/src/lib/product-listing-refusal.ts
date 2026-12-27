/** The server refuses to put a product live without confirmed specs; null when the request failed for another reason. */
export async function unconfirmedSpecsText(res: Response, locale: string, savedAsDraft = false): Promise<string | null> {
  const body = (await res.json().catch(() => null)) as { reason?: unknown; specs?: unknown } | null
  if (body?.reason !== 'specs_unconfirmed' || !Array.isArray(body.specs)) return null
  const en = locale === 'en'
  const outcome = savedAsDraft ? (en ? 'Saved as a draft, not live.' : '已存为草稿，尚未上架：') : en ? 'Not saved.' : '未保存：'
  if (body.specs.length === 0)
    return en
      ? `${outcome} This product has no confirmed specs yet. Add one and confirm it under Facts, then put the product live.`
      : `${outcome}这个产品还没有已确认的参数。请先到“事实账本”添加并确认，再上架。`
  const specs = body.specs.map((key) => String(key).replaceAll('_', ' '))
  return en
    ? `${outcome} These specs are not confirmed yet: ${specs.join(', ')}. Confirm or reject them under Facts, then put the product live.`
    : `${outcome}这些参数还没有确认：${specs.join('、')}。请先到“事实账本”确认或拒绝，再上架。`
}
