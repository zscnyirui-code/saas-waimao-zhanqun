import { getWwwCopy } from './www-shell'

export interface PublicPriceItem {
  readonly kind: 'MODEL' | 'THIRD_PARTY'
  readonly code: string
  readonly unit: 'TOKEN' | 'IMAGE' | 'VIDEO_SECOND' | 'COUNT'
  readonly provider: string | null
  readonly model: string | null
  readonly dataRegion: string | null
  readonly feeType: 'X_POST' | 'AGGREGATOR_POST' | 'KYB_CHECK' | 'SMS' | 'WHATSAPP_MESSAGE' | null
  /** US dollar micros as decimal strings; per million tokens for the first three */
  /** The provider's own public price, before the platform markup */
  readonly inputListPrice: string | null
  readonly outputListPrice: string | null
  readonly cachedListPrice: string | null
  readonly unitListPrice: string | null
  readonly inputPrice: string | null
  readonly outputPrice: string | null
  readonly cachedPrice: string | null
  readonly unitPrice: string | null
}

export interface PublicPrices {
  readonly list: { readonly version: number; readonly effectiveFrom: string; readonly items: readonly PublicPriceItem[] } | null
  /** true: what is in force was not officially published, so it is left out */
  readonly withheld?: boolean
  readonly ratesWithheld?: boolean
  readonly rates: readonly { readonly currency: string; readonly date: string; readonly rate: string; readonly source: string }[]
}

/** Exact micros to dollars, at least two decimals */
export function formatUsdMicros(micros: string): string {
  const value = BigInt(micros)
  const fraction = (value % 1_000_000n).toString().padStart(6, '0').replace(/0+$/, '')
  return `US$${value / 1_000_000n}.${fraction.padEnd(2, '0')}`
}

/** The prices in force, straight from the database (A5-04). Without them the page shows no figures at all. */
export function PublicPriceSection({ locale, prices }: { locale: 'en' | 'zh-CN'; prices: PublicPrices | null }) {
  const copy = getWwwCopy(locale).pages.prices
  const list = prices?.list ?? null
  // Fixed format: this also renders inside a client component, where server and browser Intl output may differ.
  const effective = list?.effectiveFrom.slice(0, 16).replace('T', ' ')

  const priceLines = (item: PublicPriceItem, column: 'list' | 'merchant'): readonly string[] => {
    const own = column === 'list'
    if (item.unit !== 'TOKEN') {
      const per = item.unit === 'IMAGE' ? copy.perImage : item.unit === 'VIDEO_SECOND' ? copy.perVideoSecond : copy.perUse
      const price = own ? item.unitListPrice : item.unitPrice
      return price == null ? [] : [`${formatUsdMicros(price)} ${per}`]
    }
    return [
      [copy.input, own ? item.inputListPrice : item.inputPrice],
      [copy.output, own ? item.outputListPrice : item.outputPrice],
      [copy.cached, own ? item.cachedListPrice : item.cachedPrice],
    ].flatMap(([label, price]) => (price == null ? [] : [`${label} ${formatUsdMicros(price)} ${copy.perMillionTokens}`]))
  }
  const priceCell = (item: PublicPriceItem, column: 'list' | 'merchant') => {
    const lines = priceLines(item, column)
    return (lines.length ? lines : [copy.notAvailable]).map((line) => (
      <span key={line} className="block">
        {line}
      </span>
    ))
  }

  return (
    <section
      id="prices"
      data-public-prices={list ? 'in-force' : prices ? 'none' : 'unavailable'}
      aria-labelledby="public-prices-heading"
      className="border-b border-line bg-canvas px-4 py-12 md:px-8"
    >
      <div className="mx-auto max-w-6xl">
        <h2 id="public-prices-heading" className="type-display-section text-ink">
          {copy.heading}
        </h2>
        {!list ? (
          <p className="type-body mt-4 max-w-3xl rounded-[var(--radius-card)] border border-line bg-surface p-4 text-ink">
            {prices ? (prices.withheld ? copy.withheld : copy.none) : copy.unavailable}
          </p>
        ) : (
          <>
            <p className="type-body mt-3 text-ink-muted">
              {copy.version} {list.version} · {copy.effectiveFrom} <time dateTime={list.effectiveFrom}>{effective} (UTC)</time> · {copy.currency}
            </p>
            {/* biome-ignore lint/a11y/useSemanticElements: mwg responsive-table 可滚动表格区域需显式 role="region" */}
            {/* biome-ignore lint/a11y/noNoninteractiveTabindex: mwg responsive-table 要求窄屏横向滚动容器可由纯键盘聚焦滚动 */}
            <div tabIndex={0} role="region" aria-labelledby="public-prices-heading" className="mt-4 overflow-x-auto">
              <table className="w-full min-w-[680px] border-collapse text-left text-sm">
                <caption className="sr-only">{copy.heading}</caption>
                <thead>
                  <tr className="border-b border-line text-xs text-ink-muted">
                    <th scope="col" className="py-2.5 pr-4 font-medium">
                      {copy.colItem}
                    </th>
                    <th scope="col" className="py-2.5 pr-4 font-medium">
                      {copy.colSupplier}
                    </th>
                    <th scope="col" className="py-2.5 pr-4 font-medium">
                      {copy.colListPrice}
                    </th>
                    <th scope="col" className="py-2.5 font-medium">
                      {copy.colPrice}
                    </th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-line">
                  {list.items.map((item) => (
                    <tr key={item.code}>
                      <th scope="row" className="py-3 pr-4 font-medium text-ink">
                        {item.feeType ? copy.fees[item.feeType] : item.model}
                        <span className="block font-mono text-xs font-normal text-ink-muted">{item.code}</span>
                      </th>
                      <td className="py-3 pr-4 text-ink-muted">{item.provider ? `${item.provider} · ${item.dataRegion}` : copy.thirdParty}</td>
                      <td className="py-3 pr-4 text-ink-muted">{priceCell(item, 'list')}</td>
                      <td className="py-3 font-medium text-brand-strong">{priceCell(item, 'merchant')}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </>
        )}
        {prices ? (
          <div className="mt-6">
            <h3 className="type-h3 font-bold text-ink">{copy.ratesHeading}</h3>
            {prices.rates.length === 0 ? (
              <p className="type-body mt-2 text-ink-muted">{prices.ratesWithheld ? copy.notAvailable : copy.noRates}</p>
            ) : (
              <ul className="type-body mt-2 space-y-1 text-ink-muted">
                {prices.rates.map((r) => (
                  <li key={r.currency}>
                    US$1 = {r.rate} {r.currency} · <time dateTime={r.date}>{r.date}</time> · {r.source}
                  </li>
                ))}
              </ul>
            )}
          </div>
        ) : null}
      </div>
    </section>
  )
}
