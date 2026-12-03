// 询盘页面的展示件（服务端组件）：状态徽标、等待时长、列表项、详情正文、买家信息。与 Figma D02 / M02 / M03 一致。
import Link from 'next/link'
import { getFormatter, getTranslations } from 'next-intl/server'
import { Badge, type Tone } from '@/components/ui/badge'
import { Card } from '@/components/ui/field'
import type { InquiryDetail, InquiryListItem, InquiryStatus } from '@/server/inquiries'
import { cn } from '@/lib/utils'

export const STATUS_TONE: Record<InquiryStatus, Tone> = {
  NEW: 'brand',
  IN_PROGRESS: 'warn',
  QUOTED: 'ok',
  NEGOTIATING: 'neutral',
  WON: 'ok',
  LOST: 'neutral',
  SPAM: 'danger',
}

export async function StatusBadge({ status }: { status: InquiryStatus }) {
  const t = await getTranslations('inquiries')
  return <Badge tone={STATUS_TONE[status]}>{t(`status.${status}`)}</Badge>
}

export async function waitingText(minutes: number): Promise<string> {
  const t = await getTranslations('inquiries')
  if (minutes < 60) return t('minutes', { n: minutes })
  if (minutes < 60 * 48) return t('hours', { n: Math.floor(minutes / 60) })
  return t('days', { n: Math.floor(minutes / 1440) })
}

/** 收到时间：今天显示时刻，7 天内显示星期，更早显示日期 */
export async function receivedLabel(d: Date): Promise<string> {
  const f = await getFormatter()
  const now = Date.now()
  const age = now - d.getTime()
  if (age < 86_400_000 && new Date(now).toDateString() === d.toDateString()) return f.dateTime(d, { hour: '2-digit', minute: '2-digit' })
  if (age < 7 * 86_400_000) return f.dateTime(d, { weekday: 'short' })
  return f.dateTime(d, { month: 'short', day: 'numeric' })
}

export async function countryName(code: string | null): Promise<string | null> {
  if (!code) return null
  const f = await getFormatter()
  try {
    // next-intl 的格式器不带地区名；用标准 Intl.DisplayNames，语言跟随后台语言
    const locale = (f as unknown as { locale?: string }).locale
    return new Intl.DisplayNames([locale ?? 'zh-CN'], { type: 'region' }).of(code) ?? code
  } catch {
    return code
  }
}

export async function InquiryListRow({ item, href, mobileHref, selected }: { item: InquiryListItem; href: string; mobileHref: string; selected: boolean }) {
  const t = await getTranslations('inquiries')
  const country = await countryName(item.buyerCountry)
  const waiting = item.waitingMinutes === null ? null : await waitingText(item.waitingMinutes)
  const body = (
    <>
      <div className="flex items-start justify-between gap-3">
        <span className="min-w-0 truncate text-sm font-semibold text-ink">{item.buyerName ?? t('unknownBuyer')}</span>
        <span className="shrink-0 text-xs text-ink-subtle">{await receivedLabel(item.receivedAt)}</span>
      </div>
      <p className="mt-0.5 truncate text-xs text-ink-muted">{[item.buyerCompany, country].filter(Boolean).join(' · ') || '—'}</p>
      <p className="mt-1.5 truncate text-sm text-ink">{item.subject ?? t('noSubject')}</p>
      <div className="mt-2 flex flex-wrap items-center gap-2">
        <StatusBadge status={item.status} />
        {item.qualityTier === 'HIGH_INTENT' ? <Badge tone="ok">{t('quality.HIGH_INTENT')}</Badge> : null}
        {waiting ? (
          <span className={cn('text-xs', item.overdue ? 'font-medium text-danger' : 'text-ink-subtle')}>
            {item.overdue ? `${t('overdue')} · ` : ''}
            {t('waiting', { time: waiting })}
          </span>
        ) : null}
      </div>
    </>
  )
  const base = 'ui-interactive block px-4 py-3.5 hover:bg-surface-hover'
  return (
    <li>
      {/* 桌面：留在三栏收件箱里切换右侧详情；手机：进单独的详情页（Figma M02 → M03） */}
      <Link
        href={href}
        aria-current={selected ? 'true' : undefined}
        className={cn(base, 'hidden lg:block', selected && 'border-l-3 border-brand bg-brand-soft hover:bg-brand-soft')}
      >
        {body}
      </Link>
      <Link href={mobileHref} className={cn(base, 'lg:hidden')}>
        {body}
      </Link>
    </li>
  )
}

