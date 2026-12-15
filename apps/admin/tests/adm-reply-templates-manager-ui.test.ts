// @vitest-environment happy-dom
// ADM-REPLY-TEMPLATES-MANAGER-UI 独立验收锁测（J2-03 TDD 先行 · D3-07 / UI-DK-04）：
// 1. 独占路径与架构卫生：/inquiries/templates 路由文件（page.tsx、loading.tsx、'use client' error.tsx、无 'use client' 领域模型、工作台组件与双语 JSON），保留既有 zh-CN.json / en.json 完好无损，Tokens v2 零硬编码色值；
// 2. 双语与文案卫生：workbench-messages.zh-CN.json 与 workbench-messages.en.json 100% 键集对称、英文零中文残留、零内部研发代号与原型自证字样；
// 3. 纯领域模型：严格按 GET /api/replies/templates 与 ?after=<uuid> 契约校验批次、升序游标防重放、五类用途与多语种统计归组、筛选与原始 UUID 脱敏；
// 4. 服务端会话与本地演示守卫：未登录重定向 /login 且零预读，未开通本地演示租户渲染 LocalDemoNotice 且零 API 请求；
// 5. 真实接口清单与游标续页：GET /api/replies/templates（cache: 'no-store'）及 ?after=<nextCursor> 翻页、连点防重、同名跨语言保留、HTML 字面量安全渲染、全 DOM（textContent 与 innerHTML）零原始 36 位 UUID 泄漏、全交互控件 min-h-11；
// 6. 用途 / 语种 / 标题关键词组合筛选、分组计数与一键重置；
// 7. 模板元数据检视器与 /inquiries 干净深链回跳（严守 D3-07：零虚构正文/发送/变更接口）；
// 8. 200 空态、401 重新登录、403 无权限、503/网络故障从第一页重试恢复、不可信批次拦截，以及 loading.tsx / error.tsx 路由边界安全恢复。

import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { type EnabledAdminLocale, MESSAGES } from '@platform/i18n'
import { createTranslator, NextIntlClientProvider } from 'next-intl'
import { act, type ComponentType, createElement as h, type ReactElement, type ReactNode, StrictMode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AppShell } from '@/components/app-shell'
import { LOCAL_DEV_TENANT_ID } from '@/server/auth'

const { readSession, getDbMock } = vi.hoisted(() => ({
  readSession: vi.fn(),
  getDbMock: vi.fn(),
}))

vi.mock('next/headers', () => ({
  cookies: async () => ({ get: () => undefined }),
  headers: async () => new Headers(),
}))
vi.mock('@/server/auth', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/server/auth')>()
  return { ...actual, readSession }
})
vi.mock('@/server/db', () => ({ getDb: getDbMock }))
vi.mock('@/app/actions', () => ({ setLocale: vi.fn() }))
vi.mock('@/app/login/actions', () => ({ signOut: vi.fn() }))

let activeLocale: EnabledAdminLocale = 'zh-CN'
vi.mock('next-intl/server', () => ({
  getLocale: async () => activeLocale,
  getTranslations: async (namespace?: keyof (typeof MESSAGES)[EnabledAdminLocale]) =>
    createTranslator({ locale: activeLocale, messages: MESSAGES[activeLocale], namespace }),
}))

const HERE = dirname(fileURLToPath(import.meta.url))
const ADMIN_SRC = resolve(HERE, '../src')
const TEMPLATES_DIR = resolve(ADMIN_SRC, 'app/inquiries/templates')

const ENDPOINT = '/api/replies/templates'
const UUID_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i
const SESSION_IDENTITY = {
  tenantId: 'a1111111-2222-4333-8444-555555555555',
  userId: 'b2222222-3333-4444-8555-666666666666',
}

const PURPOSES = ['FIRST_REPLY', 'QUOTE_FOLLOW_UP', 'SAMPLE_CONFIRMATION', 'PAYMENT_REMINDER', 'OTHER'] as const
const SAMPLE_LANGUAGES = ['en', 'zh-TW', 'es', 'de', 'ar'] as const

function makeUuid(n: number): string {
  return `d3070003-0000-4000-8000-${String(n).padStart(12, '0')}`
}

