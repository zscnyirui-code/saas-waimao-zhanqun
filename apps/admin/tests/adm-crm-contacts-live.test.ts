// @vitest-environment happy-dom
// ADM-CRM-CONTACTS-LIVE 独立验收测试（J2-03 测试先行与一次性锁定）：
// 1. 独占目录 apps/admin/src/app/customers/directory/** 文件完备性、纯模型零客户端指令、Tokens v2 零硬编码色值、双语递归对称与零内部代号泄露；
// 2. 客户名录分页检索（公司/国家/来源筛选，DOM 行数严格等于接口返回条数，404/501/503 诚实降级不伪造 0 条或示例行，500 可重试）；
// 3. 硬性规则 1：切换 activeTenantId 立即清空旧租户列表与抽屉残留，并发起新租户客户列表重拉；
// 4. 客户详情抽屉：基本资料、36 位 UUID 脱敏短编号及关联询盘/报价/商机时间线聚合展示；
// 5. 硬性规则 2：隐私导出/删除四态闭环，未输入有效 6 位二次验证码时严格阻断提交（0 写请求），原生 <dialog> 核验通过后提交且失败保留状态可重试；
// 6. 导入失败行分页检索与防公式注入（=+-@ 前缀单引号转义）CSV 安全导出；
// 7. 跟进移交原生 <dialog> 提交回执及按 handoffFrom 过滤接手后的待办跟进清单；
// 8. 403 / viewer 只读门禁隐藏删除与移交按钮并展示权限说明、全部交互控件 min-h-11、英文零中文残留与 RSC page/loading/error 边界守护。

import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { type EnabledAdminLocale, MESSAGES } from '@platform/i18n'
import { createTranslator, NextIntlClientProvider } from 'next-intl'
import { act, type ComponentType, createElement as h, type ReactElement, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AppShell } from '@/components/app-shell'

const { requireSessionMock, isUnprovisionedLocalDemoSessionMock } = vi.hoisted(() => ({
  requireSessionMock: vi.fn(),
  isUnprovisionedLocalDemoSessionMock: vi.fn(),
}))

vi.mock('@/server/session', () => ({
  requireSession: requireSessionMock,
}))
vi.mock('@/server/demo-workspace-guard', () => ({
  isUnprovisionedLocalDemoSession: isUnprovisionedLocalDemoSessionMock,
}))
vi.mock('@/app/actions', () => ({ setLocale: vi.fn() }))
vi.mock('@/app/login/actions', () => ({ signOut: vi.fn() }))

let activeLocale: EnabledAdminLocale = 'zh-CN'
vi.mock('next-intl/server', () => ({
  getLocale: async () => activeLocale,
  getTranslations: async (namespace?: keyof (typeof MESSAGES)[EnabledAdminLocale]) =>
    createTranslator({ locale: activeLocale, messages: MESSAGES[activeLocale], namespace }),
}))

const HERE = dirname(fileURLToPath(import.meta.url))
const DIRECTORY_DIR = resolve(HERE, '../src/app/customers/directory')
const RAW_UUID_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i

type DirectoryActorRole = 'owner' | 'admin' | 'member' | 'viewer'
type PrivacyActionKind = 'export' | 'erase'
type CrmShortRefPrefix = 'CUS' | 'INQ' | 'QUO' | 'DEA' | 'JOB' | 'RCP' | 'MBR' | 'HND' | 'TEN'

interface ContactsDirectoryQuery {
  readonly page?: number
  readonly pageSize?: number
  readonly company?: string
  readonly country?: string
  readonly source?: string
  readonly handoffFrom?: string
}

interface NormalizedImportFailureRow {
  readonly rowNumber: number
  readonly contactName: string
  readonly email: string
  readonly field: string
  readonly reason: string
}

interface DirectoryAccessPolicy {
  readonly actorRole: DirectoryActorRole
  readonly isReadOnly: boolean
  readonly canPrivacyExport: boolean
  readonly canPrivacyErase: boolean
  readonly canHandoff: boolean
}

interface ContactsDirectoryModelModule {
  readonly CRM_DIRECTORY_ENDPOINTS: {
    readonly listContacts: (query?: ContactsDirectoryQuery) => string
    readonly contactDetail: (contactId: string) => string
    readonly privacyRequest: (contactId: string) => string
    readonly handoffRequest: (contactId: string) => string
    readonly importFailures: (jobId: string, page?: number, pageSize?: number) => string
  }
  readonly containsRawUuid: (value: string) => boolean
  readonly toShortCrmRef: (rawId: string, prefix?: CrmShortRefPrefix) => string
  readonly redactRawUuids: (value: string, prefix?: CrmShortRefPrefix) => string
  readonly buildDirectoryScopeKey: (tenantId: string, userId: string, locale: string) => string
  readonly normalizeDirectoryRole: (raw?: string | null) => DirectoryActorRole
  readonly resolveDirectoryAccess: (role: DirectoryActorRole, forbiddenByApi?: boolean) => DirectoryAccessPolicy
  readonly isValidSixDigitCode: (raw: string) => boolean
  readonly escapeCsvCellFormulaSafe: (raw: string | number | null | undefined) => string
  readonly buildImportFailuresCsv: (rows: readonly NormalizedImportFailureRow[]) => string
}

interface ContactsDirectoryWorkbenchProps {
  readonly locale: EnabledAdminLocale
  readonly activeTenantId: string
  readonly actorRole?: DirectoryActorRole
  readonly initialImportJobId?: string | null
  readonly pageSize?: number
  readonly failurePageSize?: number
  readonly onCsvDownload?: (csvText: string, filename: string) => void
}

interface ContactsDirectoryWorkbenchModule {
  readonly ContactsDirectoryWorkbench: ComponentType<ContactsDirectoryWorkbenchProps>
}

interface ContactsDirectoryPageModule {
  readonly default: (props?: { searchParams?: Promise<Record<string, string | string[] | undefined>> }) => Promise<ReactElement<Parameters<typeof AppShell>[0]>>
}

interface RouteErrorBoundaryProps {
  readonly error: Error & { digest?: string }
  readonly reset: () => void
}

async function importDirectoryModule<T>(relFile: string): Promise<T> {
  const abs = resolve(DIRECTORY_DIR, relFile)
  return (await import(/* @vite-ignore */ abs)) as T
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

function collectSourceFiles(dir: string): string[] {
  const results: string[] = []
  if (!existsSync(dir)) return results
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const abs = join(dir, entry.name)
    if (entry.isDirectory()) results.push(...collectSourceFiles(abs))
    else if (entry.isFile()) results.push(abs)
  }
  return results
}