export async function InquiryBody({ inquiry, uiLocale }: { inquiry: InquiryDetail; uiLocale: string }) {
  const t = await getTranslations('inquiries')
  const f = await getFormatter()
  const tr = inquiry.translations[uiLocale]
  const showTranslation = tr?.message && tr.message !== inquiry.message
  return (
    <div className="grid gap-3">
      <div className="flex flex-wrap items-center gap-2 text-xs text-ink-muted">
        <StatusBadge status={inquiry.status} />
        {inquiry.qualityTier ? (
          <Badge tone={inquiry.qualityTier === 'SUSPICIOUS' ? 'warn' : inquiry.qualityTier === 'HIGH_INTENT' ? 'ok' : 'neutral'}>
            {t(`quality.${inquiry.qualityTier}`)}
          </Badge>
        ) : null}
        <Badge tone="neutral" className="bg-transparent px-0">
          {t(`channel.${inquiry.channel}` as 'channel.WEB_FORM')}
          {inquiry.landingUrl ? ` · ${safePath(inquiry.landingUrl)}` : ''}
        </Badge>
      </div>
      {inquiry.subject ? <h2 className="text-base font-semibold text-ink">{inquiry.subject}</h2> : null}
      <div className="rounded-[var(--radius-control)] bg-surface-muted p-3.5">
        <p className="text-xs text-ink-muted">
          {t('original')}
          {inquiry.language ? ` · ${inquiry.language}` : ''} · {f.dateTime(inquiry.receivedAt, { dateStyle: 'medium', timeStyle: 'short' })}
        </p>
        <p className="mt-1.5 whitespace-pre-wrap break-words text-sm leading-6 text-ink">{inquiry.message}</p>
      </div>
      {showTranslation ? (
        <div className="rounded-[var(--radius-control)] bg-surface-muted p-3.5">
          <p className="text-xs text-ink-muted">{t('translated')}</p>
          <p className="mt-1.5 whitespace-pre-wrap break-words text-sm leading-6 text-ink">{tr?.message}</p>
        </div>
      ) : null}
      {inquiry.summary ? (
        <div className="rounded-[var(--radius-control)] bg-brand-soft p-3.5">
          <p className="text-xs text-brand">{t('summary')}</p>
          <p className="mt-1.5 whitespace-pre-wrap break-words text-sm leading-6 text-ink">{inquiry.summary}</p>
        </div>
      ) : null}
      {inquiry.products.length > 0 ? (
        <div>
          <p className="text-xs font-medium text-ink-muted">{t('products')}</p>
          <ul className="mt-1.5 flex flex-wrap gap-1.5">
            {inquiry.products.map((p) => (
              <li key={p.id}>
                <Link
                  href={`/products/${p.id}`}
                  className="ui-interactive inline-flex rounded-full border border-line px-2.5 py-0.5 text-xs text-ink hover:bg-surface-hover"
                >
                  {p.name}
                </Link>
              </li>
            ))}
          </ul>
        </div>
      ) : null}
    </div>
  )
}

/** 地址只显示路径部分，避免整串外部链接撑破布局 */
function safePath(url: string): string {
  try {
    return new URL(url).pathname
  } catch {
    return url.slice(0, 60)
  }
}