function makeTemplateRow(n: number) {
  return {
    id: makeUuid(n),
    name: n <= 2 ? 'Shared quotation greeting' : `Catalog Reply #${String(n).padStart(3, '0')}`,
    purpose: n === 1 ? 'QUOTE_FOLLOW_UP' : (PURPOSES[(n - 1) % PURPOSES.length] ?? 'OTHER'),
    language: n === 1 ? 'en' : n === 2 ? 'zh-TW' : (SAMPLE_LANGUAGES[(n - 1) % SAMPLE_LANGUAGES.length] ?? 'en'),
  }
}

const FULL_FIRST_PAGE = Array.from({ length: 50 }, (_, index) => makeTemplateRow(index + 1))
const CONTINUATION_URL = `${ENDPOINT}?after=${makeUuid(50)}`

function jsonBatch(items: unknown, nextCursor: string | null = null): Response {
  return Response.json({ items, nextCursor })
}

function jsonError(status: number): Response {
  return Response.json({ code: 'failure', detail: `secret-internal-detail-${makeUuid(999)}` }, { status })
}

async function loadTemplatesModule<T>(fileName: string): Promise<T> {
  const abs = resolve(TEMPLATES_DIR, fileName)
  return (await import(/* @vite-ignore */ abs)) as T
}

function stripComments(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1')
}

function flattenStrings(obj: unknown, prefix = ''): Record<string, string> {
  const out: Record<string, string> = {}
  if (!obj || typeof obj !== 'object') return out
  for (const [k, v] of Object.entries(obj as Record<string, unknown>)) {
    const key = prefix ? `${prefix}.${k}` : k
    if (typeof v === 'string') {
      out[key] = v
    } else if (Array.isArray(v)) {
      v.forEach((item, idx) => {
        if (typeof item === 'string') out[`${key}[${idx}]`] = item
        else Object.assign(out, flattenStrings(item, `${key}[${idx}]`))
      })
    } else if (v && typeof v === 'object') {
      Object.assign(out, flattenStrings(v, key))
    }
  }
  return out
}

function setInputValue(el: HTMLInputElement | HTMLSelectElement, value: string): void {
  const proto = el instanceof HTMLSelectElement ? HTMLSelectElement.prototype : HTMLInputElement.prototype
  const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set
  setter?.call(el, value)
  el.dispatchEvent(new Event('input', { bubbles: true }))
  el.dispatchEvent(new Event('change', { bubbles: true }))
}

