// @vitest-environment happy-dom
// ADM-CRM-DEAL-RESCHEDULE（D4-02）：
// 验证与只读商机列表（/customers/open-deals）隔离的本人未关闭商机改期页面（/customers/reschedule）：
//   1) /customers 提供独立键盘可达入口且零预取；未登录拦截、无 inquiry.reply 写权限成员（VIEWER）403 拒绝；
//   2) 仅读取本人未关闭商机基线，明确选择一笔后调用 #958 PUT /api/crm/deals/[dealId]/follow-up，成功后重读服务端基线确认并展示原始日历日（跨时区零偏移，不触碰金额/报价）；
//   3) 基线变化（409）或商机被转派/关闭（404）时清晰提示并重读最新基线，绝不自动覆盖；断网与不确定回执保留当前选择与输入，绝不误报成功。
import { randomUUID } from 'node:crypto'
import { existsSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { Db } from '@platform/db'
import { createTestDb, type TestDb } from '@platform/db/testing'
import { type EnabledAdminLocale, MESSAGES } from '@platform/i18n'
import { createTranslator, NextIntlClientProvider } from 'next-intl'
import { act, createElement as h, type ReactElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { loadMigrations } from '../../../packages/db/src/migrations.ts'
import { PUT as putDealFollowUp } from '../src/app/api/crm/deals/[dealId]/follow-up/route'
import { GET as getDealEditBaselines } from '../src/app/api/crm/deals/edit-baselines/route'
import CustomersPage from '../src/app/customers/page'
import { AppShell } from '../src/components/app-shell'
import type { AdminSession } from '../src/server/session'

const { sessionRef, getDb } = vi.hoisted(() => ({
  sessionRef: { current: null as AdminSession | null },
  getDb: vi.fn(),
}))

let activeLocale: EnabledAdminLocale = 'zh-CN'

vi.mock('@/server/db', () => ({ getDb }))
vi.mock('@/server/session', () => ({
  currentSession: async () => sessionRef.current,
  requireSession: async () => {
    if (!sessionRef.current) throw new Error('NEXT_REDIRECT;/login;')
    return sessionRef.current
  },
}))
vi.mock('@/app/actions', () => ({ setLocale: vi.fn() }))
vi.mock('@/app/login/actions', () => ({ signOut: vi.fn() }))
vi.mock('next-intl/server', () => ({
  getLocale: async () => activeLocale,
  getTranslations: async (namespace?: keyof (typeof MESSAGES)[EnabledAdminLocale]) =>
    createTranslator({ locale: activeLocale, messages: MESSAGES[activeLocale], namespace }),
}))

const TENANT_A = 'd4010000-0000-4000-8000-000000000001'
const TENANT_B = 'd4020000-0000-4000-8000-000000000002'
const SALES_1 = 'd4010000-0000-4000-8000-000000000011'
const SALES_2 = 'd4010000-0000-4000-8000-000000000012'
const VIEWER_1 = 'd4010000-0000-4000-8000-000000000013'
const OWNER_B = 'd4020000-0000-4000-8000-000000000021'

const SALES_1_MEMBERSHIP = 'd4010000-0000-4000-8000-000000000111'
const SALES_2_MEMBERSHIP = 'd4010000-0000-4000-8000-000000000112'

const DEAL_OPEN_1 = 'd4010000-0000-4000-8000-000000000201'
const DEAL_OPEN_2 = 'd4010000-0000-4000-8000-000000000202'
const DEAL_WON_CLOSED = 'd4010000-0000-4000-8000-000000000203'
const DEAL_OTHER_SALES = 'd4010000-0000-4000-8000-000000000204'
const DEAL_TENANT_B = 'd4020000-0000-4000-8000-000000000205'

const reschedulePageFile = join(dirname(fileURLToPath(import.meta.url)), '../src/app/customers/reschedule/page.tsx')

function buildSameOriginServerRequest(url: URL, method: string, rawBody: string | undefined, init?: RequestInit): Request {
  const baseHeaders = new Headers(init?.headers)
  const contentType = baseHeaders.get('content-type')
  const req = new Request(url.href, {
    method,
    headers: contentType ? { 'content-type': contentType } : undefined,
    ...(rawBody !== undefined ? { body: rawBody } : {}),
    signal: init?.signal ?? undefined,
  })
  Object.defineProperty(req, 'headers', {
    value: {
      get: (name: string) => {
        const lower = name.toLowerCase()
        if (lower === 'origin') return url.origin
        if (lower === 'content-type') return contentType
        return baseHeaders.get(name)
      },
    },
  })
  return req
}

describe('ADM-CRM-DEAL-RESCHEDULE — 商户本人未关闭商机显式改期、跨时区日历日与冲突重读验收', () => {
  let fixture: TestDb
  let db: Db
  let host: HTMLDivElement
  let root: Root
  const network = vi.fn<typeof fetch>()

  beforeAll(async () => {
    fixture = await createTestDb({ engine: 'pglite', files: loadMigrations(), cache: false })
    db = createEntryDb(fixture.appDriver, 'admin')
    getDb.mockResolvedValue(db)

    await fixture.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      await tx.query(
        `INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
         VALUES
           ($1::uuid, 'crm-resched-alpha', 'CRM Reschedule Alpha Ltd', '商机改期甲厂', 'CN', 'lighting', '1.0', 'ACTIVE'),
           ($2::uuid, 'crm-resched-beta', 'CRM Reschedule Beta Ltd', '商机改期乙厂', 'MY', 'lighting', '1.0', 'ACTIVE')`,
        [TENANT_A, TENANT_B],
      )
      await tx.query(
        `INSERT INTO user_account (id, email, display_name)
         VALUES
           ($1::uuid, 'sales1@crm-alpha.test', 'Sales One'),
           ($2::uuid, 'sales2@crm-alpha.test', 'Sales Two'),
           ($3::uuid, 'viewer1@crm-alpha.test', 'Viewer One'),
           ($4::uuid, 'ownerb@crm-beta.test', 'Owner Beta')`,
        [SALES_1, SALES_2, VIEWER_1, OWNER_B],
      )
      const viewerMembership = randomUUID()
      const ownerBMembership = randomUUID()
      await tx.query(
        `INSERT INTO membership (id, tenant_id, user_id, role, status)
         VALUES
           ($1::uuid, $2::uuid, $3::uuid, 'SALES', 'ACTIVE'),
           ($4::uuid, $2::uuid, $5::uuid, 'SALES', 'ACTIVE'),
           ($6::uuid, $2::uuid, $7::uuid, 'VIEWER', 'ACTIVE'),
           ($8::uuid, $9::uuid, $10::uuid, 'OWNER', 'ACTIVE')`,
        [SALES_1_MEMBERSHIP, TENANT_A, SALES_1, SALES_2_MEMBERSHIP, SALES_2, viewerMembership, VIEWER_1, ownerBMembership, TENANT_B, OWNER_B],
      )

      await tx.query(
        `INSERT INTO deal (id, tenant_id, title, stage, owner_membership_id, next_follow_up_on, amount_minor, currency)
         VALUES
           ($1::uuid, $2::uuid, 'Alpha Project Deal 1', 'IN_PROGRESS', $3::uuid, '2026-12-31'::date, 125000, 'USD'),
           ($4::uuid, $2::uuid, 'Alpha Project Deal 2', 'NEGOTIATING', $3::uuid, NULL, NULL, NULL),
           ($5::uuid, $2::uuid, 'Alpha Closed Won', 'WON', $3::uuid, '2026-12-20'::date, 50000, 'USD'),
           ($6::uuid, $2::uuid, 'Colleague Deal', 'QUOTED', $7::uuid, '2026-12-25'::date, NULL, NULL),
           ($8::uuid, $9::uuid, 'Other Tenant Deal', 'NEW', $10::uuid, '2026-12-28'::date, NULL, NULL)`,
        [
          DEAL_OPEN_1,
          TENANT_A,
          SALES_1_MEMBERSHIP,
          DEAL_OPEN_2,
          DEAL_WON_CLOSED,
          DEAL_OTHER_SALES,
          SALES_2_MEMBERSHIP,
          DEAL_TENANT_B,
          TENANT_B,
          ownerBMembership,
        ],
      )
    })
  }, 120_000)

  afterAll(async () => {
    await fixture?.close()
  })

  beforeEach(() => {
    activeLocale = 'zh-CN'
    sessionRef.current = { tenantId: TENANT_A, userId: SALES_1 }
    network.mockReset()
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
  })

  function setViewport(width: number, height = 844) {
    const win = window as unknown as { happyDOM: { setViewport: (size: { width: number; height: number }) => void } }
    win.happyDOM.setViewport({ width, height })
  }

  function wireRealRoutes(hooks?: {
    onBaselineGet?: (url: URL) => Promise<Response | null> | Response | null
    onFollowUpPut?: (dealId: string, bodyJson: Record<string, unknown>, req: Request) => Promise<Response | null> | Response | null
  }) {
    network.mockImplementation(async (input, init) => {
      const rawUrl = input instanceof Request ? input.url : String(input)
      const url = new URL(rawUrl, window.location.origin)
      const method = (init?.method ?? (input instanceof Request ? input.method : 'GET')).toUpperCase()

      if (method === 'GET' && url.pathname === '/api/crm/deals/edit-baselines') {
        const custom = await hooks?.onBaselineGet?.(url)
        if (custom) return custom
        return getDealEditBaselines(buildSameOriginServerRequest(url, 'GET', undefined, init))
      }

      const match = /^\/api\/crm\/deals\/([0-9a-f-]{36})\/follow-up$/i.exec(url.pathname)
      if (method === 'PUT' && match?.[1]) {
        const dealId = match[1]
        const rawBody = typeof init?.body === 'string' ? init.body : ''
        const parsed = rawBody ? (JSON.parse(rawBody) as Record<string, unknown>) : {}
        const req = buildSameOriginServerRequest(url, 'PUT', rawBody, init)
        const custom = await hooks?.onFollowUpPut?.(dealId, parsed, req)
        if (custom) return custom
        return putDealFollowUp(req, { params: Promise.resolve({ dealId }) })
      }

      throw new Error(`Unexpected request in ADM-CRM-DEAL-RESCHEDULE test: ${method} ${url.pathname}`)
    })
  }

  async function renderCustomers(locale: EnabledAdminLocale): Promise<HTMLElement> {
    activeLocale = locale
    const shell = await CustomersPage({ searchParams: Promise.resolve({}) })
    const children = await AppShell(shell.props)
    await act(async () => {
      root.render(h(NextIntlClientProvider, { locale, messages: MESSAGES[locale], timeZone: 'Pacific/Honolulu', children }))
    })
    const main = host.querySelector<HTMLElement>('main#main')
    if (!main) throw new Error('Missing main#main')
    return main
  }

  async function renderReschedulePage(locale: EnabledAdminLocale): Promise<HTMLElement> {
    activeLocale = locale
    expect(existsSync(reschedulePageFile), 'Expected isolated /customers/reschedule/page.tsx route').toBe(true)
    const modPath = '../src/app/customers/reschedule/page'
    const mod = (await import(modPath)) as { default: () => Promise<ReactElement<Parameters<typeof AppShell>[0]>> }
    const shell = await mod.default()
    expect(shell.props.current).toBe('/customers/reschedule')
    const children = await AppShell(shell.props)
    await act(async () => {
      root.render(h(NextIntlClientProvider, { locale, messages: MESSAGES[locale], timeZone: 'Pacific/Honolulu', children }))
    })
    const main = host.querySelector<HTMLElement>('main#main')
    if (!main) throw new Error('Missing main#main')
    return main
  }

  async function clickAndFlush(el: HTMLElement) {
    await act(async () => {
      el.click()
    })
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 30))
    })
  }

  function setDateInput(el: HTMLInputElement, value: string) {
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set
    if (!setter) throw new Error('Missing HTMLInputElement value setter')
    setter.call(el, value)
    el.dispatchEvent(new Event('input', { bubbles: true }))
    el.dispatchEvent(new Event('change', { bubbles: true }))
  }

  async function readDbDealState(dealId: string) {
    return fixture.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      const res = await tx.query<{ date: string | null; amount: string | null; currency: string | null; owner: string }>(
        `SELECT to_char(next_follow_up_on::timestamp without time zone, 'YYYY-MM-DD') AS date,
                amount_minor::text AS amount,
                currency,
                owner_membership_id::text AS owner
         FROM deal WHERE id = $1::uuid`,
        [dealId],
      )
      return res.rows[0] ?? null
    })
  }

  it('1. 入口隔离与权限边界：/customers 提供独立改期链接且零预取；未登录拦截；VIEWER 403 拒绝且不暴露商机或改期表单', async () => {
    wireRealRoutes()
    const customersMain = await renderCustomers('zh-CN')
    expect(customersMain.querySelectorAll('a[href="/customers/import"]')).toHaveLength(1)
    expect(customersMain.querySelectorAll('a[href="/customers/follow-ups"]')).toHaveLength(1)
    expect(customersMain.querySelectorAll('a[href="/customers/open-deals"]')).toHaveLength(1)
    const rescheduleLinks = customersMain.querySelectorAll<HTMLAnchorElement>('a[href="/customers/reschedule"]')
    expect(rescheduleLinks).toHaveLength(1)
    rescheduleLinks[0]?.focus()
    expect(network).not.toHaveBeenCalled()

    // 未登录守卫
    sessionRef.current = null
    await expect(renderReschedulePage('zh-CN')).rejects.toThrow(/\/login/)
    expect(network).not.toHaveBeenCalled()

    // VIEWER 无 inquiry.reply 写权限：加载基线返回 403，不显示任何商机与改期输入
    sessionRef.current = { tenantId: TENANT_A, userId: VIEWER_1 }
    const viewerMain = await renderReschedulePage('zh-CN')
    expect(network).not.toHaveBeenCalled()
    const loadBtn = viewerMain.querySelector<HTMLButtonElement>('[data-action="load-reschedule-deals"]')
    if (!loadBtn) throw new Error('Missing load-reschedule-deals button')
    await clickAndFlush(loadBtn)

    expect(viewerMain.querySelector('[role="alert"]')?.textContent).toBeTruthy()
    expect(viewerMain.querySelector('form')).toBeNull()
    expect(viewerMain.textContent).not.toContain(DEAL_OPEN_1)
  })

  it('2. zh-CN（390px，Pacific/Honolulu UTC-10）：仅加载本人未关闭商机，明确选中后经 #958 PUT 改期并重读服务端日期，跨时区保留原始日历日且不改金额', async () => {
    setViewport(390)
    const putPayloads: { dealId: string; body: Record<string, unknown> }[] = []
    let baselineReads = 0
    wireRealRoutes({
      onBaselineGet: async () => {
        baselineReads += 1
        return null
      },
      onFollowUpPut: async (dealId, body) => {
        putPayloads.push({ dealId, body })
        return null
      },
    })

    const main = await renderReschedulePage('zh-CN')
    const backLink = main.querySelector<HTMLAnchorElement>('a[href="/customers"]')
    expect(backLink).not.toBeNull()

    const loadBtn = main.querySelector<HTMLButtonElement>('[data-action="load-reschedule-deals"]')
    if (!loadBtn) throw new Error('Missing load button')
    await clickAndFlush(loadBtn)
    expect(baselineReads).toBe(1)

    // 仅出现本人两笔未关闭商机；已关闭（WON）、同事商机与异租户商机绝不出现；选择前不展示表单
    expect(main.textContent).toContain(DEAL_OPEN_1)
    expect(main.textContent).toContain('2026-12-31')
    expect(main.textContent).toContain(DEAL_OPEN_2)
    expect(main.textContent).not.toContain(DEAL_WON_CLOSED)
    expect(main.textContent).not.toContain(DEAL_OTHER_SALES)
    expect(main.textContent).not.toContain(DEAL_TENANT_B)
    expect(main.querySelector('form')).toBeNull()

    // 明确选择第一笔商机 DEAL_OPEN_1
    const selectDeal1Btn = main.querySelector<HTMLButtonElement>(`[data-select-deal="${DEAL_OPEN_1}"]`)
    if (!selectDeal1Btn) throw new Error('Missing select button for DEAL_OPEN_1')
    await act(async () => {
      selectDeal1Btn.click()
    })
    expect(selectDeal1Btn.getAttribute('aria-pressed')).toBe('true')

    const form = main.querySelector<HTMLFormElement>('form[data-reschedule-form]')
    const dateInput = form?.querySelector<HTMLInputElement>('input[name="nextFollowUpOn"]')
    const saveBtn = form?.querySelector<HTMLButtonElement>('button[type="submit"]')
    if (!form || !dateInput || !saveBtn) throw new Error('Missing reschedule form controls')
    expect(dateInput.value).toBe('2026-12-31')
    expect(dateInput.getAttribute('aria-invalid')).toBe('false')

    // 非法日历日（年零、平年 2 月 29 日、空值）在客户端拦截，不发 PUT
    for (const invalidDay of ['', '0000-01-01', '2027-02-29', '2026-04-31']) {
      await act(async () => {
        setDateInput(dateInput, invalidDay)
      })
      await act(async () => {
        saveBtn.click()
      })
      expect(putPayloads).toHaveLength(0)
      expect(dateInput.getAttribute('aria-invalid')).toBe('true')
    }

    // 设置跨时区易偏移的闰日 2028-02-29 并保存：必须发送 PUT 并再次 GET 基线读回同一笔服务端日期
    await act(async () => {
      setDateInput(dateInput, '2028-02-29')
    })
    expect(dateInput.getAttribute('aria-invalid')).toBe('false')
    await clickAndFlush(saveBtn)

    expect(putPayloads).toEqual([
      {
        dealId: DEAL_OPEN_1,
        body: {
          expectedNextFollowUpOn: '2026-12-31',
          nextFollowUpOn: '2028-02-29',
        },
      },
    ])
    // 初始加载 1 次 + PUT 成功后重读服务端 1 次 = 2 次
    expect(baselineReads).toBe(2)

    const savedBanner = main.querySelector<HTMLElement>('[data-reschedule-saved]')
    expect(savedBanner).not.toBeNull()
    expect(savedBanner?.getAttribute('data-verified-date')).toBe('2028-02-29')
    expect(savedBanner?.textContent).toContain('2028-02-29')

    // 数据库真值：日期已更新为 2028-02-29，预计金额与币种丝毫未动
    expect(await readDbDealState(DEAL_OPEN_1)).toEqual({
      date: '2028-02-29',
      amount: '125000',
      currency: 'USD',
      owner: SALES_1_MEMBERSHIP,
    })
  })

  it('3. en（1440px）：基线变化（409）与转派（404）清晰提示并自动重读、绝不覆盖；断网与不确定回执保留选择且绝不误报成功', async () => {
    setViewport(1440, 900)
    let putCount = 0
    let putMode: 'real' | 'network-error' | 'malformed-200' = 'real'
    let failPostSaveReadbackOnce = false

    wireRealRoutes({
      onBaselineGet: async () => {
        if (failPostSaveReadbackOnce) {
          failPostSaveReadbackOnce = false
          return Response.json({ code: 'external_unavailable' }, { status: 503 })
        }
        return null
      },
      onFollowUpPut: async (_dealId, _body) => {
        putCount += 1
        if (putMode === 'network-error') {
          throw new TypeError('Network disconnected')
        }
        if (putMode === 'malformed-200') {
          return Response.json({}, { status: 200 })
        }
        return null
      },
    })

    const main = await renderReschedulePage('en')
    expect(main.textContent).not.toMatch(/[\u4e00-\u9fff]/)

    const loadBtn = main.querySelector<HTMLButtonElement>('[data-action="load-reschedule-deals"]')
    if (!loadBtn) throw new Error('Missing English load button')
    await clickAndFlush(loadBtn)

    // 1) 基线变化冲突（409）：外部并发将 DEAL_OPEN_1 改为 2027-01-15，当前页面仍持旧基线 2028-02-29 提交 2027-03-01
    const selectDeal1 = main.querySelector<HTMLButtonElement>(`[data-select-deal="${DEAL_OPEN_1}"]`)
    if (!selectDeal1) throw new Error('Missing DEAL_OPEN_1 in English view')
    await act(async () => {
      selectDeal1.click()
    })

    await fixture.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      await tx.query("UPDATE deal SET next_follow_up_on = '2027-01-15'::date WHERE id = $1::uuid", [DEAL_OPEN_1])
    })

    const dateInput1 = main.querySelector<HTMLInputElement>('input[name="nextFollowUpOn"]')
    const saveBtn1 = main.querySelector<HTMLButtonElement>('form[data-reschedule-form] button[type="submit"]')
    if (!dateInput1 || !saveBtn1) throw new Error('Missing controls')
    await act(async () => {
      setDateInput(dateInput1, '2027-03-01')
    })
    await clickAndFlush(saveBtn1)

    // 只发了 1 次 PUT（绝不自动用新基线重试覆盖），不显示成功，提示基线变化并已重读服务端 2027-01-15
    expect(putCount).toBe(1)
    expect(main.querySelector('[data-reschedule-saved]')).toBeNull()
    expect(main.querySelector('[data-reschedule-conflict="baseline_changed"]')).not.toBeNull()
    expect(main.textContent).toContain('2027-01-15')
    expect((await readDbDealState(DEAL_OPEN_1))?.date).toBe('2027-01-15')

    // 2) 商机转派（404）：管理员将 DEAL_OPEN_1 转派给 SALES_2，SALES_1 再次提交时收到 404，提示已转派/不可编辑并重读移除该商机
    await fixture.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      await tx.query('UPDATE deal SET owner_membership_id = $1::uuid WHERE id = $2::uuid', [SALES_2_MEMBERSHIP, DEAL_OPEN_1])
    })

    const saveAfterConflictBtn = main.querySelector<HTMLButtonElement>('form[data-reschedule-form] button[type="submit"]')
    if (!saveAfterConflictBtn) throw new Error('Missing save button')
    await clickAndFlush(saveAfterConflictBtn)

    expect(putCount).toBe(2)
    expect(main.querySelector('[data-reschedule-saved]')).toBeNull()
    expect(main.querySelector('[data-reschedule-conflict="reassigned_or_closed"]')).not.toBeNull()
    expect(main.querySelector(`[data-select-deal="${DEAL_OPEN_1}"]`)).toBeNull()
    expect((await readDbDealState(DEAL_OPEN_1))?.date).toBe('2027-01-15')

    // 3) 断网、畸形 200 回执与写后读回失败：针对 DEAL_OPEN_2，每次都保留商机选择与已填日期，绝不误报成功
    const selectDeal2 = main.querySelector<HTMLButtonElement>(`[data-select-deal="${DEAL_OPEN_2}"]`)
    if (!selectDeal2) throw new Error('Missing DEAL_OPEN_2 button')
    await act(async () => {
      selectDeal2.click()
    })

    const dateInput2 = main.querySelector<HTMLInputElement>('input[name="nextFollowUpOn"]')
    const saveBtn2 = main.querySelector<HTMLButtonElement>('form[data-reschedule-form] button[type="submit"]')
    if (!dateInput2 || !saveBtn2) throw new Error('Missing DEAL_OPEN_2 form controls')
    await act(async () => {
      setDateInput(dateInput2, '2027-05-20')
    })

    for (const mode of ['network-error', 'malformed-200'] as const) {
      putMode = mode
      await clickAndFlush(saveBtn2)
      expect(main.querySelector('[data-reschedule-saved]'), mode).toBeNull()
      expect(selectDeal2.getAttribute('aria-pressed')).toBe('true')
      expect(dateInput2.value).toBe('2027-05-20')
    }

    // 写后读回失败（PUT 写库成功但随后 GET 基线 503）：仍属不确定回执，不误报已保存并保留选择
    putMode = 'real'
    failPostSaveReadbackOnce = true
    await clickAndFlush(saveBtn2)
    expect(main.querySelector('[data-reschedule-saved]')).toBeNull()
    expect(selectDeal2.getAttribute('aria-pressed')).toBe('true')
    expect(dateInput2.value).toBe('2027-05-20')
    expect(main.textContent).not.toMatch(/[\u4e00-\u9fff]/)
  })
})