export async function BuyerCard({ inquiry, assigneeName }: { inquiry: InquiryDetail; assigneeName: string | null }) {
  const t = await getTranslations('inquiries')
  const country = await countryName(inquiry.buyerCountry)
  const hidden = <span className="text-ink-subtle">{t('hidden')}</span>
  const rows: [string, React.ReactNode][] = [
    [t('company'), inquiry.buyerCompany ?? '—'],
    [t('country'), country ?? '—'],
    [t('email'), inquiry.contactRedacted ? hidden : (inquiry.buyerEmail ?? '—')],
    [t('phone'), inquiry.contactRedacted ? hidden : (inquiry.buyerPhone ?? '—')],
    [
      t('source'),
      [t(`channel.${inquiry.channel}` as 'channel.WEB_FORM'), inquiry.referrerUrl ? hostOf(inquiry.referrerUrl) : null].filter(Boolean).join(' → '),
    ],
    [t('assignee'), assigneeName ?? t('unassigned')],
  ]
  const utm = Object.entries(inquiry.utm)
  return (
    <Card aria-labelledby="buyer-title" className="p-5">
      <h2 id="buyer-title" className="text-base font-semibold">
        {t('buyerInfo')}
      </h2>
      <dl className="mt-3 grid grid-cols-[5rem_1fr] gap-x-3 gap-y-3 text-sm lg:grid-cols-1 lg:gap-y-1">
        {rows.map(([k, v]) => (
          <div key={k} className="contents lg:mb-2 lg:block">
            <dt className="text-xs text-ink-muted lg:mb-0.5">{k}</dt>
            <dd className="min-w-0 break-words text-ink">{v}</dd>
          </div>
        ))}
        {utm.length > 0 ? (
          <div className="contents lg:block">
            <dt className="text-xs text-ink-muted lg:mb-0.5">{t('utm')}</dt>
            <dd className="min-w-0 break-words text-xs text-ink-muted">{utm.map(([k, v]) => `${k}=${v}`).join(' · ')}</dd>
          </div>
        ) : null}
      </dl>
    </Card>
  )
}

function hostOf(url: string): string {
  try {
    return new URL(url).host
  } catch {
    return url.slice(0, 60)
  }
}

export async function Timeline({ inquiry, names }: { inquiry: InquiryDetail; names: Map<string, string> }) {
  const t = await getTranslations('inquiries')
  const f = await getFormatter()
  const describe = (e: InquiryDetail['events'][number]): string => {
    const p = e.payload
    if (e.type === 'STATUS_CHANGE' && typeof p.to === 'string') return `${t(`status.${p.from as InquiryStatus}`)} → ${t(`status.${p.to as InquiryStatus}`)}`
    if (e.type === 'ASSIGN') return `→ ${typeof p.to === 'string' ? (names.get(p.to) ?? '—') : t('unassigned')}`
    if (e.type === 'NOTE' && typeof p.text === 'string') return p.text
    if (e.type === 'TAGS_CHANGED') {
      const add = Array.isArray(p.added) ? p.added.map((x) => `+${String(x)}`) : []
      const rm = Array.isArray(p.removed) ? p.removed.map((x) => `−${String(x)}`) : []
      return [...add, ...rm].join(' ')
    }
    return ''
  }
  return (
    <Card aria-labelledby="timeline-title" className="p-5">
      <h2 id="timeline-title" className="text-base font-semibold">
        {t('timeline')}
      </h2>
      {inquiry.events.length === 0 ? (
        <p className="mt-3 text-sm text-ink-muted">{t('timelineEmpty')}</p>
      ) : (
        <ol className="mt-3 grid gap-3 border-l border-line pl-4">
          {inquiry.events.map((e) => (
            <li key={e.id} className="relative">
              <span aria-hidden="true" className="absolute -left-[1.3rem] top-1.5 size-2 rounded-full bg-line-strong" />
              <p className="text-xs text-ink-muted">
                <span className="font-medium text-ink">{t(`event.${e.type}` as 'event.NOTE')}</span> ·{' '}
                {e.actorId ? (names.get(e.actorId) ?? t(`actor.${e.actorType}` as 'actor.USER')) : t(`actor.${e.actorType}` as 'actor.USER')} ·{' '}
                <time dateTime={e.createdAt.toISOString()}>{f.dateTime(e.createdAt, { dateStyle: 'short', timeStyle: 'short' })}</time>
              </p>
              {describe(e) ? <p className="mt-0.5 whitespace-pre-wrap break-words text-sm text-ink">{describe(e)}</p> : null}
            </li>
          ))}
        </ol>
      )}
    </Card>
  )
}
