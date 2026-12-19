import Link from 'next/link'
import { getLocale, getTranslations } from 'next-intl/server'
import { AppShell } from '@/components/app-shell'
import { AssetsDesktopWorkbench } from '@/components/desktop/catalog-assets'
import { parseCatalogViewState } from '@/components/desktop/catalog-data'
import { MobileCollectionView } from '@/components/mobile/mobile-list-shell'
import { parseMobileViewState } from '@/components/mobile/view-state'
import { Button } from '@/components/ui/button'
import { isValidUuid } from '@/server/api-http'
import { isUnprovisionedLocalDemoSession } from '@/server/demo-workspace-guard'
import { requireSession } from '@/server/session'
import en from './usage/en.json'
import zhCN from './usage/zh-CN.json'

export const dynamic = 'force-dynamic'

/** 素材库页面：手机端保留 M12（Figma 2:3 · 2292:10293），桌面端挂载素材工作台并默认开启实时存储用量直连 */
export default async function AssetsPage({ searchParams }: { searchParams: Promise<{ state?: string | string[]; live?: string | string[] }> }) {
  const session = await requireSession()
  const [locale, t, params, unprovisionedDemo] = await Promise.all([getLocale(), getTranslations(), searchParams, isUnprovisionedLocalDemoSession(session)])
  const title = t('nav.assets')
  const usageTitle = (locale === 'en' ? en : zhCN).title
  const liveParam = Array.isArray(params.live) ? params.live[0] : params.live
  const liveStorage = liveParam === '0' ? false : liveParam === '1' || (!unprovisionedDemo && isValidUuid(session.tenantId) && isValidUuid(session.userId))

  return (
    <AppShell current="/assets" title={title}>
      <div className="md:hidden">
        <MobileCollectionView kind="assets" locale={locale} initialState={parseMobileViewState(params.state)} />
        <div className="mx-auto mt-4 max-w-2xl">
          <Button asChild variant="outline" className="min-h-11 w-full sm:w-auto">
            <Link href="/assets/usage">{usageTitle}</Link>
          </Button>
        </div>
      </div>
      <div className="hidden md:block">
        <AssetsDesktopWorkbench locale={locale} usageTitle={usageTitle} initialState={parseCatalogViewState(params.state)} liveStorage={liveStorage} />
      </div>
    </AppShell>
  )
}