function setFormControlValue(el: HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement, value: string) {
  const proto =
    el instanceof HTMLSelectElement
      ? HTMLSelectElement.prototype
      : el instanceof HTMLTextAreaElement
        ? HTMLTextAreaElement.prototype
        : HTMLInputElement.prototype
  const descriptor = Object.getOwnPropertyDescriptor(proto, 'value')
  if (descriptor?.set) {
    descriptor.set.call(el, value)
  } else {
    el.value = value
  }
  el.dispatchEvent(new Event('input', { bubbles: true }))
  el.dispatchEvent(new Event('change', { bubbles: true }))
}

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  })
}

async function flushMicrotasks(rounds = 4) {
  for (let i = 0; i < rounds; i += 1) {
    await act(async () => {
      await Promise.resolve()
    })
  }
}

const TENANT_A_ID = '10101010-2020-4030-8040-505050505001'
const TENANT_B_ID = '20202020-3030-4040-8050-606060606002'
const USER_1_ID = '30303030-4040-4050-8060-707070707003'
const MEMBER_LIN_ID = '40404040-5050-4060-8070-808080808004'
const MEMBER_SARAH_ID = '50505050-6060-4070-8080-909090909005'
const CONTACT_1_ID = '61111111-2222-4333-8444-555555555501'
const CONTACT_2_ID = '62222222-3333-4444-8555-666666666602'
const CONTACT_3_ID = '63333333-4444-4555-8666-777777777703'
const CONTACT_B1_ID = '71111111-2222-4333-8444-888888888801'
const INQUIRY_1_ID = '81111111-2222-4333-8444-999999999901'
const QUOTE_1_ID = '82222222-3333-4444-8555-999999999902'
const DEAL_1_ID = '83333333-4444-4555-8666-999999999903'
const IMPORT_JOB_ID = '91111111-2222-4333-8444-aaaaaaaaaa01'
const RECEIPT_1_ID = '92222222-3333-4444-8555-bbbbbbbbbb02'
const HANDOFF_1_ID = '93333333-4444-4555-8666-cccccccccc03'

const SAMPLE_TEAM_MEMBERS = [
  { id: MEMBER_LIN_ID, displayName: 'Lin Wei', email: 'lin.wei@harbor-export.example', role: 'admin' },
  { id: MEMBER_SARAH_ID, displayName: 'Sarah Chen', email: 'sarah.chen@harbor-export.example', role: 'member' },
]

const SAMPLE_CONTACTS_PAGE_1 = [
  {
    id: CONTACT_1_ID,
    company: 'Harbor Lighting GmbH',
    contactName: 'Klaus Weber',
    email: 'klaus.weber@harbor-lighting.example',
    country: 'DE',
    source: 'trade_show',
    ownerId: MEMBER_LIN_ID,
    ownerName: 'Lin Wei',
    handoffFrom: null,
    handoffFromName: null,
    nextFollowUpOn: '2026-12-20',
    stage: 'negotiation',
    updatedAtIso: '2026-12-17T08:30:00.000Z',
  },
  {
    id: CONTACT_2_ID,
    company: 'Nordic Marine Supply AS',
    contactName: 'Astrid Holm',
    email: 'astrid@nordic-marine.example',
    country: 'NO',
    source: 'website_rfq',
    ownerId: MEMBER_SARAH_ID,
    ownerName: 'Sarah Chen',
    handoffFrom: MEMBER_LIN_ID,
    handoffFromName: 'Lin Wei',
    nextFollowUpOn: '2026-12-19',
    stage: 'qualified',
    updatedAtIso: '2026-12-16T15:10:00.000Z',
  },
  {
    id: CONTACT_3_ID,
    company: 'Solis Industrial Co',
    contactName: 'Mateo Alvarez',
    email: 'mateo@solis-industrial.example',
    country: 'ES',
    source: 'referral',
    ownerId: MEMBER_LIN_ID,
    ownerName: 'Lin Wei',
    handoffFrom: null,
    handoffFromName: null,
    nextFollowUpOn: '2026-12-22',
    stage: 'proposal',
    updatedAtIso: '2026-12-15T11:00:00.000Z',
  },
]

const SAMPLE_CONTACT_1_DETAIL = {
  contact: SAMPLE_CONTACTS_PAGE_1[0],
  inquiries: [
    {
      id: INQUIRY_1_ID,
      subject: 'IP66 High-Bay LED Luminaire 500pcs Inquiry',
      status: 'replied',
      occurredAtIso: '2026-12-14T09:20:00.000Z',
      summary: 'Requested FOB Ningbo lead time and IES photometric files.',
    },
  ],
  quotes: [
    {
      id: QUOTE_1_ID,
      quoteNumber: 'QT-2026-1208',
      amountDisplay: 'USD 42,500.00',
      status: 'sent',
      occurredAtIso: '2026-12-15T14:05:00.000Z',
      summary: 'FOB Ningbo unit price USD 85.00 with 25-day production window.',
    },
  ],
  deals: [
    {
      id: DEAL_1_ID,
      title: '2027 Q1 Warehouse Retrofit Supply',
      stage: 'negotiation',
      amountDisplay: 'USD 42,500.00',
      expectedCloseOn: '2027-01-15',
      occurredAtIso: '2026-12-16T16:40:00.000Z',
      summary: 'Sample approval scheduled before final purchase order.',
    },
  ],
}

