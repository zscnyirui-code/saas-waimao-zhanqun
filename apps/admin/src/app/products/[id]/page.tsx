// /products/[id] 产品编辑（Figma D24）：标题区；标签页（GET ?tab=）基本信息、参数、价格与起订、变体、多语言、版本历史；
// 右栏完整度（逐项）、上下架与删除、被引用、最近版本。没有写权限只读；看不到一律 404。
import { ChevronLeft, CircleCheck, CircleX, ExternalLink, Lock } from 'lucide-react'
import Link from 'next/link'
import { notFound } from 'next/navigation'
import { getFormatter, getLocale, getTranslations } from 'next-intl/server'
import type { ReactNode } from 'react'
import { formatMoney } from '@/app/customers/shared'
import { AppShell } from '@/components/app-shell'
import { Badge } from '@/components/ui/badge'
import { Card } from '@/components/ui/field'
import { cn } from '@/lib/utils'
import { UUID_RE } from '@/server/member'
import { load } from '@/server/page-load'
import { ACTIVATE_THRESHOLD, attributeLabel, getProduct, listCategories } from '@/server/products'
import { requireSession } from '@/server/session'
import { PRODUCT_TABS, type ProductTab, type SP, STATUS_TONE } from '../shared'
import { AddPriceDialog, BasicForm, CopyForm, DeleteProductDialog, RemoveButton, StatusButton, VariantDialog } from './editor'

export const dynamic = 'force-dynamic'

/** 后台展示的语言：英文、中文在前，其余按站点常用排 */
const COPY_LOCALES = ['en', 'zh-CN', 'es', 'de', 'fr', 'ar', 'ru', 'pt', 'ja']

function Section({ title, action, children }: { title: string; action?: ReactNode; children: ReactNode }) {
  return (
    <Card className="p-4 md:p-5">
      <div className="mb-3 flex items-center justify-between gap-2">
        <h2 className="text-base font-semibold">{title}</h2>
        {action}
      </div>
      {children}
    </Card>
  )
}

/** 事实值是带类型标记的对象（0340 的 b_fact_value_ok）：text、number、range、enum、date、boolean、list */
function factValue(v: unknown, unit: string | null, yes: string, no: string): string {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return '—'
  const o = v as Record<string, unknown>
  const u = (o.unit as string | undefined) ?? unit
  const withUnit = (x: string) => (u ? `${x} ${u}` : x)
  switch (o.t) {
    case 'text':
      return String(o.text ?? '—')
    case 'number':
      return withUnit(String(o.n))
    case 'range':
      return withUnit(`${o.min ?? ''}–${o.max ?? ''}`)
    case 'enum':
      return String(o.code)
    case 'date':
      return String(o.date)
    case 'boolean':
      return o.b ? yes : no
    case 'list':
      return Array.isArray(o.items) ? o.items.join(', ') : '—'
    default:
      return '—'
  }
}

