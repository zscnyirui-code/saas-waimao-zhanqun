// 编辑器第一刀的页面数据：取渲染器演示站的首页（本机演示，不入库）。
import { AppError } from '@platform/core'
import { buildDemoSiteSpec } from '@platform/renderer/demo-site'
import { coreRegistry, type PageData } from '@platform/sitespec'

export type EditorLocale = 'zh-CN' | 'en'

export const DEMO_HOME_ID = '00000000-0000-4000-8000-00000000d101'

export function demoHomePage(locale: EditorLocale): PageData {
  const home = buildDemoSiteSpec().pages.find((p) => p.type === 'HOME')
  const doc = home?.document as { locales: Record<string, PageData> } | undefined
  const page = doc?.locales[locale]
  if (!page) throw new AppError('not_found', 'demo home page missing')
  return structuredClone(page)
}

/** 必需区块：询盘入口（询盘表单）——C3-05 不许删、不许隐藏 */
export function requiredBlockIdsOf(page: PageData): string[] {
  const out: string[] = []
  const walk = (list: unknown[]): void => {
    for (const b of list) {
      const blk = b as { type?: string; props?: Record<string, unknown> }
      if (blk?.type && coreRegistry.get(blk.type)?.inquiryEntry && typeof blk.props?.id === 'string') out.push(blk.props.id)
    }
  }
  walk(page.content as unknown[])
  return out
}
