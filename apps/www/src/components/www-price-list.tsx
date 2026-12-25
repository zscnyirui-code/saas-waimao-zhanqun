import type { PublicPriceList, PublicPriceRow } from '@/server/public-price-list'
import { getWwwCopy } from './www-shell'

function usd(micros: string | null): string {
  if (micros === null) return '—'
  return `US$${new Intl.NumberFormat('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 6 }).format(Number(micros) / 1_000_000)}`
}

/** 现行价目表的加价百分数，最多两位小数（如 25.5）；没有可算的单价时返回 null。一份价目表只有一个加价，单价取整会让小单价失真，所以取成本最大的一项。 */
function markupPercent(rows: PublicPriceRow[]): number | null {
  let largest: { cost: number; price: number } | null = null
  for (const row of rows) {
    for (const [cost, price] of [
      [row.input_cost, row.input_price],
      [row.output_cost, row.output_price],
      [row.cached_cost, row.cached_price],
      [row.unit_cost, row.unit_price],
    ] as const) {
      if (price !== null && Number(cost) > (largest?.cost ?? 0)) largest = { cost: Number(cost), price: Number(price) }
    }
  }
  return largest && Math.round((largest.price / largest.cost - 1) * 10_000) / 100
}

/** 页面说明文字里的“× 1.30 / +30%”跟随现行价目表；没有已发布价目表时保持原文。 */
export function followPublishedMarkup<T>(copy: T, priceList: PublicPriceList | undefined): T {
  const percent = priceList?.status === 'published' ? markupPercent(priceList.rows) : null
  if (percent === null) return copy
  const factor = new Intl.NumberFormat('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 4 }).format(1 + percent / 100)
  return JSON.parse(JSON.stringify(copy).replaceAll('1.30', factor).replaceAll('+30%', `+${percent}%`)) as T
}

/** A5-04 / A5-24：现行已发布价目表。模型按模型列原价与商户价，第三方按次费用单列。 */
export function WwwPriceList({ locale, priceList }: { locale: 'en' | 'zh-CN'; priceList: PublicPriceList }) {
  const copy = getWwwCopy(locale).pages.rates
  const regions = new Intl.DisplayNames([locale], { type: 'region' })
  const units = { TOKEN: copy.priceUnitMillion, IMAGE: copy.priceUnitIMAGE, VIDEO_SECOND: copy.priceUnitVIDEO_SECOND, COUNT: copy.priceUnitCOUNT }
  const fees = {
    X_POST: copy.priceFeeX_POST,
    AGGREGATOR_POST: copy.priceFeeAGGREGATOR_POST,
    KYB_CHECK: copy.priceFeeKYB_CHECK,
    SMS: copy.priceFeeSMS,
    WHATSAPP_MESSAGE: copy.priceFeeWHATSAPP_MESSAGE,
  }

  const feeName = (row: PublicPriceRow) => {
    // 同一类费用有两项时，带链接的 X 发帖要另起名，否则两行无法区分
    const linkPost = row.code === 'x_post_link' && rows.filter((other) => other.fee_type === row.fee_type).length > 1
    const name = linkPost ? copy.priceFeeX_POST_LINK : row.fee_type ? fees[row.fee_type] : row.code
    // 费用代码可带国家后缀，如 sms:my
    const country = /:([a-z]{2})$/.exec(row.code)?.[1]
    return country ? `${name} (${regions.of(country.toUpperCase())})` : name
  }

  const price = (row: PublicPriceRow, side: 'cost' | 'price') => {
    if (row.unit !== 'TOKEN') return usd(row[`unit_${side}`])
    const parts = [`${copy.priceInput} ${usd(row[`input_${side}`])}`, `${copy.priceOutput} ${usd(row[`output_${side}`])}`]
    if (row[`cached_${side}`] !== null) parts.push(`${copy.priceCached} ${usd(row[`cached_${side}`])}`)
    return parts.map((part) => (
      <span key={part} className="block whitespace-nowrap">
        {part}
      </span>
    ))
  }

  const rows = priceList.status === 'published' ? priceList.rows : []
  const tables = [
    {
      id: 'rates-model-prices-heading',
      title: copy.priceModelHeading,
      columns: [copy.priceColModel, copy.priceColProvider, copy.priceColRegion],
      rows: rows.filter((row) => row.kind === 'MODEL'),
      cells: (row: PublicPriceRow) => [row.model, row.provider, row.data_region ? regions.of(row.data_region) : ''],
    },
    {
      id: 'rates-fee-prices-heading',
      title: copy.priceFeeHeading,
      columns: [copy.priceColItem],
      rows: rows.filter((row) => row.kind === 'THIRD_PARTY'),
      cells: (row: PublicPriceRow) => [feeName(row)],
    },
  ]

  return (
    <section id="price-list" aria-labelledby="rates-price-list-heading" className="border-b border-line bg-surface px-4 py-12 md:px-8">
      <div className="mx-auto max-w-6xl">
        <h2 id="rates-price-list-heading" className="type-display-section text-ink">
          {copy.priceHeading}
        </h2>
        <p className="type-body mt-3 text-ink-muted">
          {priceList.status === 'published'
            ? copy.priceVersion.replace('{version}', String(priceList.version)).replace('{date}', priceList.effectiveDate)
            : priceList.status === 'none'
              ? copy.priceNotPublished
              : copy.priceUnavailable}
        </p>

        {tables
          .filter((table) => table.rows.length > 0)
          .map((table) => (
            <div key={table.id} className="mt-6">
              <h3 id={table.id} className="type-h2 text-ink">
                {table.title}
              </h3>
              {/* biome-ignore lint/a11y/useSemanticElements: mwg responsive-table 可滚动表格区域需显式 role="region" */}
              {/* biome-ignore lint/a11y/noNoninteractiveTabindex: mwg responsive-table 要求窄屏横向滚动容器可由纯键盘聚焦滚动 */}
              <div tabIndex={0} role="region" aria-labelledby={table.id} className="mt-4 overflow-x-auto">
                <table className="w-full min-w-[640px] border-collapse text-left text-sm">
                  <caption className="sr-only">{table.title}</caption>
                  <thead>
                    <tr className="border-b border-line text-xs text-ink-muted">
                      {[...table.columns, copy.priceColUnit, copy.priceColList, copy.priceColMerchant].map((column) => (
                        <th key={column} scope="col" className="py-2.5 pr-4 font-medium">
                          {column}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-line">
                    {table.rows.map((row) => {
                      const [head, ...rest] = table.cells(row)
                      return (
                        <tr key={row.code}>
                          <th scope="row" className="py-3 pr-4 font-medium text-ink">
                            {head}
                          </th>
                          {rest.map((cell, index) => (
                            <td key={table.columns[index + 1]} className="py-3 pr-4 text-ink-muted">
                              {cell}
                            </td>
                          ))}
                          <td className="py-3 pr-4 text-ink-muted">{units[row.unit]}</td>
                          <td className="py-3 pr-4 text-ink-muted">{price(row, 'cost')}</td>
                          <td className="py-3 pr-4 font-medium text-brand-strong">{price(row, 'price')}</td>
                        </tr>
                      )
                    })}
                  </tbody>
                </table>
              </div>
            </div>
          ))}
      </div>
    </section>
  )
}