export default async function ProductDetailPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<SP> }) {
  const { id } = await params
  if (!UUID_RE.test(id)) notFound()
  const sp = await searchParams
  const rawTab = Array.isArray(sp.tab) ? sp.tab[0] : sp.tab
  const tab: ProductTab = (PRODUCT_TABS as readonly string[]).includes(rawTab ?? '') ? (rawTab as ProductTab) : 'basic'
  const session = await requireSession()
  const t = await getTranslations('products')
  const f = await getFormatter()
  const locale = await getLocale()
  const res = await load(async (db) => {
    const product = await getProduct(db, session, id)
    if (!product) return { product: null, categories: [] }
    return { product, categories: await listCategories(db, session) }
  })
  if (res.ok && !res.data.product) notFound()
  if (!res.ok || !res.data.product) {
    return (
      <AppShell current="/products" title={t('title')}>
        <Card className="p-5 text-sm">{!res.ok && res.reason === 'no_member' ? t('noMember') : t('dbDown')}</Card>
      </AppShell>
    )
  }
  const p = res.data.product
  const w = p.caps.canWrite
  const money = (minor: number, currency: string) => formatMoney({ currency, amountMinor: minor }, locale)
  const variantName = (vid: string | null) => (vid ? (p.variants.find((v) => v.id === vid)?.modelNo ?? '—') : t('allVariants'))
  const itemLabel = (key: string) => (key.startsWith('attr:') ? attributeLabel(key.slice(5), locale) : t(`completenessItems.${key}`))
  const baseItems = p.completeness.items.filter((i) => !i.key.startsWith('attr:'))
  const attrItems = p.completeness.items.filter((i) => i.key.startsWith('attr:'))
  const missingAttrs = attrItems.filter((i) => !i.ok)
  const copies = new Map(p.copies.map((c) => [c.locale, c]))
  const shownLocales = [...new Set([...COPY_LOCALES.filter((l) => l === 'en' || l === 'zh-CN' || copies.has(l)), ...p.copies.map((c) => c.locale)])]

  return (
    <AppShell current="/products" title={p.nameZh}>
      <Link href="/products" className="ui-interactive inline-flex min-h-8 items-center gap-1 text-sm text-ink-muted hover:text-ink">
        <ChevronLeft aria-hidden="true" size={16} />
        {t('backToList')}
      </Link>
      <header className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1">
        <h1 className="text-xl font-semibold md:text-2xl">
          {p.nameZh}
          {p.modelNo ? <span className="ml-2 text-base font-normal text-ink-muted">· {p.modelNo}</span> : null}
        </h1>
        <Badge tone={STATUS_TONE[p.status]}>{t(`status.${p.status}`)}</Badge>
        <span className="w-full text-xs text-ink-muted md:w-auto">
          {t('lastEdited', { at: f.dateTime(p.updatedAt, { dateStyle: 'medium', timeStyle: 'short' }) })}
        </span>
      </header>

      <nav aria-label={t('tabsLabel')} className="mt-4 border-b border-line">
        <ul className="-mb-px flex gap-4 overflow-x-auto [scrollbar-width:none]">
          {PRODUCT_TABS.map((k) => (
            <li key={k} className="shrink-0">
              <Link
                href={k === 'basic' ? `/products/${p.id}` : `/products/${p.id}?tab=${k}`}
                aria-current={tab === k ? 'page' : undefined}
                className={cn(
                  'ui-interactive inline-flex min-h-10 items-center border-b-2 px-1 text-sm',
                  tab === k ? 'border-brand font-medium text-brand' : 'border-transparent text-ink-muted hover:text-ink',
                )}
              >
                {t(`tabs.${k}`)}
              </Link>
            </li>
          ))}
        </ul>
      </nav>

      <div className="mt-4 grid gap-4 lg:grid-cols-[minmax(0,1fr)_18rem]">
        <div className="grid min-w-0 content-start gap-4">
          {tab === 'basic' ? (
            <Section title={t('tabs.basic')}>
              <BasicForm
                canWrite={w}
                categories={res.data.categories}
                v={{
                  id: p.id,
                  nameZh: p.nameZh,
                  modelNo: p.modelNo,
                  sku: p.sku,
                  slug: p.slug,
                  categoryId: p.category?.id ?? null,
                  priceDisplay: p.priceDisplay,
                }}
              />
            </Section>
          ) : null}

          {tab === 'specs' ? (
            <Section
              title={t('tabs.specs')}
              action={
                p.canReadFactLedger ? (
                  <Link href="/facts" className="ui-interactive inline-flex items-center gap-1 text-xs text-brand hover:text-brand-strong">
                    {t('manageFacts')}
                    <ExternalLink aria-hidden="true" size={12} />
                  </Link>
                ) : null
              }
            >
              {p.canReadFactLedger ? <p className="mb-3 text-xs text-ink-muted">{t('specsHint')}</p> : null}
              {p.facts.length === 0 ? (
                <p className="text-sm text-ink-muted">{p.canReadFactLedger ? t('noFacts') : '—'}</p>
              ) : (
                <dl className="divide-y divide-line text-sm">
                  {p.facts.map((x) => (
                    <div key={x.id} className="grid grid-cols-[minmax(0,1fr)_auto] gap-x-3 gap-y-0.5 py-2 sm:grid-cols-[12rem_minmax(0,1fr)_auto]">
                      <dt className="col-start-1 row-start-1 text-ink-muted sm:col-auto sm:row-auto">{attributeLabel(x.attributeKey, locale)}</dt>
                      <dd className="col-span-2 row-start-2 break-words sm:col-span-1 sm:row-auto">{factValue(x.value, x.unit, t('yes'), t('no'))}</dd>
                      <dd className="col-start-2 row-start-1 justify-self-end sm:col-auto sm:row-auto">
                        <Badge tone={x.status === 'CONFIRMED' ? 'ok' : x.status === 'EXPIRED' ? 'danger' : 'neutral'}>{t(`factStatus.${x.status}`)}</Badge>
                      </dd>
                    </div>
                  ))}
                </dl>
              )}
            </Section>
          ) : null}

          {tab === 'prices' ? (
            <Section
              title={t('tabs.prices')}
              action={w ? <AddPriceDialog productId={p.id} variants={p.variants} internal={p.caps.seesInternalPrices} /> : null}
            >
              {p.prices.length === 0 ? (
                <p className="text-sm text-ink-muted">{p.priceDisplay === 'INQUIRY' ? t('priceOnInquiry') : t('noPrices')}</p>
              ) : (
                <ul className="divide-y divide-line text-sm">
                  {p.prices.map((x) => {
                    const internal = x.kind === 'COST' || x.kind === 'FLOOR'
                    return (
                      <li key={x.id} className="flex items-center gap-3 py-2">
                        <div className="min-w-0 flex-1">
                          <p className="font-medium tabular-nums">
                            {x.kind === 'RANGE' && x.priceMaxMinor !== null
                              ? `${money(x.priceMinor, x.currency)} – ${money(x.priceMaxMinor, x.currency)}`
                              : money(x.priceMinor, x.currency)}
                          </p>
                          <p className="text-xs text-ink-muted">
                            {[t(`priceKinds.${x.kind}`), x.kind === 'TIER' ? t('moqShort', { n: x.minQty ?? 0 }) : null, variantName(x.variantId)]
                              .filter(Boolean)
                              .join(' · ')}
                          </p>
                        </div>
                        {internal ? (
                          <Badge tone="warn">
                            <Lock aria-hidden="true" size={12} />
                            {t('internal')}
                          </Badge>
                        ) : (
                          <Badge tone={x.public ? 'ok' : 'neutral'}>{x.public ? t('public') : t('notPublic')}</Badge>
                        )}
                        {w ? <RemoveButton kind="price" productId={p.id} id={x.id} label={`${t('remove')} ${t(`priceKinds.${x.kind}`)}`} /> : null}
                      </li>
                    )
                  })}
                </ul>
              )}
              <p className="mt-3 text-xs text-ink-subtle">{t('pricePublicHint')}</p>
            </Section>
          ) : null}

          {tab === 'variants' ? (
            <Section title={t('tabs.variants')} action={w ? <VariantDialog productId={p.id} /> : null}>
              {p.variants.length === 0 ? (
                <p className="text-sm text-ink-muted">{t('noVariants')}</p>
              ) : (
                <ul className="divide-y divide-line text-sm">
                  {p.variants.map((v) => (
                    <li key={v.id} className="flex items-center gap-2 py-2">
                      <div className="min-w-0 flex-1">
                        <p className="font-medium">
                          {v.modelNo}
                          {v.sku ? <span className="ml-2 text-xs font-normal text-ink-muted">{v.sku}</span> : null}
                        </p>
                        <p className="truncate text-xs text-ink-muted">
                          {Object.entries(v.optionValues)
                            .map(([k, x]) => `${attributeLabel(k, locale)}: ${x}`)
                            .join(' · ') || t('noOptions')}
                        </p>
                      </div>
                      {w ? (
                        <>
                          <VariantDialog productId={p.id} v={v} />
                          <RemoveButton kind="variant" productId={p.id} id={v.id} label={`${t('remove')} ${v.modelNo}`} />
                        </>
                      ) : null}
                    </li>
                  ))}
                </ul>
              )}
            </Section>
          ) : null}

          {tab === 'copy'
            ? shownLocales.map((l) => {
                const c = copies.get(l)
                return (
                  <Section
                    key={l}
                    title={`${t('copyFor')} · ${l}`}
                    action={c ? <span className="text-xs text-ink-muted">{t(`author.${c.authorType}`)}</span> : <Badge>{t('missing')}</Badge>}
                  >
                    <CopyForm
                      productId={p.id}
                      canWrite={w}
                      v={{
                        locale: l,
                        title: c?.title ?? '',
                        description: c?.description ?? null,
                        sellingPoints: c?.sellingPoints ?? [],
                        applications: c?.applications ?? [],
                      }}
                    />
                  </Section>
                )
              })
            : null}

          {tab === 'history' ? (
            <Section title={t('tabs.history')}>
              <ol className="divide-y divide-line text-sm">
                {p.revisions.map((r) => (
                  <li key={r.revision} className="flex items-baseline gap-3 py-2">
                    <span className="w-10 shrink-0 font-mono text-xs text-ink-muted">v{r.revision}</span>
                    <span className="min-w-0 flex-1 break-words">{r.changeNote ?? '—'}</span>
                    <time dateTime={r.createdAt.toISOString()} className="shrink-0 text-xs text-ink-muted tabular-nums">
                      {f.dateTime(r.createdAt, { dateStyle: 'short', timeStyle: 'short' })}
                    </time>
                  </li>
                ))}
              </ol>
            </Section>
          ) : null}
        </div>

        <aside className="grid content-start gap-4" aria-label={t('sidebar')}>
          <Section title={t('completeness')} action={<span className="text-lg font-semibold tabular-nums">{p.completeness.score}%</span>}>
            <ul className="grid gap-1.5 text-sm">
              {[...baseItems, ...(attrItems.length ? [{ key: 'attrs', ok: missingAttrs.length === 0 }] : [])].map((i) => (
                <li key={i.key} className="flex items-center gap-2">
                  {i.ok ? (
                    <CircleCheck aria-hidden="true" size={16} className="shrink-0 text-ok" />
                  ) : (
                    <CircleX aria-hidden="true" size={16} className="shrink-0 text-ink-subtle" />
                  )}
                  <span className={i.ok ? '' : 'text-ink-muted'}>
                    {i.key === 'attrs' ? t('attrsConfirmed', { done: attrItems.length - missingAttrs.length, total: attrItems.length }) : itemLabel(i.key)}
                  </span>
                  <span className="sr-only">{i.ok ? t('done') : t('todo')}</span>
                </li>
              ))}
            </ul>
            {missingAttrs.length ? (
              <details className="mt-2 text-xs text-ink-muted">
                <summary className="ui-interactive cursor-pointer text-brand">{t('missingAttrs', { n: missingAttrs.length })}</summary>
                <p className="mt-1 leading-relaxed">{missingAttrs.map((i) => itemLabel(i.key)).join('、')}</p>
              </details>
            ) : null}
            {p.status !== 'ACTIVE' && !p.caps.canActivate ? <p className="mt-3 text-xs text-warn">{t('activateNeeds', { n: ACTIVATE_THRESHOLD })}</p> : null}
            {w ? (
              <div className="mt-3 grid gap-2">
                {p.status !== 'ACTIVE' ? <StatusButton id={p.id} to="ACTIVE" label={t('activate')} variant="default" /> : null}
                {p.status === 'ACTIVE' ? <StatusButton id={p.id} to="DISCONTINUED" label={t('discontinue')} /> : null}
                {p.status === 'DISCONTINUED' ? <StatusButton id={p.id} to="DRAFT" label={t('backToDraft')} /> : null}
                {p.status !== 'ACTIVE' ? <DeleteProductDialog id={p.id} name={p.nameZh} /> : null}
              </div>
            ) : null}
          </Section>
          <Section title={t('usage')}>
            <dl className="grid grid-cols-2 gap-2 text-sm">
              <dt className="text-ink-muted">{t('quoteLines')}</dt>
              <dd className="text-right tabular-nums">{p.usage.quoteLines}</dd>
              <dt className="text-ink-muted">{t('images')}</dt>
              <dd className="text-right tabular-nums">{Object.values(p.assetCounts).reduce((a, b) => a + b, 0)}</dd>
              <dt className="text-ink-muted">{t('tabs.variants')}</dt>
              <dd className="text-right tabular-nums">{p.variants.length}</dd>
            </dl>
          </Section>
          <Section title={t('recentRevisions')}>
            <ol className="grid gap-1.5 text-xs">
              {p.revisions.slice(0, 3).map((r) => (
                <li key={r.revision} className="flex gap-2">
                  <span className="font-mono text-ink-muted">v{r.revision}</span>
                  <span className="min-w-0 flex-1 truncate">{r.changeNote ?? '—'}</span>
                </li>
              ))}
            </ol>
            <Link href={`/products/${p.id}?tab=history`} className="mt-2 inline-block text-xs text-brand hover:text-brand-strong">
              {t('allRevisions')}
            </Link>
          </Section>
        </aside>
      </div>
    </AppShell>
  )
}
