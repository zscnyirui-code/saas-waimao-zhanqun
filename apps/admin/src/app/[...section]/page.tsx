import { notFound } from 'next/navigation'
import { getTranslations } from 'next-intl/server'
import { AppShell } from '@/components/app-shell'
import { DESKTOP_NAV, MOBILE_NAV, type NavItem } from '@/components/nav'
import { requireSession } from '@/server/session'

export const dynamic = 'force-dynamic'

/** 导航里登记过的入口（含子项）；不在这里的地址一律 404 */
function findNavItem(href: string): NavItem | undefined {
  const all = [...DESKTOP_NAV, ...DESKTOP_NAV.flatMap((i) => i.children ?? []), ...MOBILE_NAV]
  return all.find((i) => i.href === href)
}

/** 各模块页面接入之前的占位：外壳、导航和键盘操作都能走通，正文只说明“尚未接入”，不放假数据 */
export default async function SectionPlaceholder({ params }: { params: Promise<{ section: string[] }> }) {
  const { section } = await params
  const href = `/${section.join('/')}`
  const item = findNavItem(href)
  if (!item) notFound()
  await requireSession()
  const t = await getTranslations()
  const title = t(`nav.${item.key}`)

  return (
    <AppShell current={href} title={title}>
      <h1 className="sr-only md:not-sr-only md:text-2xl md:font-semibold">{title}</h1>
      <section className="rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)] md:mt-6">
        <p className="text-sm font-medium text-ink">{t('common.notConnected')}</p>
        <p className="mt-1 text-sm text-ink-muted">{t('home.statPending')}</p>
        {item.key === 'more' ? (
          <ul className="mt-4 grid grid-cols-2 gap-2 sm:grid-cols-3">
            {DESKTOP_NAV.filter((i) => !MOBILE_NAV.some((m) => m.href === i.href)).map((i) => (
              <li key={i.key}>
                <a
                  href={i.href}
                  className="ui-interactive flex min-h-11 items-center rounded-[var(--radius-control)] border border-line px-3 text-sm hover:bg-surface-hover"
                >
                  {t(`nav.${i.key}`)}
                </a>
              </li>
            ))}
          </ul>
        ) : null}
      </section>
    </AppShell>
  )
}
