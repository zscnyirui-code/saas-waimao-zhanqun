// Names the pages a publish leaves blocks out of because they still hold example text.
import type { SiteLocale } from '@platform/core'
import { exampleMarks } from '@platform/renderer/unfilled-examples'
import type { PageData } from '@platform/sitespec'
import type { PublishNotice } from '@/server/certification-claims'

export function exampleBlockNotices(
  pages: readonly { readonly route: string; readonly locale: SiteLocale; readonly document: PageData }[],
  ui: 'en' | 'zh-CN',
): PublishNotice[] {
  const routes = [...new Set(pages.filter((p) => exampleMarks(p.document, p.locale).some((m) => m.left)).map((p) => p.route))].sort()
  if (routes.length === 0) return []
  const text =
    ui === 'en'
      ? `Blocks still holding example text are not on the published site. Pages: ${routes.join(', ')}.`
      : `仍是示例内容的区块不会出现在发布的网站上。涉及页面：${routes.join('、')}。`
  return [{ text, href: '/editor' }]
}
