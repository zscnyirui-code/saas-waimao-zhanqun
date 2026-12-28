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
  const { prices, currency, rate } = terms
  const figures = (p: NonNullable<(typeof prices)[number]['price']>) =>
    en
      ? `${usd(p.inputUsdMicrosPerMtok)} per 1M input tokens, ${usd(p.outputUsdMicrosPerMtok)} per 1M output tokens`
      : `每百万输入 Token ${usd(p.inputUsdMicrosPerMtok)}，每百万输出 Token ${usd(p.outputUsdMicrosPerMtok)}`
  const price = prices.find((t) => t.price)?.price ?? null
  // One line while every task costs the same; otherwise each task with its own price
  const same = new Set(prices.map((t) => (t.price ? figures(t.price) : ''))).size <= 1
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
          ? same
            ? en
              ? `Published AI text price: ${figures(price)} (price list v${price.version}).`
              : `已公布的 AI 文本价格：${figures(price)}（价目表 v${price.version}）。`
            : en
              ? `Published AI text prices (price list v${price.version}): ${prices
                  .map((t) => `${t.task.en}: ${t.price ? figures(t.price) : 'no price available'}`)
                  .join('; ')}.`
              : `已公布的 AI 文本价格（价目表 v${price.version}）：${prices
                  .map((t) => `${t.task.zh}：${t.price ? figures(t.price) : '暂无可用价格'}`)
                  .join('；')}。`
          : prices.length > 0 && prices.every((t) => t.blocked)
            ? en
              ? 'Your current model setting does not let AI features run.'
              : '当前模型设置下，AI 功能无法运行。'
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
