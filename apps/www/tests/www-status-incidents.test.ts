// @vitest-environment happy-dom
// WWW-STATUS-INCIDENTS（UI-WW-02）独立验收测试（J2-03 TDD 先行）：
// 1. /status 公开状态页严格零假可用性百分比（无 99.x% / 100% uptime），保留「状态源待接入 / 静态说明」，并展示静态历史演练/维护公告列表与 >=44px（min-h-11）详情入口链接；
// 2. /status/incidents/[id] 详情页使用语义 <ol> 时间线呈现阶段节点（发现/启动 → 定位/处置 → 恢复/复盘）、唯一 <h1>、唯一 generateMetadata 标题及返回 /status 链接；
// 3. 未知事件 id 严格触发 Next.js notFound()（HTTP 404）；
// 4. 中英双语完整，英文零中文残留，零硬编码 hex 色值与零原型/模拟字样。
import { existsSync, readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createElement as h } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import { WwwStatusPage } from '@/components/www-status-page'

const { notFoundMock, getLocaleMock, getTranslationsMock } = vi.hoisted(() => ({
  notFoundMock: vi.fn(() => {
    const err = new Error('NEXT_HTTP_ERROR_FALLBACK;404')
    ;(err as Error & { digest?: string }).digest = 'NEXT_HTTP_ERROR_FALLBACK;404'
    throw err
  }),
  getLocaleMock: vi.fn(async () => 'zh-CN'),
  getTranslationsMock: vi.fn(async () => {
    const loc = await getLocaleMock()
    return (key: string) => (key === 'common.skipToContent' ? (loc === 'en' ? 'Skip to content' : '跳到正文') : key)
  }),
}))

vi.mock('next/navigation', () => ({ notFound: notFoundMock }))
vi.mock('next-intl/server', () => ({
  getLocale: getLocaleMock,
  getTranslations: getTranslationsMock,
}))
vi.mock('@/components/language-switcher', () => ({
  LanguageSwitcher: () => h('div', { 'data-mock-lang': 'true' }, 'Lang'),
}))

const HERE = dirname(fileURLToPath(import.meta.url))
const WWW_SRC = resolve(HERE, '../src')

interface IncidentTimelineStep {
  phase: 'detected' | 'mitigating' | 'resolved'
  phaseLabel: string
  atIso: string
  title: string
  detail: string
}

interface StatusIncidentView {
  id: string
  title: string
  summary: string
  categoryLabel: string
  statusLabel: string
  publishedAtIso: string
  timeline: readonly IncidentTimelineStep[]
}

interface StatusIncidentsMod {
  listStatusIncidents: (locale: string) => readonly StatusIncidentView[]
  getStatusIncidentById: (id: string, locale: string) => StatusIncidentView | null
}

interface IncidentRouteMod {
  default: (props: { params: Promise<{ id: string }> }) => Promise<ReturnType<typeof h>>
  generateMetadata: (props: { params: Promise<{ id: string }> }) => Promise<{ title?: string; description?: string }>
}

async function loadSrc<T>(rel: string): Promise<T> {
  return (await import(/* @vite-ignore */ resolve(WWW_SRC, rel))) as T
}

const FORBIDDEN_UPTIME_RE = /\b(?:99(?:\.\d+)?%|100%\s*(?:可用|在线|uptime))|原型|模拟|prototype/i

describe('WWW-STATUS-INCIDENTS · 公开状态页历史事件清单与 /status/incidents/[id] 详情页', () => {
  it('存在 status-incidents.ts 数据源与 /status/incidents/[id]/page.tsx 路由文件，零硬编码 hex 色值', () => {
    const dataPath = resolve(WWW_SRC, 'lib/status-incidents.ts')
    const routePath = resolve(WWW_SRC, 'app/status/incidents/[id]/page.tsx')
    expect(existsSync(dataPath), '缺少 apps/www/src/lib/status-incidents.ts').toBe(true)
    expect(existsSync(routePath), '缺少 apps/www/src/app/status/incidents/[id]/page.tsx').toBe(true)

    for (const file of [dataPath, routePath, resolve(WWW_SRC, 'components/www-status-page.tsx')]) {
      const src = readFileSync(file, 'utf8')
      expect(src, `${file} 禁止硬编码 hex 色值`).not.toMatch(/#[0-9a-fA-F]{3,8}\b/)
    }
  })

  it.each(['zh-CN', 'en'] as const)('%s · /status 渲染静态历史演练与维护记录入口（>=44px），零假可用性百分比', async (locale) => {
    const mod = await loadSrc<StatusIncidentsMod>('lib/status-incidents.ts')
    const incidents = mod.listStatusIncidents(locale)
    expect(incidents.length).toBeGreaterThanOrEqual(2)

    const html = renderToStaticMarkup(
      h(WwwStatusPage, {
        locale,
        adminUrl: 'https://admin.example.test',
        skipToContentLabel: locale === 'en' ? 'Skip to content' : '跳到正文',
        languageSwitcher: h('span', null, 'Lang'),
      }),
    )

    expect(html).not.toMatch(FORBIDDEN_UPTIME_RE)
    expect(html).toContain('id="incidents"')
    for (const inc of incidents) {
      expect(html).toContain(`href="/status/incidents/${inc.id}"`)
      expect(html).toContain(inc.title)
    }
    expect(html).toContain('min-h-11')
    if (locale === 'en') {
      expect(html).not.toMatch(/[\u4e00-\u9fff]/)
    }
  })

  it.each(['zh-CN', 'en'] as const)(
    '%s · /status/incidents/[id] 渲染语义 <ol> 三阶段时间线、唯一 <h1>、generateMetadata 与返回 /status 链接',
    async (locale) => {
      getLocaleMock.mockResolvedValue(locale)
      const dataMod = await loadSrc<StatusIncidentsMod>('lib/status-incidents.ts')
      const routeMod = await loadSrc<IncidentRouteMod>('app/status/incidents/[id]/page.tsx')

      const first = dataMod.listStatusIncidents(locale)[0]
      if (!first) throw new Error('Expected at least one static status incident record')

      const meta = await routeMod.generateMetadata({ params: Promise.resolve({ id: first.id }) })
      expect(meta.title).toContain(first.title)

      const element = await routeMod.default({ params: Promise.resolve({ id: first.id }) })
      const html = renderToStaticMarkup(element)

      const h1Matches = html.match(/<h1\b/g) ?? []
      expect(h1Matches).toHaveLength(1)
      expect(html).toContain('<ol')
      expect(html).toContain('data-incident-timeline')
      expect(html).toContain('data-phase="detected"')
      expect(html).toContain('data-phase="mitigating"')
      expect(html).toContain('data-phase="resolved"')
      expect(html).toContain('href="/status"')
      expect(html).toContain('min-h-11')
      expect(html).not.toMatch(FORBIDDEN_UPTIME_RE)
      if (locale === 'en') {
        expect(html).not.toMatch(/[\u4e00-\u9fff]/)
      }
    },
  )

  it('/status/incidents/[id] 对未知事件 id 严格调用 notFound() 返回 404', async () => {
    notFoundMock.mockClear()
    getLocaleMock.mockResolvedValue('zh-CN')
    const routeMod = await loadSrc<IncidentRouteMod>('app/status/incidents/[id]/page.tsx')

    await expect(routeMod.default({ params: Promise.resolve({ id: 'does-not-exist' }) })).rejects.toThrow(/404/)
    expect(notFoundMock).toHaveBeenCalledTimes(1)
  })
})
