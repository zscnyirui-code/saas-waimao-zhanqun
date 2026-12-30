// 编辑器第一刀的页面数据：取渲染器演示站的首页（本机演示，不入库）。
import { AppError } from '@platform/core'
import { buildDemoSiteSpec } from '@platform/renderer/demo-site'
import type { PageData } from '@platform/sitespec'

export type EditorLocale = 'zh-CN' | 'en'

export const DEMO_HOME_ID = '00000000-0000-4000-8000-00000000d101'

export function demoHomePage(locale: EditorLocale): PageData {
  const home = buildDemoSiteSpec().pages.find((p) => p.type === 'HOME')
  const doc = home?.document as { locales: Record<string, PageData> } | undefined
  const page = doc?.locales[locale]
  if (!page) throw new AppError('not_found', 'demo home page missing')
  return structuredClone(page)
}

export { requiredBlockIdsOf } from '../../editor/puck-data.ts'
