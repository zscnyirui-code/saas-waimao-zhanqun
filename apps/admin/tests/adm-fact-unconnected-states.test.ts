// @vitest-environment happy-dom
// ADM-FACT-UNCONNECTED-STATES · D10/D36：进件与两枚核验徽标未查询数据；下方真实待同步列表是另一项业务。
import { type EnabledAdminLocale, MESSAGES } from '@platform/i18n'
import { createTranslator, NextIntlClientProvider } from 'next-intl'
import { act, createElement as h, type ReactElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import FactsPage from '@/app/facts/page'
import { AppShell } from '@/components/app-shell'

const { requireSession } = vi.hoisted(() => ({ requireSession: vi.fn() }))
let locale: EnabledAdminLocale = 'zh-CN'
vi.mock('@/server/session', () => ({ requireSession }))
vi.mock('@/app/actions', () => ({ setLocale: vi.fn() }))
vi.mock('@/app/login/actions', () => ({ signOut: vi.fn() }))
vi.mock('next-intl/server', () => ({
  getLocale: async () => locale,
  getTranslations: async (namespace?: keyof (typeof MESSAGES)[EnabledAdminLocale]) => createTranslator({ locale, messages: MESSAGES[locale], namespace }),
}))

const read = vi.fn<typeof fetch>()
let host: HTMLDivElement
let root: Root
beforeEach(() => {
  locale = 'zh-CN'
  requireSession.mockReset().mockResolvedValue({ tenantId: 'fixture-tenant', userId: 'fixture-member' })
  read
    .mockReset()
    .mockRejectedValue(new Error('Unexpected request'))
    .mockResolvedValueOnce(
      Response.json({
        pages: [{ pageId: '70000000-0000-4000-8000-000000000005', draftVersion: 8, route: '/synthetic-pending' }],
        nextCursor: null,
      }),
    )
  vi.stubGlobal('fetch', read)
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})
afterEach(async () => {
  await act(async () => root.unmount())
  host.remove()
  vi.unstubAllGlobals()
})

async function mount(lang: EnabledAdminLocale, state?: 'loading' | 'error') {
  locale = lang
  const page: ReactElement<Parameters<typeof AppShell>[0]> = await FactsPage(state ? { searchParams: Promise.resolve({ state }) } : undefined)
  expect(requireSession).toHaveBeenCalledOnce()
  expect(page.type).toBe(AppShell)
  expect(page.props.current).toBe('/facts')
  const children = await AppShell(page.props)
  await act(async () => root.render(h(NextIntlClientProvider, { locale, messages: MESSAGES[locale], timeZone: 'UTC', children })))
  const area = host.querySelector('main#main [data-catalog-page="facts-workbench"]')
  if (!area) throw new Error('Missing facts workbench')
  return area
}

function sectionHeading(area: Element, name: string) {
  const heading = Array.from(area.querySelectorAll('section h2')).find((el) => el.textContent === name)
  if (!heading?.parentElement) throw new Error('Missing workbench heading: ' + name)
  return heading.parentElement
}

function expectUnknown(text: string, lang: EnabledAdminLocale) {
  expect.soft(text).not.toMatch(/\d|为空|为零|没有进件|空队列|暂无|\b(?:empty|zero|none)\b/i)
  expect
    .soft(text)
    .toMatch(
      lang === 'en'
        ? /not (?:yet )?(?:connected|available|integrated|linked)|unavailable|unknown|once .{0,24}connected/i
        : /未接入|未连接|未对接|未知|不可用|接入后显示/,
    )
}

for (const lang of ['zh-CN', 'en'] as const) {
  const en = lang === 'en'
  const intake = en ? 'Document intake' : '资料进件'
  const audit = en ? 'Fact ledger audit & multilingual glossary' : '事实账本核验与多语种术语记忆库'
  describe('D10 / D36 · ' + lang, () => {
    it('进件栏角标与队列标题都不把未知状态说成空队列', async () => {
      const title = sectionHeading(await mount(lang), intake)
      const header = title.textContent ?? ''
      const message = title.closest('section')?.querySelector('p')?.textContent ?? ''
      expect(header).toMatch(en ? /queue/i : /队列/)
      expect(message).toMatch(en ? /queue|intake/i : /队列|进件/)
      expectUnknown(header, lang)
      expectUnknown(message, lang)
    })
    it('进件说明不承诺提交、解析或自动进入复核流程', async () => {
      const card = sectionHeading(await mount(lang), intake).closest('section')
      const note = card?.querySelectorAll('p')[1]?.textContent ?? ''
      expect(note.trim().length).toBeGreaterThan(0)
      expect(note).not.toMatch(
        en ? /^(?:please )?(?:upload|submit) |candidates enter|will (?:parse|extract|upload|enter)/i : /点击上方|请(?:上传|提交)|候选事实会进入|将自动解析/,
      )
    })
    for (const [label, topic] of [
      ['待人工确认候选事实', en ? /human review|awaiting review|candidates? (?:to|awaiting|pending)/i : /待人工确认|待确认候选|待人工核验/],
      ['即将到期证书', en ? /certificates?.{0,24}expir|expir.{0,24}certificates?/i : /到期证书|证书.*到期/],
    ] as const) {
      it(label + '：徽标保留主题，未连接不伪造数量', async () => {
        const auditHeader = sectionHeading(await mount(lang), audit)
        const matches = Array.from(auditHeader.querySelectorAll('span'), (el) => el.textContent ?? '').filter((text) => topic.test(text))
        expect(matches).toHaveLength(1)
        expectUnknown(matches[0] ?? '', lang)
      })
    }
    it.each(['default', 'loading', 'error'] as const)('%s：保留原状态、入口及唯一待同步读取，筛选和排序不发请求', async (state) => {
      const area = await mount(lang, state === 'default' ? undefined : state)
      expect(area.getAttribute('data-catalog-state')).toBe(state === 'default' ? 'empty' : state)
      expect(area.querySelector('a[href="/facts/incoterms"]')?.textContent).toBe(en ? 'Trade terms' : '常用贸易术语')
      const controls = Array.from(area.querySelectorAll('button'), (el) => el.textContent)
      expect(controls).toContain(en ? 'Upload / Import files' : '上传 / 导入资料')
      expect(controls).toContain(en ? 'Open batch review' : '查看批量复核')
      if (state === 'loading') expect(area.querySelector('[data-slot="skeleton-table"]')).toBeTruthy()
      if (state === 'error') {
        expect(area.querySelector('[role=alert]')).toBeTruthy()
        const retry = Array.from(area.querySelectorAll('button')).find((el) => el.textContent === (en ? 'Reload' : '重新加载'))
        if (!retry) throw new Error('Missing retry')
        await act(async () => retry.click())
        expect(area.getAttribute('data-catalog-state')).toBe('empty')
      }
      const filters = area.querySelectorAll<HTMLButtonElement>('[data-slot="segmented-control-item"]')
      expect(filters).toHaveLength(4)
      await act(async () => filters[1]?.click())
      expect(filters[1]?.getAttribute('data-state')).toBe('on')
      if (state !== 'loading') {
        const sort = area.querySelector<HTMLButtonElement>('th button')
        await act(async () => sort?.click())
        expect(sort?.closest('th')?.getAttribute('aria-sort')).toBe('ascending')
      }
      const main = area.closest('main')
      expect(main?.querySelector('form,input,textarea,select,[contenteditable=true]')).toBeNull()
      expect(main?.textContent).toContain('/synthetic-pending')
      expect(read).toHaveBeenCalledExactlyOnceWith('/api/company/pending-sync-pages', expect.objectContaining({ method: 'GET' }))
    })
  })
}
