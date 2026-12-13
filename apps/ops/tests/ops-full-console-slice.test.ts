// @vitest-environment happy-dom
// OPS-FULL-CONSOLE-SLICE 独立验收测试（Figma 2:6 · 05 平台运营台 12 屏真实业务切片）。
// 覆盖全部 12 个路由的双语业务切片渲染、零伪造数据、原生 <dialog>/语义表格/无障碍筛选交互，
// 并确认默认路由进入业务工作台的同时 ?state=loading|empty|error 仍严格由 OpsTriStatePanel 响应。
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { act, createElement as h, StrictMode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import SectionPage from '@/app/[section]/page'
import Home from '@/app/page'
import { OPS_NAV, type OpsSectionSlug } from '@/components/ops-nav'
import { parseExplicitOpsViewState, parseOpsViewState } from '@/components/ops-view-state'
import { OpsConsoleWorkbench } from '@/components/ops-workbench'

const here = dirname(fileURLToPath(import.meta.url))

const { refresh } = vi.hoisted(() => ({ refresh: vi.fn() }))
vi.mock('next/navigation', () => ({
  useRouter: () => ({ refresh, push: vi.fn(), replace: vi.fn(), back: vi.fn(), forward: vi.fn(), prefetch: vi.fn() }),
  notFound: () => {
    throw new Error('Unexpected missing route')
  },
}))
vi.mock('@/components/language-switcher', () => ({ LanguageSwitcher: () => null }))

let activeLocale: 'zh-CN' | 'en' = 'zh-CN'
vi.mock('next-intl/server', () => ({
  getLocale: async () => activeLocale,
  getTranslations: async () => () => (activeLocale === 'en' ? 'Skip to content' : '跳到正文'),
}))

const FORBIDDEN_FAKE_DATA_PATTERNS: readonly RegExp[] = [
  /5,012/,
  /4,318/,
  /US\$\s*412/,
  /99\.96%/,
  /TEN-0042/,
  /KYB-0219/,
  /TN-0388/,
  /DSAR-0018/,
  /Acme Lighting/i,
  /Shenzhen LumenPro/i,
  /Johor Home Appliances/i,
  /96\.8%/,
  /\$312\.00/,
  /\$142\.80/,
  /1,018,000/,
  /模拟|联调原型|prototype only|mocked/i,
]

describe('OPS-FULL-CONSOLE-SLICE · 视图状态解析与三态保留契约', () => {
  it('parseExplicitOpsViewState 仅对显式 loading/empty/error 返回三态，无参数或非法值返回 null 以渲染业务工作台', () => {
    expect(parseExplicitOpsViewState('loading')).toBe('loading')
    expect(parseExplicitOpsViewState('empty')).toBe('empty')
    expect(parseExplicitOpsViewState('error')).toBe('error')
    expect(parseExplicitOpsViewState(['error', 'empty'])).toBe('error')
    expect(parseExplicitOpsViewState(undefined)).toBeNull()
    expect(parseExplicitOpsViewState('')).toBeNull()
    expect(parseExplicitOpsViewState('unexpected')).toBeNull()

    // 原有 parseOpsViewState 行为 100% 不变
    expect(parseOpsViewState('loading')).toBe('loading')
    expect(parseOpsViewState('error')).toBe('error')
    expect(parseOpsViewState('empty')).toBe('empty')
    expect(parseOpsViewState(undefined)).toBe('empty')
    expect(parseOpsViewState('unexpected')).toBe('empty')
  })
})

describe('OPS-FULL-CONSOLE-SLICE · 12 屏双语业务切片与诚实空态（绝不造假数）', () => {
  const allSlugs: readonly OpsSectionSlug[] = OPS_NAV.map((item) => item.slug)

  it('OPS_NAV 覆盖全部 12 屏，且每屏在 zh-CN / en 下均渲染专属切片、语义表格与诚实待接入状态，不含任何假数字或模拟字样', () => {
    expect(allSlugs).toHaveLength(12)
    for (const locale of ['zh-CN', 'en'] as const) {
      for (const slug of allSlugs) {
        const html = renderToStaticMarkup(h(OpsConsoleWorkbench, { section: slug, locale }))
        expect(html, `${locale}/${slug} 缺少工作台容器标记`).toContain(`data-ops-workbench="${slug}"`)
        expect(html, `${locale}/${slug} 缺少语义表格 <table>`).toContain('<table')
        expect(html, `${locale}/${slug} 缺少语义表头 <th scope="col">`).toContain('scope="col"')
        expect(html, `${locale}/${slug} 缺少诚实待接入标记`).toContain(locale === 'en' ? 'Pending connection' : '待接入')

        for (const forbidden of FORBIDDEN_FAKE_DATA_PATTERNS) {
          expect(html, `${locale}/${slug} 不得包含假数据或模拟字样 ${forbidden}`).not.toMatch(forbidden)
        }
      }
    }
  })

  it('O01 运营总览（/）包含 4 张 KPI 卡（— + 待接入）、五队列工作台切换卡与夜间 P0 告警摘要', () => {
    const zhHtml = renderToStaticMarkup(h(OpsConsoleWorkbench, { section: 'overview', locale: 'zh-CN' }))
    expect(zhHtml.match(/data-ops-kpi-card/g)?.length).toBe(4)
    expect(zhHtml).toContain('—')
    expect(zhHtml).toContain('待接入')
    for (const queueId of ['kyb', 'trust-safety', 'billing-dispute', 'high-risk-payout', 'compliance-dsar']) {
      expect(zhHtml, `缺少五队列切换卡 ${queueId}`).toContain(`data-ops-queue-tab="${queueId}"`)
    }
    expect(zhHtml).toContain('夜间告警')
    expect(zhHtml).toContain('SRE')

    const enHtml = renderToStaticMarkup(h(OpsConsoleWorkbench, { section: 'overview', locale: 'en' }))
    expect(enHtml.match(/data-ops-kpi-card/g)?.length).toBe(4)
    expect(enHtml).toContain('Pending connection')
    expect(enHtml).not.toMatch(/[\u4e00-\u9fff]/)
  })

  it('O02/O05 租户管理、O03 信任安全、O04 企业验证复核台、O05 审计日志均具备各自专属 Figma 区块与提示条', () => {
    const tenantsHtml = renderToStaticMarkup(h(OpsConsoleWorkbench, { section: 'tenants', locale: 'zh-CN' }))
    expect(tenantsHtml).toContain('受控临时只读')
    expect(tenantsHtml).toContain('<dialog')
    expect(tenantsHtml).toContain('申请与执行分离为两条审计事件')

    const trustHtml = renderToStaticMarkup(h(OpsConsoleWorkbench, { section: 'trust-safety', locale: 'zh-CN' }))
    expect(trustHtml).toContain('补件')
    expect(trustHtml).toContain('不放行')

    const kybHtml = renderToStaticMarkup(h(OpsConsoleWorkbench, { section: 'kyb', locale: 'zh-CN' }))
    expect(kybHtml).toContain('补件不放行')
    expect(kybHtml).toContain('高风险收款')
    expect(kybHtml).toContain('<dialog')

    const auditHtml = renderToStaticMarkup(h(OpsConsoleWorkbench, { section: 'audit', locale: 'zh-CN' }))
    expect(auditHtml).toContain('申请与执行分离为两条审计事件')
    expect(auditHtml).toContain('导出当前筛选')
    expect(auditHtml).toContain('aria-disabled="true"')
  })

  it('O29 模型网关、O38 计量成本、O41 合规、O42 知识库、O44 可观测性、O40 功能开关、O39 员工权限均包含专属布局与交互控件', () => {
    const gatewayHtml = renderToStaticMarkup(h(OpsConsoleWorkbench, { section: 'model-gateway', locale: 'zh-CN' }))
    expect(gatewayHtml).toContain('三步准入')
    expect(gatewayHtml).toContain('<dialog')

    const meteringHtml = renderToStaticMarkup(h(OpsConsoleWorkbench, { section: 'metering', locale: 'zh-CN' }))
    expect(meteringHtml).toContain('第三方按次')
    expect(meteringHtml).toContain('1%')

    const complianceHtml = renderToStaticMarkup(h(OpsConsoleWorkbench, { section: 'compliance', locale: 'zh-CN' }))
    expect(complianceHtml).toContain('PDPA')
    expect(complianceHtml).toContain('PDPD')
    expect(complianceHtml).toContain('DSAR')

    const knowledgeHtml = renderToStaticMarkup(h(OpsConsoleWorkbench, { section: 'knowledge', locale: 'zh-CN' }))
    expect(knowledgeHtml).toContain('复核')
    expect(knowledgeHtml).toContain('可能已过时')
    expect(knowledgeHtml).toContain('<dialog')

    const obsHtml = renderToStaticMarkup(h(OpsConsoleWorkbench, { section: 'observability', locale: 'zh-CN' }))
    expect(obsHtml).toContain('PITR')
    expect(obsHtml).toContain('Logto')
    expect(obsHtml).toContain('LiteLLM')

    const flagsHtml = renderToStaticMarkup(h(OpsConsoleWorkbench, { section: 'feature-flags', locale: 'zh-CN' }))
    expect(flagsHtml).toContain('行业包')
    expect(flagsHtml).toContain('灰度')

    const staffHtml = renderToStaticMarkup(h(OpsConsoleWorkbench, { section: 'staff', locale: 'zh-CN' }))
    expect(staffHtml).toContain('2FA')
    expect(staffHtml).toContain('不能审批自己')
  })

  it('zh-CN.json 与 en.json 键集完全对称且英文无中文漏译', () => {
    const dir = join(here, '../src/components/messages')
    const zh = JSON.parse(readFileSync(join(dir, 'zh-CN.json'), 'utf8')) as Record<string, unknown>
    const en = JSON.parse(readFileSync(join(dir, 'en.json'), 'utf8')) as Record<string, unknown>
    const flatten = (obj: Record<string, unknown>, prefix = ''): Record<string, string> => {
      const out: Record<string, string> = {}
      for (const [k, v] of Object.entries(obj)) {
        const key = prefix ? `${prefix}.${k}` : k
        if (typeof v === 'string') out[key] = v
        else if (v && typeof v === 'object') Object.assign(out, flatten(v as Record<string, unknown>, key))
      }
      return out
    }
    const fz = flatten(zh)
    const fe = flatten(en)
    expect(Object.keys(fz).sort()).toEqual(Object.keys(fe).sort())
    for (const [k, v] of Object.entries(fe)) {
      expect(v, `英文文案不应含中文：${k}`).not.toMatch(/[\u4e00-\u9fff]/)
    }
  })
})

describe('OPS-FULL-CONSOLE-SLICE · 页面路由集成与客户端交互行为', () => {
  let host: HTMLDivElement
  let root: Root

  beforeEach(() => {
    activeLocale = 'zh-CN'
    refresh.mockReset()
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

  it('无 ?state= 默认进入业务工作台，带 ?state=loading|empty|error 仍精确交给 OpsTriStatePanel', async () => {
    const defaultPage = await Home({ searchParams: Promise.resolve({}) })
    await act(async () => root.render(h(StrictMode, null, defaultPage)))
    expect(host.querySelector('[data-ops-workbench="overview"]')).not.toBeNull()
    expect(host.querySelector('[data-ops-state]')).toBeNull()

    for (const st of ['loading', 'empty', 'error'] as const) {
      const statePage = await Home({ searchParams: Promise.resolve({ state: st }) })
      await act(async () => root.render(h(StrictMode, null, statePage)))
      expect(host.querySelector(`[data-ops-state="${st}"]`)).not.toBeNull()
      expect(host.querySelector('[data-ops-workbench]')).toBeNull()
    }
  })

  it('O01 五队列切换卡可实时切换当前活跃队列并同步 aria-pressed', async () => {
    const page = await Home({ searchParams: Promise.resolve({}) })
    await act(async () => root.render(h(StrictMode, null, page)))

    const kybTab = host.querySelector<HTMLButtonElement>('button[data-ops-queue-tab="kyb"]')
    const dsarTab = host.querySelector<HTMLButtonElement>('button[data-ops-queue-tab="compliance-dsar"]')
    expect(kybTab?.getAttribute('aria-pressed')).toBe('true')
    expect(dsarTab?.getAttribute('aria-pressed')).toBe('false')

    await act(async () => dsarTab?.click())
    expect(kybTab?.getAttribute('aria-pressed')).toBe('false')
    expect(dsarTab?.getAttribute('aria-pressed')).toBe('true')
    expect(host.querySelector('[data-ops-active-queue]')?.getAttribute('data-ops-active-queue')).toBe('compliance-dsar')
  })

  it('O02/O05 租户受控临时只读申请抽屉可打开、拦截空理由并在填写后提示双审计与待接入状态', async () => {
    const page = await SectionPage({ params: Promise.resolve({ section: 'tenants' }), searchParams: Promise.resolve({}) })
    await act(async () => root.render(h(StrictMode, null, page)))

    const openBtn = host.querySelector<HTMLButtonElement>('button[data-ops-drawer-trigger="jit-readonly"]')
    expect(openBtn).not.toBeNull()
    await act(async () => openBtn?.click())

    const dialog = host.querySelector<HTMLDialogElement>('dialog[data-ops-drawer="jit-readonly"]')
    expect(dialog?.hasAttribute('open')).toBe(true)

    const submitBtn = dialog?.querySelector<HTMLButtonElement>('button[type="submit"]')
    await act(async () => submitBtn?.click())
    const reasonInput = dialog?.querySelector<HTMLTextAreaElement>('textarea[name="reason"]')
    expect(reasonInput?.getAttribute('aria-invalid')).toBe('true')

    await act(async () => {
      if (reasonInput) {
        const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set
        setter?.call(reasonInput, '核验商户企业证明补件工单')
        reasonInput.dispatchEvent(new Event('input', { bubbles: true }))
      }
    })
    await act(async () => submitBtn?.click())
    expect(dialog?.querySelector('[role="status"]')?.textContent).toContain('待接入')
  })

  it('O05 审计日志无数据时导出按钮保持 aria-disabled="true" 且点击给出清晰提示', async () => {
    const page = await SectionPage({ params: Promise.resolve({ section: 'audit' }), searchParams: Promise.resolve({}) })
    await act(async () => root.render(h(StrictMode, null, page)))

    const exportBtn = host.querySelector<HTMLButtonElement>('button[data-ops-action="export-audit"]')
    expect(exportBtn?.getAttribute('aria-disabled')).toBe('true')
    await act(async () => exportBtn?.click())
    expect(host.querySelector('[data-ops-audit-status]')?.textContent).toContain('暂无可导出的审计记录')
  })
})
