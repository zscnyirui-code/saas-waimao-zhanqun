import { plainAmountFromMicros } from '@/lib/format-micros'
import type { AiTerms } from '@/server/ai-terms'

const usd = (micros: number) => `USD ${plainAmountFromMicros(String(micros), 'USD')}`

/** Said on every page that asks for money: what AI costs, and whether anything can be spent on it at all */
export function AiTermsNote({
  terms,
  locale,
  topup = true,
}: {
  readonly terms: AiTerms | null
  readonly locale: 'zh-CN' | 'en'
  /** false for a member who cannot see the wallet: nothing about topping it up */
  readonly topup?: boolean
}) {
  if (!terms) return null
  const en = locale === 'en'
  const { price, currency, rate } = terms
  return (
    <div data-ai-terms className="mb-4 space-y-2">
      {terms.configured ? null : (
        <p data-ai-off role="note" className="type-body rounded-[var(--radius-card)] border border-warn/30 bg-warn-soft p-4 text-ink">
          {en ? 'AI features are not switched on yet, so nothing can be spent on them now.' : 'AI 功能尚未开通，现在还无法花费任何余额。'}
          {topup ? (en ? ' You can still top up; the money stays on your balance.' : ' 仍可充值，余额会一直保留。') : ''}
        </p>
      )}
      <p className="type-caption text-ink-muted [overflow-wrap:anywhere]">
        {price
          ? en
            ? `Published AI text price: ${usd(price.inputUsdMicrosPerMtok)} per 1M input tokens, ${usd(price.outputUsdMicrosPerMtok)} per 1M output tokens (price list v${price.version}).`
            : `已公布的 AI 文本价格：每百万输入 Token ${usd(price.inputUsdMicrosPerMtok)}，每百万输出 Token ${usd(price.outputUsdMicrosPerMtok)}（价目表 v${price.version}）。`
          : en
            ? 'No price published yet for AI features.'
            : 'AI 功能尚未公布价格。'}
        {price && currency && currency !== 'USD'
          ? rate
            ? en
              ? ` Your wallet is charged in ${currency} at the recorded rate 1 USD = ${rate.value} ${currency} (${rate.date}).`
              : ` 按记录的汇率 1 USD = ${rate.value} ${currency}（${rate.date}）折成 ${currency} 从钱包扣费。`
            : en
              ? ` No exchange rate is recorded for ${currency} yet, so nothing can be charged in it.`
              : ` 尚未记录 ${currency} 的汇率，暂时无法按该币种扣费。`
          : ''}
      </p>
    </div>
  )
}
