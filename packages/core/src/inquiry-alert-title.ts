// A6-07: a new-inquiry notification states the matter in its title: country, product, quantity.
export interface InquiryAlertFacts {
  readonly country?: string | null
  readonly product?: string | null
  readonly quantity?: number | null
}

export function inquiryAlertTitle(locale: string, facts: InquiryAlertFacts): string {
  const zh = locale.startsWith('zh')
  const country = facts.country ? new Intl.DisplayNames([zh ? 'zh-CN' : 'en'], { type: 'region' }).of(facts.country) : undefined
  const quantity = typeof facts.quantity === 'number' ? (zh ? `${facts.quantity} 件` : `${facts.quantity} pcs`) : undefined
  const product = facts.product || undefined
  // Chinese reads "LED 面板灯 500 件", English "LED panel, 500 pcs".
  const goods = zh ? [[product, quantity].filter(Boolean).join(' ')] : [product, quantity]
  const parts = [country, ...goods].filter(Boolean)
  const head = zh ? '新询盘' : 'New inquiry'
  return parts.length ? `${head}${zh ? '：' : ': '}${parts.join(zh ? '，' : ', ')}` : head
}