describe('ADM-CRM-CONTACTS-LIVE · 客户名录分页检索、详情时间线、隐私二次验证与跟进移交专页', () => {
  let host: HTMLDivElement
  let root: Root
  let fetchMock: ReturnType<typeof vi.fn>

  beforeEach(() => {
    activeLocale = 'zh-CN'
    requireSessionMock.mockReset()
    isUnprovisionedLocalDemoSessionMock.mockReset()
    requireSessionMock.mockResolvedValue({ tenantId: TENANT_A_ID, userId: USER_1_ID })
    isUnprovisionedLocalDemoSessionMock.mockResolvedValue(false)

    fetchMock = vi.fn()
    vi.stubGlobal('fetch', fetchMock)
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

  async function mountWithIntl(locale: EnabledAdminLocale, node: ReactNode) {
    activeLocale = locale
    const providerProps = { locale, messages: MESSAGES[locale], timeZone: 'UTC', children: node }
    await act(async () => {
      root.render(h(NextIntlClientProvider, providerProps))
    })
    await flushMicrotasks()
  }

  it('1. 独占目录文件齐全、纯模型零客户端指令、Tokens v2 零硬编码色值、双语 100% 递归对称且零内部编号泄露', () => {
    const requiredFiles = [
      'page.tsx',
      'loading.tsx',
      'error.tsx',
      'contacts-directory-model.ts',
      'contact-privacy-dialog.tsx',
      'contact-handoff-dialog.tsx',
      'contacts-directory-workbench.tsx',
      'messages.zh-CN.json',
      'messages.en.json',
    ]
    for (const file of requiredFiles) {
      expect(existsSync(join(DIRECTORY_DIR, file)), `缺少文件 ${file}`).toBe(true)
    }

    const modelSrc = readFileSync(join(DIRECTORY_DIR, 'contacts-directory-model.ts'), 'utf8')
    expect(modelSrc).not.toMatch(/['"]use client['"]/)

    const errorSrc = readFileSync(join(DIRECTORY_DIR, 'error.tsx'), 'utf8').trimStart()
    expect(errorSrc).toMatch(/^['"]use client['"]/)

    const forbiddenSpecRe =
      /\b(?:UI-DK-\d+|D03|D25|RD02|RD08|RD09|RD25|OX01|A3-\d+|B2-\d+|C9-\d+|L09|L12|O11|I1)\b|·\s*R3\b|[（(]R3[）)]|R3\s*接入|不展示写死假数|本地预览模拟|就绪（模拟）|本地接管演练|本地草稿演练|绝不展示虚构成功率|原型演示/

    const allFiles = collectSourceFiles(DIRECTORY_DIR)
    for (const abs of allFiles) {
      const src = readFileSync(abs, 'utf8')
      const rel = abs.slice(DIRECTORY_DIR.length + 1)
      expect(src, `${rel} 严禁硬编码 hex 色值`).not.toMatch(/#[0-9a-fA-F]{3,8}\b/)
      expect(src, `${rel} 严禁 rgb/hsl 色值函数`).not.toMatch(/\b(?:rgb|rgba|hsl|hsla)\s*\(/)
      expect(src, `${rel} 严禁 100vw 视口溢出写法`).not.toContain('100vw')
      expect(src, `${rel} 严禁任意像素字号`).not.toMatch(/\btext-\[[0-9.]+(?:px|rem|em)\]/)
      expect(src, `${rel} 严禁冗余 role="dialog"`).not.toContain('role="dialog"')
      expect(src, `${rel} 严禁冗余 aria-modal`).not.toContain('aria-modal')
      expect(src, `${rel} 严禁内部规格代号或调试自证口吻`).not.toMatch(forbiddenSpecRe)
    }

    const zhFlat = flattenStrings(JSON.parse(readFileSync(join(DIRECTORY_DIR, 'messages.zh-CN.json'), 'utf8')))
    const enFlat = flattenStrings(JSON.parse(readFileSync(join(DIRECTORY_DIR, 'messages.en.json'), 'utf8')))
    expect(Object.keys(zhFlat).sort()).toEqual(Object.keys(enFlat).sort())

    for (const [k, v] of Object.entries(enFlat)) {
      expect(v.trim(), `en 空文案: ${k}`).not.toBe('')
      expect(v, `en 残留中文字符: ${k}`).not.toMatch(/[\u4e00-\u9fff]/)
    }
  })

  it('2. 纯领域模型：URL 参数构建、UUID 全量脱敏、6 位验证码校验与 CSV 公式注入转义准确无误', async () => {
    const model = await importDirectoryModule<ContactsDirectoryModelModule>('contacts-directory-model.ts')

    const listUrl = model.CRM_DIRECTORY_ENDPOINTS.listContacts({
      page: 2,
      pageSize: 15,
      company: 'Harbor Lighting',
      country: 'DE',
      source: 'trade_show',
      handoffFrom: MEMBER_LIN_ID,
    })
    expect(listUrl).toContain('/api/crm/contacts?')
    expect(listUrl).toContain('page=2')
    expect(listUrl).toContain('pageSize=15')
    expect(listUrl).toContain('company=Harbor+Lighting')
    expect(listUrl).toContain('country=DE')
    expect(listUrl).toContain('source=trade_show')
    expect(listUrl).toContain(`handoffFrom=${encodeURIComponent(MEMBER_LIN_ID)}`)

    expect(model.CRM_DIRECTORY_ENDPOINTS.privacyRequest(CONTACT_1_ID)).toBe(`/api/crm/contacts/${CONTACT_1_ID}/privacy-requests`)
    expect(model.CRM_DIRECTORY_ENDPOINTS.handoffRequest(CONTACT_1_ID)).toBe(`/api/crm/contacts/${CONTACT_1_ID}/handoff`)
    expect(model.CRM_DIRECTORY_ENDPOINTS.importFailures(IMPORT_JOB_ID, 3, 10)).toBe(`/api/crm/contacts/import/${IMPORT_JOB_ID}/failures?page=3&pageSize=10`)

    const shortRef = model.toShortCrmRef(CONTACT_1_ID, 'CUS')
    expect(shortRef).toMatch(/^CUS-[0-9A-F]{8}$/)
    expect(model.containsRawUuid(shortRef)).toBe(false)
    expect(model.containsRawUuid(model.redactRawUuids(`contact=${CONTACT_1_ID}, deal=${DEAL_1_ID}`, 'CUS'))).toBe(false)

    expect(model.isValidSixDigitCode('842910')).toBe(true)
    expect(model.isValidSixDigitCode('000000')).toBe(true)
    expect(model.isValidSixDigitCode('')).toBe(false)
    expect(model.isValidSixDigitCode('12345')).toBe(false)
    expect(model.isValidSixDigitCode('1234567')).toBe(false)
    expect(model.isValidSixDigitCode('12ab56')).toBe(false)
    expect(model.isValidSixDigitCode('12 456')).toBe(false)

    const csv = model.buildImportFailuresCsv([
      {
        rowNumber: 4,
        contactName: '=CMD|" /C calc"!A0',
        email: '+attacker@example.com',
        field: '-phone',
        reason: ` @SUM(1+1) duplicate id ${CONTACT_1_ID}`,
      },
    ])
    expect(csv).toContain('rowNumber,contactName,email,field,reason')
    expect(csv).toContain(`"'=CMD|"" /C calc""!A0"`)
    expect(csv).toContain(`'+attacker@example.com`)
    expect(csv).toContain(`'-phone`)
    expect(csv).toContain(`' @SUM(1+1)`)
    expect(model.containsRawUuid(csv)).toBe(false)
  })

  it('3. 客户名录分页检索与按公司/国家/来源筛选：渲染行数严格等于接口返回条数且支持翻页', async () => {
    const { ContactsDirectoryWorkbench } = await importDirectoryModule<ContactsDirectoryWorkbenchModule>('contacts-directory-workbench.tsx')

    fetchMock.mockImplementation(async (input: RequestInfo | URL) => {
      const url = String(input)
      if (url.includes('company=Harbor') && url.includes('country=DE') && url.includes('source=trade_show')) {
        return jsonResponse(200, {
          items: [SAMPLE_CONTACTS_PAGE_1[0]],
          page: 1,
          pageSize: 2,
          total: 1,
          teamMembers: SAMPLE_TEAM_MEMBERS,
        })
      }
      if (url.includes('page=2')) {
        return jsonResponse(200, {
          items: [SAMPLE_CONTACTS_PAGE_1[2]],
          page: 2,
          pageSize: 2,
          total: 3,
          teamMembers: SAMPLE_TEAM_MEMBERS,
        })
      }
      return jsonResponse(200, {
        items: SAMPLE_CONTACTS_PAGE_1.slice(0, 2),
        page: 1,
        pageSize: 2,
        total: 3,
        teamMembers: SAMPLE_TEAM_MEMBERS,
      })
    })

    await mountWithIntl('zh-CN', h(ContactsDirectoryWorkbench, { locale: 'zh-CN', activeTenantId: TENANT_A_ID, pageSize: 2 }))

    const table = host.querySelector('table[data-contacts-table="true"]')
    expect(table).not.toBeNull()
    expect(table?.querySelector('caption')).not.toBeNull()
    expect(table?.querySelectorAll('thead th[scope="col"]').length).toBeGreaterThanOrEqual(5)

    const initialRows = host.querySelectorAll('tbody tr[data-contact-row="true"]')
    const initialCards = host.querySelectorAll('[data-contact-card="true"]')
    expect(initialRows.length).toBe(2)
    expect(initialCards.length).toBe(2)
    expect(host.textContent).not.toMatch(RAW_UUID_RE)

    // 翻到第 2 页 -> 严格渲染 1 行
    const nextBtn = host.querySelector<HTMLButtonElement>('button[data-pagination="next"]')
    expect(nextBtn).not.toBeNull()
    await act(async () => nextBtn?.click())
    await flushMicrotasks()

    expect(host.querySelectorAll('tbody tr[data-contact-row="true"]').length).toBe(1)
    expect(host.textContent).toContain('Solis Industrial Co')

    // 按公司 + 国家 + 来源联合筛选
    const companyInput = host.querySelector<HTMLInputElement>('input[name="company"]')
    const countryInput = host.querySelector<HTMLInputElement | HTMLSelectElement>('[name="country"]')
    const sourceInput = host.querySelector<HTMLInputElement | HTMLSelectElement>('[name="source"]')
    expect(companyInput).not.toBeNull()
    expect(countryInput).not.toBeNull()
    expect(sourceInput).not.toBeNull()

    await act(async () => {
      if (companyInput) setFormControlValue(companyInput, 'Harbor')
      if (countryInput) setFormControlValue(countryInput, 'DE')
      if (sourceInput) setFormControlValue(sourceInput, 'trade_show')
    })

    const searchForm = host.querySelector<HTMLFormElement>('form[data-contacts-filter-form="true"]')
    await act(async () => {
      searchForm?.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
    })
    await flushMicrotasks()

    expect(host.querySelectorAll('tbody tr[data-contact-row="true"]').length).toBe(1)
    expect(host.textContent).toContain('Harbor Lighting GmbH')
    expect(host.textContent).not.toContain('Solis Industrial Co')
  })

  it('4. 404/501/503 诚实降级绝不伪造 0 条或示例客户，500 故障支持一键重试恢复', async () => {
    const { ContactsDirectoryWorkbench } = await importDirectoryModule<ContactsDirectoryWorkbenchModule>('contacts-directory-workbench.tsx')

    fetchMock.mockResolvedValueOnce(jsonResponse(503, { code: 'service_unavailable' }))
    await mountWithIntl('zh-CN', h(ContactsDirectoryWorkbench, { locale: 'zh-CN', activeTenantId: TENANT_A_ID }))

    expect(host.querySelector('[data-directory-state="unavailable"]')).not.toBeNull()
    expect(host.querySelector('[data-directory-state="empty"]')).toBeNull()
    expect(host.querySelectorAll('tbody tr[data-contact-row="true"]').length).toBe(0)

    // 测试 500 错误 -> 点击重试 -> 200 恢复
    await act(async () => root.unmount())
    root = createRoot(host)

    fetchMock
      .mockResolvedValueOnce(jsonResponse(500, { code: 'internal_error' }))
      .mockResolvedValueOnce(jsonResponse(200, { items: [SAMPLE_CONTACTS_PAGE_1[0]], page: 1, pageSize: 20, total: 1 }))

    await mountWithIntl('zh-CN', h(ContactsDirectoryWorkbench, { locale: 'zh-CN', activeTenantId: TENANT_A_ID }))
    expect(host.querySelector('[data-directory-state="error"]')).not.toBeNull()

    const retryBtn = host.querySelector<HTMLButtonElement>('button[data-action="retry-contacts"]')
    expect(retryBtn?.className).toContain('min-h-11')
    await act(async () => retryBtn?.click())
    await flushMicrotasks()

    expect(host.querySelectorAll('tbody tr[data-contact-row="true"]').length).toBe(1)
    expect(host.textContent).toContain('Harbor Lighting GmbH')
  })

  it('5. 硬性验收规则 1：切换 activeTenantId 时立即清空上一租户列表与详情抽屉残留并重新拉取新租户数据', async () => {
    const { ContactsDirectoryWorkbench } = await importDirectoryModule<ContactsDirectoryWorkbenchModule>('contacts-directory-workbench.tsx')

    let resolveTenantB: ((res: Response) => void) | undefined
    const tenantBPromise = new Promise<Response>((resolve) => {
      resolveTenantB = resolve
    })

    fetchMock.mockImplementation((input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      const headers = new Headers(init?.headers)
      const tenantHeader = headers.get('x-tenant-id')
      if (url.includes(`/api/crm/contacts/${CONTACT_1_ID}`)) {
        return Promise.resolve(jsonResponse(200, SAMPLE_CONTACT_1_DETAIL))
      }
      if (tenantHeader === TENANT_B_ID) {
        return tenantBPromise
      }
      return Promise.resolve(
        jsonResponse(200, {
          items: [SAMPLE_CONTACTS_PAGE_1[0]],
          page: 1,
          pageSize: 20,
          total: 1,
          teamMembers: SAMPLE_TEAM_MEMBERS,
        }),
      )
    })

    await mountWithIntl('zh-CN', h(ContactsDirectoryWorkbench, { locale: 'zh-CN', activeTenantId: TENANT_A_ID }))
    expect(host.textContent).toContain('Harbor Lighting GmbH')

    // 打开租户 A 的客户详情抽屉
    const openDetailBtn = host.querySelector<HTMLButtonElement>('button[data-action="open-contact-detail"]')
    await act(async () => openDetailBtn?.click())
    await flushMicrotasks()
    expect(host.querySelector('[data-testid="contact-detail-drawer"]')).not.toBeNull()
    expect(host.textContent).toContain('IP66 High-Bay LED Luminaire 500pcs Inquiry')

    // 切换到租户 B（此时租户 B 请求尚未返回）
    await mountWithIntl('zh-CN', h(ContactsDirectoryWorkbench, { locale: 'zh-CN', activeTenantId: TENANT_B_ID }))

    // 旧租户列表与详情抽屉必须已立即清空，零旧租户残留
    expect(host.querySelectorAll('tbody tr[data-contact-row="true"]').length).toBe(0)
    expect(host.querySelector('[data-testid="contact-detail-drawer"]')).toBeNull()
    expect(host.textContent).not.toContain('Harbor Lighting GmbH')
    expect(host.textContent).not.toContain('IP66 High-Bay LED Luminaire 500pcs Inquiry')

    // 完成租户 B 响应，展示新租户客户
    await act(async () => {
      resolveTenantB?.(
        jsonResponse(200, {
          items: [
            {
              id: CONTACT_B1_ID,
              company: 'Pacific Timber Logistics Pty',
              contactName: 'Liam Carter',
              email: 'liam@pacific-timber.example',
              country: 'AU',
              source: 'partner',
              ownerName: 'Olivia Grant',
              stage: 'qualified',
            },
          ],
          page: 1,
          pageSize: 20,
          total: 1,
        }),
      )
    })
    await flushMicrotasks()

    expect(host.querySelectorAll('tbody tr[data-contact-row="true"]').length).toBe(1)
    expect(host.textContent).toContain('Pacific Timber Logistics Pty')
    expect(host.textContent).not.toContain('Harbor Lighting GmbH')
  })

  it('6. 客户详情抽屉：完整展示基本资料、脱敏短 ID 及关联询盘、报价与商机时间线', async () => {
    const { ContactsDirectoryWorkbench } = await importDirectoryModule<ContactsDirectoryWorkbenchModule>('contacts-directory-workbench.tsx')

    fetchMock.mockImplementation(async (input: RequestInfo | URL) => {
      const url = String(input)
      if (url.includes(`/api/crm/contacts/${CONTACT_1_ID}`)) {
        return jsonResponse(200, SAMPLE_CONTACT_1_DETAIL)
      }
      return jsonResponse(200, {
        items: [SAMPLE_CONTACTS_PAGE_1[0]],
        page: 1,
        pageSize: 20,
        total: 1,
        teamMembers: SAMPLE_TEAM_MEMBERS,
      })
    })

    await mountWithIntl('zh-CN', h(ContactsDirectoryWorkbench, { locale: 'zh-CN', activeTenantId: TENANT_A_ID }))

    const detailTrigger = host.querySelector<HTMLButtonElement>('button[data-action="open-contact-detail"]')
    await act(async () => detailTrigger?.click())
    await flushMicrotasks()

    const drawer = host.querySelector<HTMLElement>('[data-testid="contact-detail-drawer"]')
    expect(drawer).not.toBeNull()
    const drawerText = drawer?.textContent ?? ''

    expect(drawerText).toContain('Harbor Lighting GmbH')
    expect(drawerText).toContain('Klaus Weber')
    expect(drawerText).toContain('klaus.weber@harbor-lighting.example')
    expect(drawerText).toMatch(/CUS-[0-9A-F]{8}/)
    expect(drawerText).toContain('IP66 High-Bay LED Luminaire 500pcs Inquiry')
    expect(drawerText).toContain('QT-2026-1208')
    expect(drawerText).toContain('2027 Q1 Warehouse Retrofit Supply')
    expect(drawer?.querySelectorAll('[data-timeline-kind]').length).toBe(3)
    expect(drawerText).not.toMatch(RAW_UUID_RE)
  })

  it('7. 硬性验收规则 2：隐私删除缺 6 位二次验证严格阻断（0 写请求），原生 <dialog> 核验通过后四态闭环且失败可重试', async () => {
    const { ContactsDirectoryWorkbench } = await importDirectoryModule<ContactsDirectoryWorkbenchModule>('contacts-directory-workbench.tsx')

    let privacyPostAttempts = 0
    fetchMock.mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      if (url.endsWith(`/api/crm/contacts/${CONTACT_1_ID}/privacy-requests`) && init?.method === 'POST') {
        privacyPostAttempts += 1
        const body = JSON.parse(String(init.body ?? '{}')) as { action?: PrivacyActionKind; verificationCode?: string }
        if (privacyPostAttempts === 1) {
          return jsonResponse(500, { code: 'temporary_failure' })
        }
        return jsonResponse(200, {
          receiptId: RECEIPT_1_ID,
          action: body.action,
          status: 'SUBMITTED',
          requestedAtIso: '2026-12-17T12:15:00.000Z',
        })
      }
      if (url.includes(`/api/crm/contacts/${CONTACT_1_ID}`)) {
        return jsonResponse(200, SAMPLE_CONTACT_1_DETAIL)
      }
      return jsonResponse(200, {
        items: [SAMPLE_CONTACTS_PAGE_1[0]],
        page: 1,
        pageSize: 20,
        total: 1,
        teamMembers: SAMPLE_TEAM_MEMBERS,
      })
    })

    await mountWithIntl('zh-CN', h(ContactsDirectoryWorkbench, { locale: 'zh-CN', activeTenantId: TENANT_A_ID }))

    await act(async () => {
      host.querySelector<HTMLButtonElement>('button[data-action="open-contact-detail"]')?.click()
    })
    await flushMicrotasks()

    await act(async () => {
      host.querySelector<HTMLButtonElement>('button[data-action="open-privacy-erase"]')?.click()
    })
    await flushMicrotasks()

    const dialog = host.querySelector<HTMLDialogElement>('dialog[data-dialog-kind="contact-privacy"]')
    expect(dialog).not.toBeNull()
    expect(dialog?.open).toBe(true)
    expect(dialog?.getAttribute('aria-labelledby')).toBeTruthy()
    expect(dialog?.getAttribute('role')).toBeNull()
    expect(dialog?.getAttribute('aria-modal')).toBeNull()
    expect(dialog?.getAttribute('data-privacy-step')).toBe('confirm')

    // 第一态 confirm -> 进入第二态 step_up（0 写请求）
    await act(async () => {
      dialog?.querySelector<HTMLButtonElement>('button[data-privacy-next="step-up"]')?.click()
    })
    expect(dialog?.getAttribute('data-privacy-step')).toBe('step_up')
    expect(privacyPostAttempts).toBe(0)

    const codeInput = dialog?.querySelector<HTMLInputElement>('input[name="verificationCode"]') ?? null
    const submitBtn = dialog?.querySelector<HTMLButtonElement>('button[data-privacy-submit="true"]') ?? null
    const form = dialog?.querySelector<HTMLFormElement>('form') ?? null
    expect(codeInput).not.toBeNull()
    expect(submitBtn).not.toBeNull()
    expect(submitBtn?.disabled).toBe(true)

    // 未填验证码强行提交表单 -> 拦截且 0 请求
    await act(async () => {
      form?.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
    })
    expect(privacyPostAttempts).toBe(0)
    expect(dialog?.querySelector('[role="alert"]')).not.toBeNull()

    // 输入非法验证码（5 位、含字母）-> 按钮保持禁用且强行提交仍为 0 请求
    for (const invalidCode of ['12345', '12ab56']) {
      await act(async () => {
        if (codeInput) setFormControlValue(codeInput, invalidCode)
      })
      expect(submitBtn?.disabled).toBe(true)
      await act(async () => {
        form?.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
      })
      expect(privacyPostAttempts).toBe(0)
    }

    // 输入合法 6 位动态码 -> 首次请求模拟 500 失败 -> 保留状态并提示错误可重试
    await act(async () => {
      if (codeInput) setFormControlValue(codeInput, '618204')
    })
    expect(submitBtn?.disabled).toBe(false)

    await act(async () => {
      submitBtn?.click()
    })
    await flushMicrotasks()

    expect(privacyPostAttempts).toBe(1)
    expect(dialog?.getAttribute('data-privacy-step')).toBe('step_up')
    expect(dialog?.querySelector('[role="alert"]')).not.toBeNull()

    // 点击重试 -> 第 2 次 POST 成功 -> 进入 receipt 第四态并展示脱敏回执号
    await act(async () => {
      dialog?.querySelector<HTMLButtonElement>('button[data-privacy-submit="true"]')?.click()
    })
    await flushMicrotasks()

    expect(privacyPostAttempts).toBe(2)
    expect(dialog?.getAttribute('data-privacy-step')).toBe('receipt')
    expect(dialog?.textContent).toMatch(/RCP-[0-9A-F]{8}/)
    expect(dialog?.textContent).not.toMatch(RAW_UUID_RE)
  })

  it('8. 隐私导出四态闭环：经 6 位二次验证提交 action=export 并展示导出回执', async () => {
    const { ContactsDirectoryWorkbench } = await importDirectoryModule<ContactsDirectoryWorkbenchModule>('contacts-directory-workbench.tsx')

    let capturedAction: string | undefined
    fetchMock.mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      if (url.endsWith(`/api/crm/contacts/${CONTACT_1_ID}/privacy-requests`) && init?.method === 'POST') {
        const parsed = JSON.parse(String(init.body ?? '{}')) as { action?: string }
        capturedAction = parsed.action
        return jsonResponse(200, {
          receiptId: RECEIPT_1_ID,
          action: 'export',
          status: 'READY',
          requestedAtIso: '2026-12-17T12:20:00.000Z',
          byteLength: 2048,
        })
      }
      if (url.includes(`/api/crm/contacts/${CONTACT_1_ID}`)) {
        return jsonResponse(200, SAMPLE_CONTACT_1_DETAIL)
      }
      return jsonResponse(200, {
        items: [SAMPLE_CONTACTS_PAGE_1[0]],
        page: 1,
        pageSize: 20,
        total: 1,
      })
    })

    await mountWithIntl('zh-CN', h(ContactsDirectoryWorkbench, { locale: 'zh-CN', activeTenantId: TENANT_A_ID }))
    await act(async () => host.querySelector<HTMLButtonElement>('button[data-action="open-contact-detail"]')?.click())
    await flushMicrotasks()

    await act(async () => host.querySelector<HTMLButtonElement>('button[data-action="open-privacy-export"]')?.click())
    await flushMicrotasks()

    const dialog = host.querySelector<HTMLDialogElement>('dialog[data-dialog-kind="contact-privacy"]')
    await act(async () => dialog?.querySelector<HTMLButtonElement>('button[data-privacy-next="step-up"]')?.click())

    const codeInput = dialog?.querySelector<HTMLInputElement>('input[name="verificationCode"]')
    await act(async () => {
      if (codeInput) setFormControlValue(codeInput, '903417')
    })
    await act(async () => dialog?.querySelector<HTMLButtonElement>('button[data-privacy-submit="true"]')?.click())
    await flushMicrotasks()

    expect(capturedAction).toBe('export')
    expect(dialog?.getAttribute('data-privacy-step')).toBe('receipt')
    expect(dialog?.textContent).toMatch(/RCP-[0-9A-F]{8}/)
  })

  it('9. 导入失败行面板：分页对接 GET .../failures 并支持防公式注入 CSV 下载', async () => {
    const { ContactsDirectoryWorkbench } = await importDirectoryModule<ContactsDirectoryWorkbenchModule>('contacts-directory-workbench.tsx')

    let downloadedCsv = ''
    let downloadedName = ''

    fetchMock.mockImplementation(async (input: RequestInfo | URL) => {
      const url = String(input)
      if (url.includes(`/api/crm/contacts/import/${IMPORT_JOB_ID}/failures`)) {
        if (url.includes('page=2')) {
          return jsonResponse(200, {
            jobId: IMPORT_JOB_ID,
            page: 2,
            pageSize: 2,
            total: 3,
            items: [
              {
                rowNumber: 19,
                contactName: '@malicious_handle',
                email: '-bad@domain',
                field: 'email',
                reason: 'Invalid domain format',
              },
            ],
          })
        }
        return jsonResponse(200, {
          jobId: IMPORT_JOB_ID,
          page: 1,
          pageSize: 2,
          total: 3,
          items: [
            {
              rowNumber: 5,
              contactName: '=HYPERLINK("http://evil.example")',
              email: 'missing-at.example.com',
              field: 'email',
              reason: 'Missing @ symbol',
            },
            {
              rowNumber: 12,
              contactName: '+86-Sales',
              email: 'dup@harbor.example',
              field: 'email',
              reason: `Duplicate contact ${CONTACT_1_ID}`,
            },
          ],
        })
      }
      return jsonResponse(200, { items: [SAMPLE_CONTACTS_PAGE_1[0]], page: 1, pageSize: 20, total: 1 })
    })

    await mountWithIntl(
      'zh-CN',
      h(ContactsDirectoryWorkbench, {
        locale: 'zh-CN',
        activeTenantId: TENANT_A_ID,
        initialImportJobId: IMPORT_JOB_ID,
        failurePageSize: 2,
        onCsvDownload: (csvText, filename) => {
          downloadedCsv = csvText
          downloadedName = filename
        },
      }),
    )

    const failureSection = host.querySelector<HTMLElement>('[data-section="import-failures"]')
    expect(failureSection).not.toBeNull()
    expect(failureSection?.querySelectorAll('[data-failure-row="true"]').length).toBe(2)
    expect(failureSection?.textContent).not.toMatch(RAW_UUID_RE)

    // 下载第 1 页失败行 CSV 并校验公式注入转义
    const downloadBtn = failureSection?.querySelector<HTMLButtonElement>('button[data-action="download-failures-csv"]')
    expect(downloadBtn?.className).toContain('min-h-11')
    await act(async () => downloadBtn?.click())

    expect(downloadedName).toMatch(/\.csv$/)
    expect(downloadedCsv).toContain(`"'=HYPERLINK(""http://evil.example"")"`)
    expect(downloadedCsv).toContain(`'+86-Sales`)
    expect(downloadedCsv).not.toMatch(RAW_UUID_RE)

    // 翻至失败行第 2 页
    const nextFailuresBtn = failureSection?.querySelector<HTMLButtonElement>('button[data-failures-pagination="next"]')
    await act(async () => nextFailuresBtn?.click())
    await flushMicrotasks()

    expect(failureSection?.querySelectorAll('[data-failure-row="true"]').length).toBe(1)
    expect(failureSection?.textContent).toContain('Invalid domain format')
  })

  it('10. 跟进移交原生 <dialog> 提交回执与按 handoffFrom 筛选接手后的待办跟进清单', async () => {
    const { ContactsDirectoryWorkbench } = await importDirectoryModule<ContactsDirectoryWorkbenchModule>('contacts-directory-workbench.tsx')

    let handoffPosts = 0
    const requestedListUrls: string[] = []

    fetchMock.mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      if (url.endsWith(`/api/crm/contacts/${CONTACT_1_ID}/handoff`) && init?.method === 'POST') {
        handoffPosts += 1
        const payload = JSON.parse(String(init.body ?? '{}')) as { toMemberId: string; note: string }
        return jsonResponse(200, {
          handoffId: HANDOFF_1_ID,
          contactId: CONTACT_1_ID,
          fromMemberId: MEMBER_LIN_ID,
          fromMemberName: 'Lin Wei',
          toMemberId: payload.toMemberId,
          toMemberName: 'Sarah Chen',
          note: payload.note,
          handedOffAtIso: '2026-12-17T13:00:00.000Z',
        })
      }
      if (url.startsWith('/api/crm/contacts')) {
        requestedListUrls.push(url)
        if (url.includes(`handoffFrom=${encodeURIComponent(MEMBER_LIN_ID)}`)) {
          return jsonResponse(200, {
            items: [SAMPLE_CONTACTS_PAGE_1[1]],
            page: 1,
            pageSize: 20,
            total: 1,
            teamMembers: SAMPLE_TEAM_MEMBERS,
          })
        }
        return jsonResponse(200, {
          items: SAMPLE_CONTACTS_PAGE_1,
          page: 1,
          pageSize: 20,
          total: 3,
          teamMembers: SAMPLE_TEAM_MEMBERS,
        })
      }
      return jsonResponse(404, {})
    })

    await mountWithIntl('zh-CN', h(ContactsDirectoryWorkbench, { locale: 'zh-CN', activeTenantId: TENANT_A_ID }))

    const handoffBtn = host.querySelector<HTMLButtonElement>('button[data-action="open-handoff"]')
    await act(async () => handoffBtn?.click())
    await flushMicrotasks()

    const dialog = host.querySelector<HTMLDialogElement>('dialog[data-dialog-kind="contact-handoff"]')
    expect(dialog).not.toBeNull()
    expect(dialog?.open).toBe(true)
    expect(dialog?.getAttribute('aria-labelledby')).toBeTruthy()
    expect(dialog?.getAttribute('role')).toBeNull()
    expect(dialog?.getAttribute('aria-modal')).toBeNull()

    // 未填写说明时拦截（0 写请求）
    const handoffForm = dialog?.querySelector<HTMLFormElement>('form')
    await act(async () => {
      handoffForm?.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
    })
    expect(handoffPosts).toBe(0)

    const assigneeSelect = dialog?.querySelector<HTMLSelectElement>('select[name="toMemberId"]')
    const noteTextarea = dialog?.querySelector<HTMLTextAreaElement>('textarea[name="note"]')
    await act(async () => {
      if (assigneeSelect) setFormControlValue(assigneeSelect, MEMBER_SARAH_ID)
      if (noteTextarea) setFormControlValue(noteTextarea, '客户下周确认样品参数，请跟进正式 PI')
    })

    await act(async () => {
      dialog?.querySelector<HTMLButtonElement>('button[data-handoff-submit="true"]')?.click()
    })
    await flushMicrotasks()

    expect(handoffPosts).toBe(1)
    const receipt = host.querySelector<HTMLElement>('[data-handoff-receipt="true"]')
    expect(receipt).not.toBeNull()
    expect(receipt?.textContent).toMatch(/HND-[0-9A-F]{8}/)
    expect(receipt?.textContent).toContain('Sarah Chen')
    expect(receipt?.textContent).not.toMatch(RAW_UUID_RE)

    // 按 handoffFrom 筛选接手后的待办跟进清单
    const handoffFromSelect = host.querySelector<HTMLSelectElement | HTMLInputElement>('[name="handoffFrom"]')
    expect(handoffFromSelect).not.toBeNull()
    await act(async () => {
      if (handoffFromSelect) setFormControlValue(handoffFromSelect, MEMBER_LIN_ID)
    })
    await act(async () => {
      host.querySelector<HTMLFormElement>('form[data-contacts-filter-form="true"]')?.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
    })
    await flushMicrotasks()

    expect(requestedListUrls.some((u) => u.includes(`handoffFrom=${encodeURIComponent(MEMBER_LIN_ID)}`))).toBe(true)
    expect(host.querySelectorAll('tbody tr[data-contact-row="true"]').length).toBe(1)
    expect(host.textContent).toContain('Nordic Marine Supply AS')
  })

  it('11. 403 只读角色门禁隐藏删除/移交写操作按钮，英文全链路零中文且全部交互控件具备 min-h-11', async () => {
    const { ContactsDirectoryWorkbench } = await importDirectoryModule<ContactsDirectoryWorkbenchModule>('contacts-directory-workbench.tsx')

    fetchMock.mockImplementation(async (input: RequestInfo | URL) => {
      const url = String(input)
      if (url.includes(`/api/crm/contacts/${CONTACT_1_ID}`)) {
        return jsonResponse(200, SAMPLE_CONTACT_1_DETAIL)
      }
      return jsonResponse(200, {
        items: [SAMPLE_CONTACTS_PAGE_1[0]],
        page: 1,
        pageSize: 20,
        total: 1,
        actorRole: 'viewer',
        readOnly: true,
        teamMembers: SAMPLE_TEAM_MEMBERS,
      })
    })

    await mountWithIntl('en', h(ContactsDirectoryWorkbench, { locale: 'en', activeTenantId: TENANT_A_ID, actorRole: 'viewer' }))

    expect(host.querySelector('[data-readonly-notice="true"]')).not.toBeNull()
    expect(host.querySelector('button[data-action="open-handoff"]')).toBeNull()
    expect(host.querySelector('button[data-action="open-privacy-erase"]')).toBeNull()

    await act(async () => {
      host.querySelector<HTMLButtonElement>('button[data-action="open-contact-detail"]')?.click()
    })
    await flushMicrotasks()

    expect(host.querySelector('[data-testid="contact-detail-drawer"]')).not.toBeNull()
    expect(host.querySelector('button[data-action="open-privacy-erase"]')).toBeNull()
    expect(host.querySelector('button[data-action="open-handoff"]')).toBeNull()

    // 英文视图零中文残留
    expect(host.textContent ?? '').not.toMatch(/[\u4e00-\u9fff]/)

    // 所有交互控件均满足 >=44px（min-h-11）
    const controls = host.querySelectorAll<HTMLElement>('button, input, select, textarea')
    expect(controls.length).toBeGreaterThan(4)
    for (const ctrl of controls) {
      expect(ctrl.className, `控件缺少 min-h-11: ${ctrl.tagName} ${ctrl.getAttribute('name') ?? ctrl.textContent}`).toContain('min-h-11')
    }

    // 额外校验接口直接返回 HTTP 403 时的权限说明与零写操作按钮
    await act(async () => root.unmount())
    root = createRoot(host)
    fetchMock.mockResolvedValueOnce(jsonResponse(403, { code: 'forbidden' }))
    await mountWithIntl('en', h(ContactsDirectoryWorkbench, { locale: 'en', activeTenantId: TENANT_A_ID }))
    expect(host.querySelector('[data-readonly-notice="true"]')).not.toBeNull()
    expect(host.querySelector('button[data-action="open-privacy-erase"]')).toBeNull()
    expect(host.querySelector('button[data-action="open-handoff"]')).toBeNull()
    expect(host.textContent ?? '').not.toMatch(/[\u4e00-\u9fff]/)
  })

  it('12. RSC page.tsx / loading.tsx / error.tsx 路由级鉴权、骨架屏与错误边界脱敏守护', async () => {
    const pageMod = await importDirectoryModule<ContactsDirectoryPageModule>('page.tsx')
    const loadingMod = await importDirectoryModule<{ default: () => Promise<ReactElement> }>('loading.tsx')
    const errorMod = await importDirectoryModule<{ default: ComponentType<RouteErrorBoundaryProps> }>('error.tsx')

    // page.tsx 正常会话调用 requireSession 并挂载 AppShell
    const pageEl = await pageMod.default({ searchParams: Promise.resolve({}) })
    expect(requireSessionMock).toHaveBeenCalledTimes(1)
    expect(pageEl.props.current).toBe('/customers')

    // 未开通本地演示会话渲染 LocalDemoNotice
    isUnprovisionedLocalDemoSessionMock.mockResolvedValueOnce(true)
    const demoPageEl = await pageMod.default({ searchParams: Promise.resolve({}) })
    await mountWithIntl('zh-CN', demoPageEl.props.children)
    expect(host.querySelector('a[href="/onboarding"]')).not.toBeNull()

    // loading.tsx 具备 aria-busy="true" 与 motion-reduce:animate-none 且不重复渲染 <main>
    const loadingEl = await loadingMod.default()
    await mountWithIntl('en', loadingEl)
    const loadingSection = host.querySelector('[data-route-state="loading"]')
    expect(loadingSection?.getAttribute('aria-busy')).toBe('true')
    expect(host.querySelector('main')).toBeNull()
    expect(host.innerHTML).toContain('motion-reduce:animate-none')
    expect(host.textContent ?? '').not.toMatch(/[\u4e00-\u9fff]/)

    // error.tsx 具备 role="alert"、min-h-11 重试调用 reset() 且绝不泄露堆栈/凭据/UUID
    const reset = vi.fn()
    const leakyError = Object.assign(new Error(`FATAL postgres://crm_admin:secret@db.internal/crm contact=${CONTACT_1_ID}`), {
      digest: CONTACT_1_ID,
      stack: 'Error: secret-crm-stack\n    at /srv/crm/query.ts:19:3',
    })
    await mountWithIntl('en', h(errorMod.default, { error: leakyError, reset }))
    expect(host.querySelector('[data-route-state="error"]')).not.toBeNull()
    expect(host.querySelector('[role="alert"]')).not.toBeNull()
    expect(host.querySelector('main')).toBeNull()
    expect(host.textContent).not.toContain('postgres://')
    expect(host.textContent).not.toContain('secret-crm-stack')
    expect(host.textContent).not.toMatch(RAW_UUID_RE)

    const retryBtn = host.querySelector<HTMLButtonElement>('button[data-route-action="retry"]')
    expect(retryBtn?.className).toContain('min-h-11')
    await act(async () => retryBtn?.click())
    expect(reset).toHaveBeenCalledTimes(1)
  })
})
