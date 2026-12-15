// @vitest-environment happy-dom
// B3-01 / ADM-SETTINGS-COMPANY-NUMBERS：D27 公司资料员工人数按原权限复用 GET /api/company/numeric-facts。
// 合成授权会话与隔离 HTTP 回包；不修改样式、权限、D19 或既有锁测契约。
import { type EnabledAdminLocale, MESSAGES } from '@platform/i18n'
import { createTranslator, NextIntlClientProvider } from 'next-intl'
import { act, createElement as h, StrictMode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import SettingsPage from '@/app/settings/page'
import { AppShell } from '@/components/app-shell'

const { readSession } = vi.hoisted(() => ({ readSession: vi.fn() }))
vi.mock('next/headers', () => ({ cookies: async () => ({ get: () => undefined }), headers: async () => new Headers() }))
vi.mock('@/server/auth', () => ({ readSession, SESSION_COOKIE: 'admin_session' }))
vi.mock('@/app/actions', () => ({ setLocale: vi.fn() }))
vi.mock('@/app/login/actions', () => ({ signOut: vi.fn() }))

let locale: EnabledAdminLocale = 'zh-CN'
vi.mock('next-intl/server', () => ({
  getLocale: async () => locale,
  getTranslations: async (namespace?: keyof (typeof MESSAGES)[EnabledAdminLocale]) => createTranslator({ locale, messages: MESSAGES[locale], namespace }),
}))

const network = vi.fn<typeof fetch>()
const numericEndpoint = '/api/company/numeric-facts'
const kybEndpoint = '/api/merchant/kyb/status'
const changelogEndpoint = '/api/changelog'

const ownerSession = { tenantId: 'synthetic-team', userId: 'synthetic-owner' }
const viewerSession = { tenantId: 'synthetic-team', userId: 'synthetic-viewer' }

interface PendingRequest {
  url: string
  signal: AbortSignal | null
  finish: (r: Response) => void
  reject: (err: Error) => void
}

const pending: PendingRequest[] = []
let root: Root
let host: HTMLDivElement

function urlOf(input: Parameters<typeof fetch>[0]) {
  return new URL(input instanceof Request ? input.url : String(input), location.href).href
}

function pathOf(input: Parameters<typeof fetch>[0]) {
  const url = new URL(input instanceof Request ? input.url : String(input), location.href)
  return url.pathname + url.search
}

beforeEach(() => {
  locale = 'zh-CN'
  pending.length = 0
  readSession.mockReset().mockResolvedValue(ownerSession)
  network.mockReset().mockImplementation(async (input, init) => {
    const req = input instanceof Request ? input : null
    const path = pathOf(input)
    if (path === changelogEndpoint) return Response.json({ locale, items: [] })
    if (path !== numericEndpoint && path !== kybEndpoint) throw new Error(`Unexpected request: ${path}`)
    return new Promise<Response>((finish, reject) => {
      pending.push({ url: path, signal: init?.signal ?? req?.signal ?? null, finish, reject })
    })
  })
  vi.stubGlobal('fetch', network)
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})

afterEach(async () => {
  await act(async () => root.unmount())
  host.remove()
  vi.unstubAllGlobals()
  const allowed = [changelogEndpoint, numericEndpoint, kybEndpoint].map((p) => new URL(p, location.href).href)
  for (const [input, init] of network.mock.calls) {
    const req = input instanceof Request ? input : null
    expect(allowed).toContain(urlOf(input))
    expect((init?.method ?? req?.method ?? 'GET').toUpperCase()).toBe('GET')
    expect(init?.body ?? req?.body ?? null).toBeNull()
    expect(init?.credentials ?? req?.credentials).not.toBe('omit')
    expect(init?.cache ?? req?.cache).toBe('no-store')
  }
  expect(localStorage.length).toBe(0)
  expect(sessionStorage.length).toBe(0)
})

async function render(lang: EnabledAdminLocale, session = ownerSession) {
  locale = lang
  readSession.mockResolvedValue(session)
  const page = await SettingsPage()
  expect(page.type).toBe(AppShell)
  expect(page.props.current).toBe('/settings')
  const children = await AppShell(page.props)
  await act(async () => root.render(h(StrictMode, null, h(NextIntlClientProvider, { locale, messages: MESSAGES[locale], timeZone: 'UTC', children }))))
  const main = host.querySelector<HTMLElement>('main#main')
  if (!main) throw new Error('Missing main#main landmark')
  return main
}

function findDataRow(main: HTMLElement, labelPattern: RegExp): HTMLElement {
  const rows = Array.from(main.querySelectorAll<HTMLElement>('[data-slot="data-row"]'))
  const match = rows.find((row) => labelPattern.test(row.querySelector('span')?.textContent?.trim() ?? ''))
  if (!match) throw new Error(`Missing DataRow matching ${labelPattern}`)
  return match
}

function teamSizeRow(main: HTMLElement): HTMLElement {
  return findDataRow(main, /^(员工人数|Team Size)$/)
}

function foundedRow(main: HTMLElement): HTMLElement {
  return findDataRow(main, /^(成立年份|Founded Year)$/)
}

function rowPrimaryValue(row: HTMLElement): string {
  const valueContainer = row.querySelectorAll('span')[1]
  if (!valueContainer) throw new Error('Missing value span inside DataRow')
  const clone = valueContainer.cloneNode(true) as HTMLElement
  for (const feedback of clone.querySelectorAll('[role="status"],[role="alert"],a,button')) feedback.remove()
  return clone.textContent?.trim() ?? ''
}

function teamSizeButton(main: HTMLElement): HTMLButtonElement {
  const btn = teamSizeRow(main).querySelector<HTMLButtonElement>('button')
  if (!btn) throw new Error('Missing team size read button')
  return btn
}

async function clickTeamSizeRead(main: HTMLElement, twice = false) {
  const btn = teamSizeButton(main)
  expect(btn.disabled).toBe(false)
  expect(btn.tabIndex).toBeGreaterThanOrEqual(0)
  btn.focus()
  expect(document.activeElement).toBe(btn)
  await act(async () => {
    btn.click()
    if (twice) btn.click()
  })
}

async function pressNav(main: HTMLElement, pattern: RegExp) {
  const btn = Array.from(main.querySelectorAll<HTMLButtonElement>('nav button')).find((el) => pattern.test(el.textContent?.trim() ?? ''))
  if (!btn) throw new Error(`Missing nav button matching ${pattern}`)
  await act(async () => btn.click())
}

function numericRequests() {
  return pending.filter((req) => req.url === numericEndpoint)
}

async function resolveNumeric(index: number, body: unknown, status = 200) {
  const reqs = numericRequests()
  expect(reqs).toHaveLength(index)
  const req = reqs[index - 1]
  if (!req) throw new Error(`Missing numeric-facts request #${index}`)
  await act(async () => req.finish(Response.json(body, { status })))
}

async function rejectNumeric(index: number, message = 'private-error-detail') {
  const reqs = numericRequests()
  expect(reqs).toHaveLength(index)
  const req = reqs[index - 1]
  if (!req) throw new Error(`Missing numeric-facts request #${index}`)
  await act(async () => req.reject(new Error(message)))
}

describe('B3-01 / ADM-SETTINGS-COMPANY-NUMBERS：D27 员工人数只读回显与权限/状态边界', () => {
  for (const lang of ['zh-CN', 'en'] as const) {
    const en = lang === 'en'
    const unsetPattern = en ? /^Not set$/i : /^未设置$/
    const loadingPattern = en ? /loading|reading/i : /正在读取|读取中|加载/
    const loginPattern = en ? /sign in|session.*expired/i : /登录|会话.*过期/
    const forbiddenPattern = en ? /permission|not authorized|access denied/i : /无权|权限/
    const unavailablePattern = en ? /could not load|temporarily unavailable|try again/i : /暂时无法|读取失败|暂不可用/

    it(`${lang}：未读取时不发 numeric-facts 请求、不报零、不影响首屏单请求与 D19`, async () => {
      const main = await render(lang, ownerSession)
      expect(network).toHaveBeenCalledTimes(1)
      expect(pathOf(network.mock.calls[0]?.[0] ?? '')).toBe(changelogEndpoint)

      const row = teamSizeRow(main)
      expect(rowPrimaryValue(row)).toBe('—')
      expect(rowPrimaryValue(row)).not.toBe('0')
      expect(row.querySelector('[role="status"]')).toBeNull()
      expect(row.querySelector('[role="alert"]')).toBeNull()
      expect(rowPrimaryValue(foundedRow(main))).toBe('—')

      // 按钮文案不与更新日志/预检等既有锁测按钮正则冲突
      const btn = teamSizeButton(main)
      expect(btn.textContent ?? '').not.toMatch(/刷新|重试|Refresh|Retry|try again/i)
      if (en) expect(main.textContent).not.toMatch(/[\u4e00-\u9fff]/)
    })

    for (const [roleName, session] of [
      ['OWNER', ownerSession],
      ['VIEWER', viewerSession],
    ] as const) {
      it(`${lang} / ${roleName}：区分无值、有效零、待确认沿用旧值与确认后读新值；仅显示 employee_count`, async () => {
        const main = await render(lang, session)
        const row = () => teamSizeRow(main)

        // 1. 首次读取（连按两次去重）：返回空对象 + 成立年份，员工人数显示“未设置/Not set”，绝不报零；成立年份仍保持“—”
        await clickTeamSizeRead(main, true)
        expect(numericRequests()).toHaveLength(1)
        expect(rowPrimaryValue(row())).toBe('—')
        expect(row().querySelector('[role="status"]')?.textContent).toMatch(loadingPattern)
        expect(teamSizeButton(main).getAttribute('aria-disabled')).toBe('true')

        await resolveNumeric(1, {
          numericFacts: {
            founded_year: { t: 'number', n: 1998 },
            factory_area_sqm: { t: 'number', n: 12.5, unit: 'sqm' },
            production_lines: { t: 'number', n: 3 },
            annual_capacity: { t: 'number', n: 1200, unit: 'units/year' },
          },
        })
        expect(rowPrimaryValue(row())).toMatch(unsetPattern)
        expect(rowPrimaryValue(row())).not.toBe('0')
        expect(rowPrimaryValue(foundedRow(main))).toBe('—')

        // 2. 确认有效零（0）：清晰显示 0，不误判为无值
        await clickTeamSizeRead(main)
        expect(rowPrimaryValue(row())).toBe('—')
        await resolveNumeric(2, { numericFacts: { employee_count: { t: 'number', n: 0 } } })
        expect(rowPrimaryValue(row())).toBe('0')
        expect(rowPrimaryValue(row())).not.toMatch(unsetPattern)

        // 3. 新值 44 待确认期间（接口仍返回已确认旧值 0）：重读沿用旧值 0
        await clickTeamSizeRead(main)
        await resolveNumeric(3, { numericFacts: { employee_count: { t: 'number', n: 0 } } })
        expect(rowPrimaryValue(row())).toBe('0')

        // 4. 44 确认替换后：重读显示新值 44
        await clickTeamSizeRead(main)
        await resolveNumeric(4, { numericFacts: { employee_count: { t: 'number', n: 44 } } })
        expect(rowPrimaryValue(row())).toBe('44')
        expect(rowPrimaryValue(foundedRow(main))).toBe('—')
        if (en) expect(main.textContent).not.toMatch(/[\u4e00-\u9fff]/)
      })
    }

    it(`${lang}：401/403/503/网络断开与非法载荷均清空旧值且绝不报零，仅 401 提供登录链接，503 可手动重读恢复`, async () => {
      const main = await render(lang, ownerSession)
      const row = () => teamSizeRow(main)

      // 先成功读出 44
      await clickTeamSizeRead(main)
      await resolveNumeric(1, { numericFacts: { employee_count: { t: 'number', n: 44 } } })
      expect(rowPrimaryValue(row())).toBe('44')

      // 503 失败：立即清掉 44，不报零，不泄露内部错误码，不自动重发
      await clickTeamSizeRead(main)
      await resolveNumeric(2, { code: 'external_unavailable', detail: 'private-error-detail' }, 503)
      expect(rowPrimaryValue(row())).toBe('—')
      expect(row().textContent).not.toContain('44')
      expect(row().textContent).not.toMatch(/external_unavailable|private-error-detail/)
      expect(row().querySelector('[role="alert"]')?.textContent).toMatch(unavailablePattern)
      expect(row().querySelector('a[href="/login"]')).toBeNull()
      expect(numericRequests()).toHaveLength(2)

      // 手动重读恢复
      await clickTeamSizeRead(main)
      await resolveNumeric(3, { numericFacts: { employee_count: { t: 'number', n: 1200 } } })
      expect(rowPrimaryValue(row())).toMatch(/^1,?200$/)
      expect(row().querySelector('[role="alert"]')).toBeNull()

      // 网络断开：清旧值、绝不报零
      await clickTeamSizeRead(main)
      await rejectNumeric(4, 'private-error-detail')
      expect(rowPrimaryValue(row())).toBe('—')
      expect(row().textContent).not.toMatch(/private-error-detail|1,?200/)
      expect(row().querySelector('[role="alert"]')?.textContent).toMatch(unavailablePattern)

      // 畸形载荷（负数、小数、非数字类型、未知键、缺失 numericFacts）：绝不报零或拼凑
      const malformed = [
        {},
        { numericFacts: { employee_count: { t: 'number', n: -5 } } },
        { numericFacts: { employee_count: { t: 'number', n: 12.5 } } },
        { numericFacts: { employee_count: { t: 'text', text: '44' } } },
        { numericFacts: { extra_secret: { t: 'number', n: 9 } } },
      ]
      let reqIdx = 4
      for (const payload of malformed) {
        reqIdx += 1
        await clickTeamSizeRead(main)
        await resolveNumeric(reqIdx, payload, 200)
        expect(rowPrimaryValue(row())).toBe('—')
        expect(row().querySelector('[role="alert"]')?.textContent).toMatch(unavailablePattern)
      }

      // 403 无权：清旧值、绝不报零、无登录链接
      reqIdx += 1
      await clickTeamSizeRead(main)
      await resolveNumeric(reqIdx, { code: 'forbidden', detail: 'private-error-detail' }, 403)
      expect(rowPrimaryValue(row())).toBe('—')
      expect(row().querySelector('[role="alert"]')?.textContent).toMatch(forbiddenPattern)
      expect(row().querySelector('a[href="/login"]')).toBeNull()
      expect(row().textContent).not.toContain('private-error-detail')

      // 切换成员重置后测试 401：仅 401 展示 /login 入口
      const viewerMain = await render(lang, viewerSession)
      reqIdx += 1
      await clickTeamSizeRead(viewerMain)
      await resolveNumeric(reqIdx, { code: 'unauthenticated', detail: 'private-error-detail' }, 401)
      expect(rowPrimaryValue(teamSizeRow(viewerMain))).toBe('—')
      expect(teamSizeRow(viewerMain).querySelector('[role="alert"]')?.textContent).toMatch(loginPattern)
      expect(teamSizeRow(viewerMain).querySelector('a[href="/login"]')).not.toBeNull()
    })

    it(`${lang}：切换分区、切换成员/语言立即取消并丢弃迟到回包，且与 D19 企业验证互不干扰`, async () => {
      const main = await render(lang, ownerSession)

      // 发起 D27 读取后立刻切去 D19，旧请求必须被中止且 D19 独立读取 /api/merchant/kyb/status
      await clickTeamSizeRead(main)
      const firstReq = numericRequests()[0]
      expect(firstReq?.signal?.aborted).toBe(false)

      await pressNav(main, /^(企业验证|Verification)$/)
      expect(firstReq?.signal?.aborted).toBe(true)

      const kybReqs = pending.filter((req) => req.url === kybEndpoint)
      expect(kybReqs).toHaveLength(1)
      await act(async () => {
        kybReqs[0]?.finish(Response.json({ case: { status: 'IN_REVIEW', reviewRound: 1, appealUsed: false, nextReviewAt: null } }, { status: 200 }))
      })
      expect(main.querySelectorAll('[data-slot="stepper-item"][aria-current="step"]')).toHaveLength(1)

      // 切回 D27，处于未读取状态（—），旧回包晚到不能回填
      await pressNav(main, /^(公司资料|Company Profile)$/)
      await act(async () => firstReq?.finish(Response.json({ numericFacts: { employee_count: { t: 'number', n: 88 } } })))
      expect(rowPrimaryValue(teamSizeRow(main))).toBe('—')
      expect(teamSizeRow(main).textContent).not.toContain('88')

      // 同根切换语言：旧请求中止，迟到回包不能串入新语言视图
      await clickTeamSizeRead(main)
      const secondReq = numericRequests()[1]
      expect(secondReq?.signal?.aborted).toBe(false)
      const otherLang: EnabledAdminLocale = en ? 'zh-CN' : 'en'
      const nextMain = await render(otherLang, viewerSession)
      expect(secondReq?.signal?.aborted).toBe(true)
      await act(async () => secondReq?.finish(Response.json({ numericFacts: { employee_count: { t: 'number', n: 99 } } })))
      expect(rowPrimaryValue(teamSizeRow(nextMain))).toBe('—')
      expect(teamSizeRow(nextMain).textContent).not.toContain('99')
    })
  }
})