describe('ADM-REPLY-TEMPLATES-MANAGER-UI · 询盘回复模板库工作台（D3-07 / UI-DK-04）', () => {
  const network = vi.fn<typeof fetch>()
  let host: HTMLDivElement
  let root: Root

  beforeEach(() => {
    activeLocale = 'zh-CN'
    readSession.mockReset().mockResolvedValue(SESSION_IDENTITY)
    getDbMock.mockReset()
    network.mockReset().mockRejectedValue(new Error('unexpected-network-call'))
    vi.stubGlobal('fetch', network)
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    host = document.createElement('div')
    document.body.append(host)
    root = createRoot(host)
  })

  afterEach(async () => {
    await act(async () => root.unmount())
    host.remove()
    vi.unstubAllEnvs()
    vi.unstubAllGlobals()
    expect(localStorage.length + sessionStorage.length).toBe(0)
    for (const [input, init] of network.mock.calls) {
      const req = input instanceof Request ? input : null
      expect((init?.method ?? req?.method ?? 'GET').toUpperCase()).toBe('GET')
      expect(init?.cache ?? req?.cache).toBe('no-store')
      expect(init?.body ?? req?.body ?? null).toBeNull()
      expect(init?.mode ?? req?.mode).toBe('same-origin')
    }
  })

  function recordedUrls(): string[] {
    return network.mock.calls.map(([input]) => {
      const parsed = new URL(input instanceof Request ? input.url : String(input), location.href)
      return parsed.pathname + parsed.search
    })
  }

  function deferredFetch() {
    let resolveResponse!: (res: Response) => void
    network.mockReturnValueOnce(
      new Promise<Response>((resolve) => {
        resolveResponse = resolve
      }),
    )
    return async (response: Response) => {
      await act(async () => resolveResponse(response))
    }
  }

  async function mountWithIntl(locale: EnabledAdminLocale, node: ReactNode) {
    activeLocale = locale
    const providerProps = { locale, messages: MESSAGES[locale], timeZone: 'UTC', children: node }
    await act(async () => root.render(h(StrictMode, null, h(NextIntlClientProvider, providerProps))))
  }

  async function renderFullPage(locale: EnabledAdminLocale = activeLocale): Promise<HTMLElement> {
    activeLocale = locale
    const mod = await loadTemplatesModule<{ default: () => Promise<ReactElement> }>('page.tsx')
    const pageElement = await mod.default()
    expect(pageElement.type).toBe(AppShell)
    expect((pageElement.props as { current: string }).current).toBe('/inquiries/templates')
    const shellChildren = await AppShell(pageElement.props as Parameters<typeof AppShell>[0])
    await mountWithIntl(locale, shellChildren)
    const main = host.querySelector<HTMLElement>('main#main')
    if (!main) throw new Error('Missing main#main landmark in /inquiries/templates')
    assertDomSafety(main)
    return main
  }

  function assertDomSafety(scope: Element) {
    expect(scope.textContent ?? '').not.toMatch(UUID_RE)
    expect(scope.innerHTML).not.toMatch(UUID_RE)
    expect(scope.innerHTML).not.toMatch(/secret-internal-detail|hidden-body|hidden-subject|hidden-buyer/i)
    const workbench = scope.querySelector('[data-templates-workbench="root"]')
    if (workbench) {
      for (const control of workbench.querySelectorAll<HTMLElement>('button, input, select, a')) {
        expect(control.className, `交互控件缺少 min-h-11: ${control.outerHTML}`).toContain('min-h-11')
      }
      for (const button of workbench.querySelectorAll('button')) {
        expect(button.textContent ?? '').not.toMatch(/发送回复|直接发送|保存模板|删除模板|新建模板|send reply|save template|delete template|create template/i)
      }
    }
  }

  it('1. 独占目录架构、既有双语文件零破坏、Tokens v2 零硬编码色值与工作台双语 100% 键集对齐', () => {
    const requiredFiles = [
      'page.tsx',
      'loading.tsx',
      'error.tsx',
      'reply-templates-model.ts',
      'reply-templates-workbench.tsx',
      'reply-templates-filter-bar.tsx',
      'reply-template-inspector.tsx',
      'workbench-messages.zh-CN.json',
      'workbench-messages.en.json',
      'zh-CN.json',
      'en.json',
    ]
    for (const file of requiredFiles) {
      expect(existsSync(resolve(TEMPLATES_DIR, file)), `缺少 ${file}`).toBe(true)
    }

    // 既有 zh-CN.json 与 en.json 保持原样键集供 /inquiries 抽屉复用
    const legacyZh = flattenStrings(JSON.parse(readFileSync(resolve(TEMPLATES_DIR, 'zh-CN.json'), 'utf8')))
    const legacyEn = flattenStrings(JSON.parse(readFileSync(resolve(TEMPLATES_DIR, 'en.json'), 'utf8')))
    expect(Object.keys(legacyZh).sort()).toEqual(Object.keys(legacyEn).sort())
    expect(legacyZh.title).toBe('回复模板')
    expect(legacyEn.title).toBe('Reply templates')

    // 新增工作台双语文件 100% 对称、英文零中文、零内部代号与自证调试词
    const wbZh = flattenStrings(JSON.parse(readFileSync(resolve(TEMPLATES_DIR, 'workbench-messages.zh-CN.json'), 'utf8')))
    const wbEn = flattenStrings(JSON.parse(readFileSync(resolve(TEMPLATES_DIR, 'workbench-messages.en.json'), 'utf8')))
    expect(Object.keys(wbZh).sort()).toEqual(Object.keys(wbEn).sort())
    expect(Object.keys(wbZh).length).toBeGreaterThanOrEqual(25)

    for (const [key, val] of Object.entries(wbEn)) {
      expect(val.trim(), `英文空串: ${key}`).not.toBe('')
      expect(val, `英文残留中文: ${key}`).not.toMatch(/[\u4e00-\u9fff]/)
    }
    for (const [key, val] of Object.entries({ ...wbZh, ...wbEn })) {
      expect(val, `文案泄露内部代号或调试词: ${key}`).not.toMatch(/\b(?:D3-07|UI-DK-04|D33|M02|M03|R3|L09|L12|I1)\b|模拟|原型演示|不展示写死假数/i)
    }

    // page.tsx / error.tsx / model 架构守卫与全目录零硬编码色值
    const pageSrc = readFileSync(resolve(TEMPLATES_DIR, 'page.tsx'), 'utf8')
    expect(pageSrc).toContain('requireSession')
    expect(pageSrc).toContain('AppShell')
    expect(pageSrc).toContain('isUnprovisionedLocalDemoSession')
    expect(pageSrc).toContain('LocalDemoNotice')

    const errorSrc = readFileSync(resolve(TEMPLATES_DIR, 'error.tsx'), 'utf8').trimStart()
    expect(errorSrc).toMatch(/^['"]use client['"]/)

    const modelSrc = stripComments(readFileSync(resolve(TEMPLATES_DIR, 'reply-templates-model.ts'), 'utf8')).trimStart()
    expect(modelSrc).not.toMatch(/^['"]use client['"]/)

    for (const entry of readdirSync(TEMPLATES_DIR)) {
      if (!entry.endsWith('.ts') && !entry.endsWith('.tsx')) continue
      const code = stripComments(readFileSync(join(TEMPLATES_DIR, entry), 'utf8'))
      expect(code, `${entry} 禁止硬编码 hex 色值`).not.toMatch(/#[0-9a-fA-F]{3,8}\b/)
      expect(code, `${entry} 禁止硬编码 rgb/hsl 函数`).not.toMatch(/\b(?:rgb|rgba|hsl|hsla)\s*\(/)
      expect(code, `${entry} 禁止任意像素字号`).not.toMatch(/\btext-\[[0-9.]+(?:px|rem|em)\]/)
    }
  })

  it('2. 纯领域模型严格校验分页批次与升序游标、统计用途/语种分组并执行组合筛选与 UUID 脱敏', async () => {
    const model = await loadTemplatesModule<{
      parseReplyTemplateBatch: (payload: unknown, afterCursor: string | null) => { items: unknown[]; nextCursor: string | null } | null
      toCatalogRecords: (items: unknown[]) => Array<{ id: string; ordinal: number; catalogCode: string; name: string; purpose: string; language: string }>
      filterReplyTemplates: (
        records: unknown[],
        criteria: { purpose: string; language: string; keyword: string },
      ) => Array<{ name: string; purpose: string; language: string }>
      summarizeTemplateInventory: (records: unknown[]) => {
        totalLoaded: number
        byPurpose: Record<string, number>
        byLanguage: Array<{ language: string; count: number }>
      }
      stripRawUuids: (text: string) => string
    }>('reply-templates-model.ts')

    // 合法满页 + 末项游标通过，且剥离未授权附加字段
    const validFirst = model.parseReplyTemplateBatch(
      {
        items: FULL_FIRST_PAGE.map((item) => ({ ...item, body: 'hidden-body', subject: 'hidden-subject' })),
        nextCursor: makeUuid(50),
      },
      null,
    )
    expect(validFirst).not.toBeNull()
    expect(validFirst?.items).toHaveLength(50)
    expect(Object.keys((validFirst?.items[0] ?? {}) as object).sort()).toEqual(['id', 'language', 'name', 'purpose'])

    // 非法载荷与游标重放全部拒绝
    expect(model.parseReplyTemplateBatch({}, null)).toBeNull()
    expect(model.parseReplyTemplateBatch({ items: [...FULL_FIRST_PAGE, makeTemplateRow(51)], nextCursor: null }, null)).toBeNull()
    expect(model.parseReplyTemplateBatch({ items: FULL_FIRST_PAGE, nextCursor: makeUuid(49) }, null)).toBeNull()
    expect(model.parseReplyTemplateBatch({ items: [makeTemplateRow(5), makeTemplateRow(4)], nextCursor: null }, null)).toBeNull()
    expect(model.parseReplyTemplateBatch({ items: [makeTemplateRow(50)], nextCursor: null }, makeUuid(50))).toBeNull()
    expect(model.parseReplyTemplateBatch({ items: [{ ...makeTemplateRow(1), purpose: 'UNKNOWN' }], nextCursor: null }, null)).toBeNull()
    expect(model.parseReplyTemplateBatch({ items: [{ ...makeTemplateRow(1), language: 'bad_lang!' }], nextCursor: null }, null)).toBeNull()

    const records = model.toCatalogRecords(validFirst?.items ?? [])
    expect(records[0]?.catalogCode).toBe('#01')
    expect(records[49]?.catalogCode).toBe('#50')

    const stats = model.summarizeTemplateInventory(records)
    expect(stats.totalLoaded).toBe(50)
    expect(Object.values(stats.byPurpose).reduce((sum, count) => sum + count, 0)).toBe(50)
    expect(stats.byLanguage.some((entry) => entry.language === 'zh-TW' && entry.count > 0)).toBe(true)

    const filtered = model.filterReplyTemplates(records, {
      purpose: 'QUOTE_FOLLOW_UP',
      language: 'zh-TW',
      keyword: 'shared',
    })
    expect(filtered).toHaveLength(1)
    expect(filtered[0]?.language).toBe('zh-TW')

    expect(model.stripRawUuids(`Error on template ${makeUuid(7)}`)).not.toMatch(UUID_RE)
  })

  it('3. 未登录会话触发 requireSession 重定向 /login，未开通本地演示会话渲染 LocalDemoNotice 且均零预读接口', async () => {
    readSession.mockResolvedValueOnce(null)
    await expect(renderFullPage('zh-CN')).rejects.toMatchObject({
      digest: expect.stringContaining(';/login;'),
    })
    expect(recordedUrls()).toEqual([])

    vi.stubEnv('APP_PROFILE', 'local')
    vi.stubEnv('DATABASE_URL', 'postgres://local/demo')
    readSession.mockResolvedValueOnce({ tenantId: LOCAL_DEV_TENANT_ID, userId: SESSION_IDENTITY.userId })
    getDbMock.mockResolvedValueOnce({
      asTenant: vi.fn().mockRejectedValueOnce(new Error('forbidden: 该用户不是此租户的 ACTIVE 成员')),
    })

    const demoMain = await renderFullPage('en')
    expect(demoMain.querySelector('a[href="/onboarding"]')).not.toBeNull()
    expect(demoMain.querySelector('[role="alert"]')).toBeNull()
    expect(recordedUrls()).toEqual([])
  })

  it.each([
    ['zh-CN', 320, [/首次回复/, /报价跟进/, /样品确认/, /付款提醒/, /其他/]],
    ['en', 1440, [/First reply/i, /Quote follow-up/i, /Sample confirmation/i, /Payment reminder/i, /Other/i]],
  ] as const)('4. %s（宽 %ipx）直连真实清单与 ?after= 游标翻页、连点防重、HTML 原样安全显示且全 DOM 零 UUID 泄漏', async (lang, width, purposeLabels) => {
    const viewport = window as unknown as { happyDOM: { setViewport(size: { width: number; height: number }): void } }
    viewport.happyDOM.setViewport({ width, height: 840 })

    const resolveFirstPage = deferredFetch()
    const main = await renderFullPage(lang)

    expect(recordedUrls()).toEqual([ENDPOINT])
    expect(main.textContent).toMatch(lang === 'en' ? /Loading/i : /加载/)

    await resolveFirstPage(
      jsonBatch(
        FULL_FIRST_PAGE.map((row, idx) => (idx === 2 ? { ...row, name: '<em>MOQ & Lead Time</em>', body: 'hidden-body', subject: 'hidden-subject' } : row)),
        makeUuid(50),
      ),
    )

    assertDomSafety(main)
    expect(main.textContent).toContain('<em>MOQ & Lead Time</em>')
    expect(main.querySelector('em')).toBeNull()

    // 同名跨语种（en 与 zh-TW）均独立展示
    const templateButtons = Array.from(main.querySelectorAll<HTMLButtonElement>('button[data-template-select]'))
    expect(templateButtons).toHaveLength(50)
    const sharedRows = templateButtons.filter((btn) => (btn.textContent ?? '').includes('Shared quotation greeting'))
    expect(sharedRows).toHaveLength(2)
    expect(sharedRows[0]?.textContent).toContain('en')
    expect(sharedRows[1]?.textContent).toContain('zh-TW')

    // 五类用途全部本地化展示，不直接裸露后端枚举常量名
    for (const pattern of purposeLabels) {
      expect(main.textContent).toMatch(pattern)
    }
    expect(main.textContent).not.toMatch(/FIRST_REPLY|QUOTE_FOLLOW_UP|SAMPLE_CONFIRMATION|PAYMENT_REMINDER/)

    if (lang === 'en') {
      expect(main.textContent).not.toMatch(/[\u4e00-\u9fff]/)
    }

    // 连点两次“加载更多”仅发出一次 ?after=<uuid> 请求
    const loadMoreBtn = main.querySelector<HTMLButtonElement>('button[data-templates-action="load-more"]')
    expect(loadMoreBtn).not.toBeNull()
    const resolveSecondPage = deferredFetch()

    await act(async () => {
      loadMoreBtn?.click()
      loadMoreBtn?.click()
    })
    expect(recordedUrls()).toEqual([ENDPOINT, CONTINUATION_URL])

    await resolveSecondPage(jsonBatch([makeTemplateRow(51), makeTemplateRow(52)], null))
    assertDomSafety(main)
    expect(main.querySelectorAll('button[data-template-select]')).toHaveLength(52)
    expect(main.textContent).toContain('Catalog Reply #051')
    expect(main.textContent).toContain('Catalog Reply #052')
    expect(main.querySelector('button[data-templates-action="load-more"]')).toBeNull()
  })

  it('5. 用途徽标、多语种选择器与标题关键词支持组合筛选、分组计数与一键清空筛选', async () => {
    const sampleBatch = [
      { id: makeUuid(1), name: 'Initial LED Inquiry Greeting', purpose: 'FIRST_REPLY', language: 'en' },
      { id: makeUuid(2), name: 'FOB Ningbo Quotation Follow-up', purpose: 'QUOTE_FOLLOW_UP', language: 'en' },
      { id: makeUuid(3), name: 'FOB 报价单二次跟进', purpose: 'QUOTE_FOLLOW_UP', language: 'zh-TW' },
      { id: makeUuid(4), name: 'DHL Sample Dispatch Confirmation', purpose: 'SAMPLE_CONFIRMATION', language: 'es' },
      { id: makeUuid(5), name: 'Balance T/T Payment Reminder', purpose: 'PAYMENT_REMINDER', language: 'de' },
      { id: makeUuid(6), name: 'Exhibition Booth Invitation', purpose: 'OTHER', language: 'ar' },
    ]
    network.mockResolvedValueOnce(jsonBatch(sampleBatch, null))

    const main = await renderFullPage('zh-CN')
    expect(main.querySelectorAll('button[data-template-select]')).toHaveLength(6)

    // 按用途筛选 QUOTE_FOLLOW_UP（共 2 条）
    const quotePurposeBtn = main.querySelector<HTMLButtonElement>('button[data-purpose-filter="QUOTE_FOLLOW_UP"]')
    expect(quotePurposeBtn).not.toBeNull()
    expect(quotePurposeBtn?.textContent).toContain('2')
    await act(async () => quotePurposeBtn?.click())
    expect(quotePurposeBtn?.getAttribute('aria-pressed')).toBe('true')
    expect(main.querySelectorAll('button[data-template-select]')).toHaveLength(2)

    // 叠加语种筛选 zh-TW（剩 1 条）
    const langSelect = main.querySelector<HTMLSelectElement>('select[data-templates-filter="language"]')
    expect(langSelect).not.toBeNull()
    await act(async () => {
      if (langSelect) setInputValue(langSelect, 'zh-TW')
    })
    const afterLangRows = main.querySelectorAll('button[data-template-select]')
    expect(afterLangRows).toHaveLength(1)
    expect(afterLangRows[0]?.textContent).toContain('FOB 报价单二次跟进')

    // 输入无匹配关键词进入筛选空态（非错误 alert），点击重置筛选恢复全部 6 条
    const keywordInput = main.querySelector<HTMLInputElement>('input[data-templates-filter="keyword"]')
    expect(keywordInput).not.toBeNull()
    await act(async () => {
      if (keywordInput) setInputValue(keywordInput, 'nonexistent-keyword-xyz')
    })
    expect(main.querySelectorAll('button[data-template-select]')).toHaveLength(0)
    expect(main.querySelector('[role="alert"]')).toBeNull()

    const resetBtn = main.querySelector<HTMLButtonElement>('button[data-templates-action="reset-filters"]')
    expect(resetBtn).not.toBeNull()
    await act(async () => resetBtn?.click())
    expect(main.querySelectorAll('button[data-template-select]')).toHaveLength(6)
    assertDomSafety(main)
  })

  it('6. 选中任意模板同步更新元数据摘要检视面板并提供干净 /inquiries 回跳深链，零虚构写接口', async () => {
    const sampleBatch = [
      { id: makeUuid(1), name: 'First Contact Greeting', purpose: 'FIRST_REPLY', language: 'en' },
      { id: makeUuid(2), name: 'Arabic Sample Courier Notice', purpose: 'SAMPLE_CONFIRMATION', language: 'ar' },
    ]
    network.mockResolvedValueOnce(jsonBatch(sampleBatch, null))

    const main = await renderFullPage('en')
    const inspector = main.querySelector<HTMLElement>('[data-templates-panel="inspector"]')
    expect(inspector).not.toBeNull()

    // 默认检视首条模板
    const buttons = main.querySelectorAll<HTMLButtonElement>('button[data-template-select]')
    expect(buttons[0]?.getAttribute('aria-pressed')).toBe('true')
    expect(inspector?.textContent).toContain('First Contact Greeting')

    // 点击第二条模板，检视器切换至 Arabic Sample Courier Notice（样品确认 · ar · #02）
    await act(async () => buttons[1]?.click())
    expect(buttons[1]?.getAttribute('aria-pressed')).toBe('true')
    expect(buttons[0]?.getAttribute('aria-pressed')).toBe('false')
    expect(inspector?.textContent).toContain('Arabic Sample Courier Notice')
    expect(inspector?.querySelector('[data-inspector-field="purpose"]')?.textContent).toMatch(/Sample confirmation/i)
    expect(inspector?.querySelector('[data-inspector-field="language"]')?.textContent).toContain('ar')
    expect(inspector?.querySelector('[data-inspector-field="catalog-code"]')?.textContent).toContain('#02')

    const handoffLink = inspector?.querySelector<HTMLAnchorElement>('a[data-templates-action="handoff-inquiries"]')
    expect(handoffLink?.getAttribute('href')).toBe('/inquiries')
    expect(handoffLink?.className).toContain('min-h-11')

    assertDomSafety(main)
    expect(recordedUrls()).toEqual([ENDPOINT])
  })

  it('7. 空清单独立空态，续页 401/403/503 与游标重放清空过期数据，503 重试从第一页恢复且零内部详情泄漏', async () => {
    // 7a: 授权租户无模板 -> 空态、无 alert
    network.mockResolvedValueOnce(jsonBatch([], null))
    const emptyMain = await renderFullPage('zh-CN')
    expect(emptyMain.querySelectorAll('button[data-template-select]')).toHaveLength(0)
    expect(emptyMain.querySelector('[role="alert"]')).toBeNull()
    expect(emptyMain.textContent).toMatch(/暂无|尚无/)
    assertDomSafety(emptyMain)

    // 7b: 续页 401 -> 清空已加载 50 条与游标，显示登录提示与 /login 入口
    network.mockResolvedValueOnce(jsonBatch(FULL_FIRST_PAGE, makeUuid(50))).mockResolvedValueOnce(jsonError(401))
    const loginMain = await renderFullPage('zh-CN')
    expect(loginMain.querySelectorAll('button[data-template-select]')).toHaveLength(50)
    await act(async () => loginMain.querySelector<HTMLButtonElement>('button[data-templates-action="load-more"]')?.click())
    expect(loginMain.querySelectorAll('button[data-template-select]')).toHaveLength(0)
    expect(loginMain.querySelector('[role="alert"]')?.textContent).toMatch(/登录/)
    expect(loginMain.querySelector('a[href="/login"][data-templates-action="sign-in"]')).not.toBeNull()
    assertDomSafety(loginMain)

    // 7c: 续页 403 -> 清空已加载记录，显示无权限告警而非空态
    network.mockResolvedValueOnce(jsonBatch(FULL_FIRST_PAGE, makeUuid(50))).mockResolvedValueOnce(jsonError(403))
    const forbiddenMain = await renderFullPage('en')
    await act(async () => forbiddenMain.querySelector<HTMLButtonElement>('button[data-templates-action="load-more"]')?.click())
    expect(forbiddenMain.querySelectorAll('button[data-template-select]')).toHaveLength(0)
    expect(forbiddenMain.querySelector('[role="alert"]')?.textContent).toMatch(/permission/i)
    assertDomSafety(forbiddenMain)

    // 7d: 续页 503 -> 清空旧列表与游标，点击重试从第一页（无 ?after=）重新拉取恢复
    network
      .mockResolvedValueOnce(jsonBatch(FULL_FIRST_PAGE, makeUuid(50)))
      .mockResolvedValueOnce(jsonError(503))
      .mockResolvedValueOnce(jsonBatch([makeTemplateRow(88)], null))
    const retryMain = await renderFullPage('zh-CN')
    const urlCountBefore503 = recordedUrls().length
    await act(async () => retryMain.querySelector<HTMLButtonElement>('button[data-templates-action="load-more"]')?.click())
    expect(retryMain.querySelectorAll('button[data-template-select]')).toHaveLength(0)
    expect(retryMain.querySelector('[role="alert"]')).not.toBeNull()
    assertDomSafety(retryMain)

    const retryBtn = retryMain.querySelector<HTMLButtonElement>('button[data-templates-action="retry"]')
    expect(retryBtn).not.toBeNull()
    await act(async () => {
      retryBtn?.click()
      retryBtn?.click()
    })
    expect(recordedUrls().slice(urlCountBefore503)).toEqual([CONTINUATION_URL, ENDPOINT])
    expect(retryMain.querySelector('[role="alert"]')).toBeNull()
    expect(retryMain.textContent).toContain('Catalog Reply #088')
    assertDomSafety(retryMain)

    // 7e: 续页重放末项 ID 触发不可信批次拦截
    network.mockResolvedValueOnce(jsonBatch(FULL_FIRST_PAGE, makeUuid(50))).mockResolvedValueOnce(jsonBatch([makeTemplateRow(50)], null))
    const replayMain = await renderFullPage('en')
    await act(async () => replayMain.querySelector<HTMLButtonElement>('button[data-templates-action="load-more"]')?.click())
    expect(replayMain.querySelectorAll('button[data-template-select]')).toHaveLength(0)
    expect(replayMain.querySelector('[role="alert"]')).not.toBeNull()
    assertDomSafety(replayMain)
  })

  it.each(['zh-CN', 'en'] as const)(
    '8. %s · loading.tsx 与 error.tsx 边界无重复 <main>、支持 reduced-motion、零凭据堆栈泄漏且重试按钮 >=44px',
    async (locale) => {
      const loadingMod = await loadTemplatesModule<{ default: ComponentType }>('loading.tsx')
      await mountWithIntl(locale, h(loadingMod.default))

      const loadingSection = host.querySelector<HTMLElement>('[data-route-state="loading"]')
      expect(loadingSection).not.toBeNull()
      expect(loadingSection?.getAttribute('aria-busy')).toBe('true')
      expect(host.querySelector('main')).toBeNull()
      expect(host.innerHTML).toContain('motion-reduce:animate-none')
      if (locale === 'en') expect(host.textContent ?? '').not.toMatch(/[\u4e00-\u9fff]/)

      const errorMod = await loadTemplatesModule<{
        default: ComponentType<{ error: Error & { digest?: string }; reset: () => void }>
      }>('error.tsx')
      const reset = vi.fn()
      const leakyError = Object.assign(new Error(`FATAL postgres://admin:secret@db.internal/prod ${makeUuid(42)}`), {
        digest: 'TPL_ERR_503',
        stack: 'Error: secret-stack-trace\n    at /srv/internal/templates.ts:19:4',
      })

      await mountWithIntl(locale, h(errorMod.default, { error: leakyError, reset }))
      const errorSection = host.querySelector<HTMLElement>('[data-route-state="error"]')
      expect(errorSection).not.toBeNull()
      expect(host.querySelector('main')).toBeNull()
      expect(host.querySelector('[role="alert"]')).not.toBeNull()

      const renderedText = host.textContent ?? ''
      expect(renderedText).not.toContain('postgres://')
      expect(renderedText).not.toContain('secret-stack-trace')
      expect(renderedText).not.toMatch(UUID_RE)
      expect(renderedText).toContain('TPL_ERR_503')
      if (locale === 'en') expect(renderedText).not.toMatch(/[\u4e00-\u9fff]/)

      const retryButton = host.querySelector<HTMLButtonElement>('button[data-route-action="retry"]')
      expect(retryButton).not.toBeNull()
      expect(retryButton?.className).toContain('min-h-11')
      retryButton?.focus()
      expect(document.activeElement).toBe(retryButton)
      await act(async () => retryButton?.click())
      expect(reset).toHaveBeenCalledTimes(1)

      expect(host.querySelector('a[data-route-action="inquiries"]')?.getAttribute('href')).toBe('/inquiries')
      expect(host.querySelector('a[data-route-action="home"]')?.getAttribute('href')).toBe('/')
    },
  )
})
