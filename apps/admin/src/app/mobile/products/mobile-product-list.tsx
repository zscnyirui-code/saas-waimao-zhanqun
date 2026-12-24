import Link from 'next/link'
import type { MerchantProductRowView } from '@/components/desktop/catalog-products'
import shellEn from '@/components/mobile/messages/en.json'
import shellZh from '@/components/mobile/messages/zh-CN.json'
import en from './messages/en.json'
import zhCN from './messages/zh-CN.json'

export function MobileProductList({ locale, products }: { locale: string; products: readonly MerchantProductRowView[] }) {
  const copy = locale === 'en' ? en : zhCN
  const shell = locale === 'en' ? shellEn : shellZh

  return (
    <div className="mx-auto max-w-2xl space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2">
          <Link
            href="/more"
            className="ui-interactive inline-flex min-h-11 items-center rounded-[var(--radius-control)] border border-line bg-surface px-2.5 text-xs font-medium text-ink-muted hover:bg-surface-hover hover:text-ink"
          >
            ‹ {shell.backToMore}
          </Link>
          <h1 className="text-xl font-bold text-ink">{shell.products.title}</h1>
        </div>
        <Link href="/products" className="ui-interactive inline-flex min-h-11 items-center text-xs font-medium text-brand hover:text-brand-strong">
          {shell.desktopViewLink}
        </Link>
      </div>

      <ul aria-label={copy.productListLabel} className="space-y-2.5">
        {products.map((product) => (
          <li
            key={product.id}
            className="flex min-w-0 items-start justify-between gap-3 rounded-[var(--radius-card)] border border-line bg-surface p-4 shadow-[var(--shadow-card)]"
          >
            <div className="min-w-0 space-y-1 [overflow-wrap:anywhere]">
              <p className="text-sm font-semibold text-ink">{product.nameZh}</p>
              {product.sku ? <p className="font-mono text-xs text-ink-muted">{product.sku}</p> : null}
            </div>
            <span className="shrink-0 rounded-full bg-surface-muted px-2 py-0.5 text-xs font-medium text-ink-muted">
              {copy.productStatus[product.status as keyof typeof copy.productStatus] ?? product.status}
            </span>
          </li>
        ))}
      </ul>
    </div>
  )
}
