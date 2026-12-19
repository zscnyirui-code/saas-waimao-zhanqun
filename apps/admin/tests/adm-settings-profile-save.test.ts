// @vitest-environment happy-dom
// ADM-SETTINGS-PROFILE-SAVE 独立验收锁测（J2-03 TDD 先红后锁再绿）：
// 1. 物理路由与静态卫生：page.tsx / loading.tsx / error.tsx / profile-brand-model.ts / profile-brand-workbench.tsx / 双语 JSON 完备，
//    零硬编码十六进制色值、零内部规格/画框编号泄露、双语键集 100% 递归对称、英文零中文残留；
// 2. 企业基本资料保存四态（PUT /api/company/profile）：idle -> saving 防重入 -> error 失败完整保留未保存输入并原样重试 -> saved 权威回执，
//    以及保存成功后继续修改任意输入立即退出 saved 提示；
// 3. 通知偏好矩阵（PUT /api/notifications/preferences）与免打扰窗口（POST/DELETE /api/notifications/quiet-hours）：
//    跨午夜清晰标注「次日」/ Next day，startHour === endHour 前端内联报错拦截且 0 请求发出，一键清除免打扰，保存后回读 GET effective；
// 4. 品牌档案：纯同构 WCAG 相对亮度对比度计算与 /api/company/brand/color-contrast 校验，< 4.5:1 强制禁用保存按钮并展示精确比值（如 2.85:1）
//    及 aria-describedby 关联原因；品牌语气禁用词增删去重；自托管 woff2 字体选择与上传（严拒非 woff2 及第三方外部字体 CDN）；
// 5. 统一红线：403 只读成员 0 写按钮、501 未接入诚实态绝不伪造已保存、触控目标 min-h-11、36 位 UUID 全量脱敏。
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { MESSAGES } from '@platform/i18n'
import { NextIntlClientProvider } from 'next-intl'
import { act, type ComponentType, createElement as h, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const HERE = dirname(fileURLToPath(import.meta.url))
const ADMIN_SRC = resolve(HERE, '../src')
const ROUTE_DIR = resolve(ADMIN_SRC, 'app/settings/profile-brand')

const RAW_TENANT_UUID = '9a7b6c5d-4e3f-4a2b-8c1d-0e9f8a7b6c5d'
const RAW_USER_UUID = '1f2e3d4c-5b6a-4978-8899-aabbccddeeff'
const RAW_RECEIPT_UUID = '778899aa-bbcc-4dde-8eff-112233445566'
const RAW_FONT_UUID = '33445566-7788-499a-8bbc-ddeeff001122'
const UUID_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i

const hex = (six: string): string => `${String.fromCharCode(35)}${six}`

type Locale = 'zh-CN' | 'en'

interface RouteErrorBoundaryProps {
  error: Error & { digest?: string }
  reset: () => void
}

interface ProfileBrandWorkspaceSummary {
  readonly workspaceShortRef: string
  readonly memberShortRef: string
  readonly scopeKey: string
}

interface CompanyProfileDraft {
  readonly companyName: string
  readonly registeredAddress: string
  readonly employeeCount: string
  readonly foundedYear: string
}

interface QuietHoursDraft {
  readonly startHour: number
  readonly endHour: number
  readonly timeZone: string
}

interface BrandContrastGateEvaluation {
  readonly required: number
  readonly validHex: boolean
  readonly onPrimaryRatio: number | null
  readonly textBackgroundRatio: number | null
  readonly lowestRatio: number | null
  readonly formattedLowestRatio: string
  readonly passesAa: boolean
}

interface ProfileBrandModelModule {
  readonly WCAG_AA_MIN_CONTRAST: number
  readonly containsRawUuid: (value: string) => boolean
  readonly redactRawUuids: (value: string, prefix?: 'ORG' | 'MBR' | 'PRF' | 'FNT' | 'REF') => string
  readonly buildProfileBrandWorkspaceSummary: (input: { rawTenantId: string; rawUserId: string; locale?: string }) => ProfileBrandWorkspaceSummary
  readonly computeRelativeLuminance: (hexColor: string) => number
  readonly computeWcagContrastRatio: (fgHex: string, bgHex: string) => number
  readonly truncateContrastRatio: (rawRatio: number) => number
  readonly formatContrastRatio: (ratio: number | null) => string
  readonly evaluateBrandContrastGate: (input: {
    primaryColor: string
    onPrimaryColor: string
    backgroundColor?: string
    textColor?: string
  }) => BrandContrastGateEvaluation
  readonly validateQuietHoursWindow: (
    draft: QuietHoursDraft,
  ) => { ok: true; overnight: boolean; durationHours: number } | { ok: false; reason: 'same_hour' | 'out_of_range' | 'invalid_timezone' }
  readonly validateAndAddBannedTerm: (
    existing: readonly string[],
    candidate: string,
  ) => { ok: true; nextTerms: string[]; addedTerm: string } | { ok: false; reason: 'empty' | 'too_long' | 'duplicate' | 'limit_reached' }
  readonly validateSelfHostedFontFile: (input: {
    fileName: string
    byteLength: number
    mimeType?: string
  }) => { ok: true; cleanFileName: string } | { ok: false; reason: 'external_url_forbidden' | 'not_woff2' | 'empty_file' | 'too_large' }
}

interface ProfileBrandWorkbenchProps {
  readonly locale: Locale
  readonly workspaceSummary: ProfileBrandWorkspaceSummary
  readonly autoFetch?: boolean
  readonly initialAccessMode?: 'editable' | 'forbidden'
  readonly initialCompanyDraft?: Partial<CompanyProfileDraft>
  readonly initialQuietHours?: Partial<QuietHoursDraft>
  readonly initialBrandDraft?: {
    readonly primaryColor?: string
    readonly onPrimaryColor?: string
    readonly backgroundColor?: string
    readonly textColor?: string
    readonly bannedTerms?: readonly string[]
  }
}

async function loadModule<T>(relFromSrc: string): Promise<T> {
  const abs = resolve(ADMIN_SRC, relFromSrc)
  return (await import(/* @vite-ignore */ abs)) as T
}

function flattenStrings(obj: unknown, prefix = ''): Record<string, string> {
  const out: Record<string, string> = {}
  if (!obj || typeof obj !== 'object') return out
  for (const [k, v] of Object.entries(obj as Record<string, unknown>)) {
    const key = prefix ? `${prefix}.${k}` : k
    if (typeof v === 'string') out[key] = v
    else if (Array.isArray(v)) {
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

function setInputValue(el: HTMLInputElement | HTMLTextAreaElement, nextValue: string) {
  const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype
  const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set
  setter?.call(el, nextValue)
  el.dispatchEvent(new Event('input', { bubbles: true }))
  el.dispatchEvent(new Event('change', { bubbles: true }))
}

function setSelectValue(el: HTMLSelectElement, nextValue: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value')?.set
  setter?.call(el, nextValue)
  el.dispatchEvent(new Event('change', { bubbles: true }))
}

function selectFileOnInput(el: HTMLInputElement, file: File) {
  Object.defineProperty(el, 'files', {
    configurable: true,
    value: [file],
  })
  el.dispatchEvent(new Event('change', { bubbles: true }))
}

async function flushMicrotasks() {
  await Promise.resolve()
  await Promise.resolve()
  await Promise.resolve()
}

describe('ADM-SETTINGS-PROFILE-SAVE · 独占路由结构、Tokens v2 与双语文案卫生门禁', () => {
  it('profile-brand 路由必备文件齐全、模型无 client 指令、源码零硬编码色值与零内部编号泄露', () => {
    const requiredFiles = [
      'page.tsx',
      'loading.tsx',
      'error.tsx',
      'profile-brand-model.ts',
      'profile-brand-workbench.tsx',
      'messages.zh-CN.json',
      'messages.en.json',
    ]
    for (const file of requiredFiles) {
      expect(existsSync(join(ROUTE_DIR, file)), `缺少文件 ${file}`).toBe(true)
    }

    const pageSrc = readFileSync(join(ROUTE_DIR, 'page.tsx'), 'utf8')
    expect(pageSrc).toContain('requireSession')
    expect(pageSrc).toContain('AppShell')
    expect(pageSrc).toContain('isUnprovisionedLocalDemoSession')
    expect(pageSrc).toContain('buildProfileBrandWorkspaceSummary')

    const errorSrc = readFileSync(join(ROUTE_DIR, 'error.tsx'), 'utf8').trimStart()
    expect(errorSrc).toMatch(/^['"]use client['"]/)

    const modelSrc = readFileSync(join(ROUTE_DIR, 'profile-brand-model.ts'), 'utf8')
    expect(modelSrc).not.toMatch(/['"]use client['"]/)
    expect(modelSrc).not.toMatch(/node:fs|node:crypto|node:child_process/)

    const sourceFiles = readdirSync(ROUTE_DIR).filter((name) => name.endsWith('.ts') || name.endsWith('.tsx'))
    expect(sourceFiles.length).toBeGreaterThanOrEqual(5)
    for (const name of sourceFiles) {
      const content = readFileSync(join(ROUTE_DIR, name), 'utf8')
      expect(content, `${name} 严禁硬编码 hex 色值`).not.toMatch(/#[0-9a-fA-F]{3,8}\b/)
      expect(content, `${name} 严禁硬编码 rgb/hsl 函数`).not.toMatch(/\b(?:rgb|rgba|hsl|hsla)\s*\(/)
      expect(content, `${name} 严禁写死像素字号`).not.toMatch(/\btext-\[[0-9.]+(?:px|rem|em)\]/)
      expect(content, `${name} 严禁引入外部字体 CDN`).not.toMatch(/fonts\.googleapis\.com|fonts\.gstatic\.com/i)
    }

    const zhFlat = flattenStrings(JSON.parse(readFileSync(join(ROUTE_DIR, 'messages.zh-CN.json'), 'utf8')))
    const enFlat = flattenStrings(JSON.parse(readFileSync(join(ROUTE_DIR, 'messages.en.json'), 'utf8')))
    expect(Object.keys(zhFlat).sort()).toEqual(Object.keys(enFlat).sort())

    const leakPattern = /\b(?:UI-DK-\d+|D27|D28|D43|B-0\d{2}|A3-\d+|A6-\d+|B2-\d+|B3-\d+|C9-\d+|L09|L12|R3|I1|O11)\b|模拟|原型演示|写死假数/i
    for (const [k, v] of Object.entries(enFlat)) {
      expect(v.trim(), `en:${k} 不得为空`).not.toBe('')
      expect(v, `en:${k} 英文文案禁止混入中文`).not.toMatch(/[\u4e00-\u9fff]/)
      expect(v, `en:${k} 禁止内部代号泄露`).not.toMatch(leakPattern)
    }
    for (const [k, v] of Object.entries(zhFlat)) {
      expect(v.trim(), `zh-CN:${k} 不得为空`).not.toBe('')
      expect(v, `zh-CN:${k} 禁止内部代号泄露`).not.toMatch(leakPattern)
    }
  })

  it('纯同构模型：WCAG 相对亮度对比度截断精度、免打扰跨夜与相同小时拦截、自托管 woff2 校验与 UUID 脱敏准确', async () => {
    const model = await loadModule<ProfileBrandModelModule>('app/settings/profile-brand/profile-brand-model')
    expect(model.WCAG_AA_MIN_CONTRAST).toBe(4.5)

    // 精确 2.85:1 低对比度门禁拦截（不四舍五入，严格 < 4.5）
    const lowPair = model.evaluateBrandContrastGate({
      primaryColor: hex('222222'),
      onPrimaryColor: hex('686868'),
      backgroundColor: hex('ffffff'),
      textColor: hex('0f172a'),
    })
    expect(lowPair.passesAa).toBe(false)
    expect(lowPair.onPrimaryRatio).toBe(2.85)
    expect(lowPair.formattedLowestRatio).toBe('2.85:1')

    // 高对比度 14.62:1 达标放行
    const highPair = model.evaluateBrandContrastGate({
      primaryColor: hex('1e293b'),
      onPrimaryColor: hex('ffffff'),
      backgroundColor: hex('ffffff'),
      textColor: hex('0f172a'),
    })
    expect(highPair.passesAa).toBe(true)
    expect(highPair.onPrimaryRatio).toBe(14.62)

    // 免打扰窗口：startHour === endHour 拦截；跨夜 22 -> 7 标记 overnight=true
    expect(model.validateQuietHoursWindow({ startHour: 15, endHour: 15, timeZone: 'Asia/Shanghai' })).toEqual({
      ok: false,
      reason: 'same_hour',
    })
    expect(model.validateQuietHoursWindow({ startHour: 22, endHour: 7, timeZone: 'Asia/Shanghai' })).toEqual({
      ok: true,
      overnight: true,
      durationHours: 9,
    })

    // 语气禁用词去重与自托管 woff2 校验
    const added1 = model.validateAndAddBannedTerm(['最便宜'], '  世界第一  ')
    expect(added1).toEqual({ ok: true, nextTerms: ['最便宜', '世界第一'], addedTerm: '世界第一' })
    expect(model.validateAndAddBannedTerm(['Cheapest'], 'cheapest')).toEqual({ ok: false, reason: 'duplicate' })

    expect(model.validateSelfHostedFontFile({ fileName: 'brand-sans.woff2', byteLength: 42_000, mimeType: 'font/woff2' })).toEqual({
      ok: true,
      cleanFileName: 'brand-sans.woff2',
    })
    expect(model.validateSelfHostedFontFile({ fileName: 'legacy.ttf', byteLength: 42_000 })).toEqual({
      ok: false,
      reason: 'not_woff2',
    })
    expect(model.validateSelfHostedFontFile({ fileName: 'https://fonts.googleapis.com/css2?family=Inter', byteLength: 1024 })).toEqual({
      ok: false,
      reason: 'external_url_forbidden',
    })

    // 36 位 UUID 全量脱敏
    const summary = model.buildProfileBrandWorkspaceSummary({ rawTenantId: RAW_TENANT_UUID, rawUserId: RAW_USER_UUID, locale: 'zh-CN' })
    expect(model.containsRawUuid(summary.workspaceShortRef)).toBe(false)
    expect(model.containsRawUuid(summary.memberShortRef)).toBe(false)
    expect(model.containsRawUuid(summary.scopeKey)).toBe(false)
    expect(model.containsRawUuid(model.redactRawUuids(`回执 ${RAW_RECEIPT_UUID} 字体 ${RAW_FONT_UUID}`))).toBe(false)
  })
})

describe('ADM-SETTINGS-PROFILE-SAVE · 工作台交互四态、对比度硬门禁、403/501 红线与双语无障碍验收', () => {
  let host: HTMLDivElement
  let root: Root

  beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    host = document.createElement('div')
    document.body.append(host)
    root = createRoot(host)
  })

  afterEach(async () => {
    await act(async () => root.unmount())
    host.remove()
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  })

  async function mountWithIntl(locale: Locale, node: ReactNode) {
    const providerProps = { locale, messages: MESSAGES[locale], timeZone: 'UTC', children: node }
    await act(async () => {
      root.render(h(NextIntlClientProvider, providerProps))
    })
  }

  it('loading.tsx 与 error.tsx 满足 aria-busy 骨架屏、role="alert"、min-h-11 重试调用 reset() 且不泄露敏感错误堆栈', async () => {
    const loadingMod = await loadModule<{ default: ComponentType }>('app/settings/profile-brand/loading.tsx')
    await mountWithIntl('zh-CN', h(loadingMod.default))
    const skeleton = host.querySelector<HTMLElement>('[data-route-state="loading"]')
    expect(skeleton?.getAttribute('aria-busy')).toBe('true')
    expect(host.querySelector('main')).toBeNull()
    expect(host.innerHTML).toContain('motion-reduce:animate-none')

    const errorMod = await loadModule<{ default: ComponentType<RouteErrorBoundaryProps> }>('app/settings/profile-brand/error.tsx')
    const reset = vi.fn()
    const secretErr = Object.assign(new Error('FATAL postgres://admin:topsecret@db.internal/prod'), {
      stack: 'Error: internal-secret-frame at /srv/secret.ts:9:1',
    })
    await mountWithIntl('en', h(errorMod.default, { error: secretErr, reset }))
    expect(host.querySelector('[role="alert"]')).not.toBeNull()
    expect(host.textContent ?? '').not.toContain('postgres://')
    expect(host.textContent ?? '').not.toContain('internal-secret-frame')
    expect(host.textContent ?? '').not.toMatch(/[\u4e00-\u9fff]/)

    const retryBtn = host.querySelector<HTMLButtonElement>('button[data-route-action="retry"]')
    expect(retryBtn?.className).toContain('min-h-11')
    await act(async () => retryBtn?.click())
    expect(reset).toHaveBeenCalledTimes(1)
  })

  it('企业基本资料 PUT /api/company/profile：覆盖 idle -> saving 防重入 -> error 失败完整保留未保存输入并原样重试 -> saved，且再编辑立即退出 saved', async () => {
    const model = await loadModule<ProfileBrandModelModule>('app/settings/profile-brand/profile-brand-model')
    const { ProfileBrandWorkbench } = await loadModule<{ ProfileBrandWorkbench: ComponentType<ProfileBrandWorkbenchProps> }>(
      'app/settings/profile-brand/profile-brand-workbench',
    )

    let resolveInFlightPut: ((res: Response) => void) | null = null
    let putCallCount = 0
    const putBodies: unknown[] = []

    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(String(input), 'https://merchant.example.test')
      const method = (init?.method ?? 'GET').toUpperCase()
      if (url.pathname === '/api/company/profile' && method === 'PUT') {
        putCallCount += 1
        putBodies.push(JSON.parse(String(init?.body ?? '{}')))
        if (putCallCount === 1) {
          return await new Promise<Response>((resolve) => {
            resolveInFlightPut = resolve
          })
        }
        return Response.json({
          profile: {
            companyName: '星海精密光学有限公司',
            registeredAddress: '深圳市南山区高新南一道 88 号',
            employeeCount: 186,
            foundedYear: 2014,
          },
          receiptId: RAW_RECEIPT_UUID,
          updatedAt: '2026-12-17T10:30:00.000Z',
        })
      }
      return Response.json({}, { status: 200 })
    })
    vi.stubGlobal('fetch', fetchMock)

    const workspaceSummary = model.buildProfileBrandWorkspaceSummary({
      rawTenantId: RAW_TENANT_UUID,
      rawUserId: RAW_USER_UUID,
      locale: 'zh-CN',
    })

    await mountWithIntl(
      'zh-CN',
      h(ProfileBrandWorkbench, {
        locale: 'zh-CN',
        workspaceSummary,
        autoFetch: false,
        initialCompanyDraft: {
          companyName: '旧公司名称',
          registeredAddress: '旧地址',
          employeeCount: '50',
          foundedYear: '2018',
        },
      }),
    )

    const section = host.querySelector<HTMLElement>('[data-section="company-profile"]')
    expect(section?.getAttribute('data-company-save-state')).toBe('idle')

    const nameInput = host.querySelector<HTMLInputElement>('input[name="companyName"]')
    const addrInput = host.querySelector<HTMLInputElement | HTMLTextAreaElement>('[name="registeredAddress"]')
    const empInput = host.querySelector<HTMLInputElement>('input[name="employeeCount"]')
    const yearInput = host.querySelector<HTMLInputElement>('input[name="foundedYear"]')
    const saveBtn = host.querySelector<HTMLButtonElement>('button[data-action="save-company-profile"]')

    expect(nameInput && addrInput && empInput && yearInput && saveBtn).toBeTruthy()
    if (!nameInput || !addrInput || !empInput || !yearInput || !saveBtn) return

    await act(async () => {
      setInputValue(nameInput, '星海精密光学有限公司')
      setInputValue(addrInput, '深圳市南山区高新南一道 88 号')
      setInputValue(empInput, '186')
      setInputValue(yearInput, '2014')
    })

    // 1) 提交进入 saving 态，提交按钮禁用并携带 aria-busy="true"，重复提交被防重入拦截
    await act(async () => {
      saveBtn.click()
      await flushMicrotasks()
    })
    expect(section?.getAttribute('data-company-save-state')).toBe('saving')
    expect(saveBtn.disabled).toBe(true)
    expect(saveBtn.getAttribute('aria-busy')).toBe('true')

    const companyForm = section?.querySelector('form')
    await act(async () => {
      companyForm?.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
      await flushMicrotasks()
    })
    expect(putCallCount).toBe(1)
    expect(putBodies[0]).toEqual({
      companyName: '星海精密光学有限公司',
      registeredAddress: '深圳市南山区高新南一道 88 号',
      employeeCount: 186,
      foundedYear: 2014,
    })

    // 2) 首次响应 500 -> 进入 error 态，100% 完整保留用户尚未保存的全部输入内容
    await act(async () => {
      resolveInFlightPut?.(Response.json({ code: 'external_unavailable' }, { status: 500 }))
      await flushMicrotasks()
    })
    expect(section?.getAttribute('data-company-save-state')).toBe('error')
    expect(section?.querySelector('[role="alert"]')).not.toBeNull()
    expect(nameInput.value).toBe('星海精密光学有限公司')
    expect(addrInput.value).toBe('深圳市南山区高新南一道 88 号')
    expect(empInput.value).toBe('186')
    expect(yearInput.value).toBe('2014')

    // 3) 点击原样重试按钮 -> 发送第 2 次 PUT 并进入 saved 权威回执态（且回执中的 36 位 UUID 已全量脱敏）
    const retryBtn = host.querySelector<HTMLButtonElement>('button[data-action="retry-company-profile"]')
    expect(retryBtn).not.toBeNull()
    await act(async () => {
      retryBtn?.click()
      await flushMicrotasks()
    })
    expect(putCallCount).toBe(2)
    expect(putBodies[1]).toEqual(putBodies[0])
    expect(section?.getAttribute('data-company-save-state')).toBe('saved')
    expect(section?.querySelector('[data-company-receipt="saved"]')).not.toBeNull()
    expect(host.innerHTML).not.toMatch(UUID_RE)

    // 4) 继续修改任意输入框 -> 立即退出 saved 提示回到 idle，避免误报新改动已保存
    await act(async () => {
      setInputValue(nameInput, '星海精密光学（集团）有限公司')
    })
    expect(section?.getAttribute('data-company-save-state')).toBe('idle')
    expect(section?.querySelector('[data-company-receipt="saved"]')).toBeNull()
  })

  it('通知偏好矩阵与免打扰窗口：跨夜标注「次日」，startHour === endHour 0 请求内联报错，支持一键清除与保存后回读 effective', async () => {
    const model = await loadModule<ProfileBrandModelModule>('app/settings/profile-brand/profile-brand-model')
    const { ProfileBrandWorkbench } = await loadModule<{ ProfileBrandWorkbench: ComponentType<ProfileBrandWorkbenchProps> }>(
      'app/settings/profile-brand/profile-brand-workbench',
    )

    const savedChannelsByEvent: Record<string, string[]> = {
      'inquiry.received': ['IN_APP', 'EMAIL'],
    }
    let quietStartMin: number | null = 22 * 60
    let quietEndMin: number | null = 7 * 60

    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(String(input), 'https://merchant.example.test')
      const method = (init?.method ?? 'GET').toUpperCase()

      if (url.pathname === '/api/notifications/preferences' && method === 'PUT') {
        const body = JSON.parse(String(init?.body ?? '{}')) as {
          preferences: Array<{ eventType: string; channels: string[] }>
        }
        for (const item of body.preferences) {
          savedChannelsByEvent[item.eventType] = item.channels
        }
        return Response.json({ updated: true })
      }

      if (url.pathname === '/api/notifications/preferences/effective' && method === 'GET') {
        const ev = url.searchParams.get('eventType') ?? 'inquiry.received'
        return Response.json({
          preference: {
            channels: savedChannelsByEvent[ev] ?? ['IN_APP', 'EMAIL'],
            digest: false,
            quietStartMinute: quietStartMin,
            quietEndMinute: quietEndMin,
            timeZone: 'Asia/Shanghai',
          },
        })
      }

      if (url.pathname === '/api/notifications/quiet-hours' && method === 'POST') {
        const body = JSON.parse(String(init?.body ?? '{}')) as { startHour: number | null; endHour: number | null }
        quietStartMin = body.startHour === null ? null : body.startHour * 60
        quietEndMin = body.endHour === null ? null : body.endHour * 60
        return Response.json(body)
      }

      if (url.pathname === '/api/notifications/quiet-hours' && method === 'DELETE') {
        // 模拟真实 route.ts 仅开放 POST 返回 405，验证前端无缝降级发送 POST null 对清除免打扰
        return Response.json({ code: 'method_not_allowed' }, { status: 405 })
      }

      return Response.json({})
    })
    vi.stubGlobal('fetch', fetchMock)

    const workspaceSummary = model.buildProfileBrandWorkspaceSummary({
      rawTenantId: RAW_TENANT_UUID,
      rawUserId: RAW_USER_UUID,
      locale: 'zh-CN',
    })

    await mountWithIntl(
      'zh-CN',
      h(ProfileBrandWorkbench, {
        locale: 'zh-CN',
        workspaceSummary,
        autoFetch: false,
        initialQuietHours: { startHour: 22, endHour: 7, timeZone: 'Asia/Shanghai' },
      }),
    )

    // 1) 跨午夜 22:00 -> 07:00 清晰标注「次日」
    const overnightBadge = host.querySelector<HTMLElement>('[data-quiet-overnight="true"]')
    expect(overnightBadge?.textContent ?? '').toContain('次日')

    // 2) 将起止小时设为相同（14 === 14）提交 -> 内联报错拦截且 0 请求发出
    const startSelect = host.querySelector<HTMLSelectElement>('select[name="quietStartHour"]')
    const endSelect = host.querySelector<HTMLSelectElement>('select[name="quietEndHour"]')
    const saveQuietBtn = host.querySelector<HTMLButtonElement>('button[data-action="save-quiet-hours"]')
    expect(startSelect && endSelect && saveQuietBtn).toBeTruthy()
    if (!startSelect || !endSelect || !saveQuietBtn) return

    fetchMock.mockClear()
    await act(async () => {
      setSelectValue(startSelect, '14')
      setSelectValue(endSelect, '14')
    })
    await act(async () => {
      saveQuietBtn.click()
      await flushMicrotasks()
    })
    expect(fetchMock).not.toHaveBeenCalled()
    const sameHourErr = host.querySelector<HTMLElement>('[data-quiet-same-hour-error="true"]')
    expect(sameHourErr).not.toBeNull()
    expect(sameHourErr?.getAttribute('role')).toBe('alert')
    expect(endSelect.getAttribute('aria-invalid')).toBe('true')
    expect(endSelect.getAttribute('aria-describedby') ?? '').toContain(sameHourErr?.id ?? '__missing__')

    // 3) 修正为跨夜 23:00 -> 07:00 保存 -> POST /api/notifications/quiet-hours 并回读 GET effective
    await act(async () => {
      setSelectValue(startSelect, '23')
      setSelectValue(endSelect, '7')
    })
    await act(async () => {
      saveQuietBtn.click()
      await flushMicrotasks()
    })
    expect(fetchMock.mock.calls.some(([u, init]) => String(u) === '/api/notifications/quiet-hours' && init?.method === 'POST')).toBe(true)
    expect(fetchMock.mock.calls.some(([u]) => String(u).includes('/api/notifications/preferences/effective?eventType='))).toBe(true)
    expect(host.querySelector('[data-subform="quiet-hours"]')?.getAttribute('data-quiet-save-state')).toBe('saved')

    // 4) 一键清除免打扰 -> DELETE (405 自动回退 POST null) -> 回读 GET effective 核对已清除
    const clearQuietBtn = host.querySelector<HTMLButtonElement>('button[data-action="clear-quiet-hours"]')
    expect(clearQuietBtn).not.toBeNull()
    fetchMock.mockClear()
    await act(async () => {
      clearQuietBtn?.click()
      await flushMicrotasks()
    })
    expect(quietStartMin).toBeNull()
    expect(quietEndMin).toBeNull()
    expect(fetchMock.mock.calls.some(([u]) => String(u).includes('/api/notifications/preferences/effective?eventType='))).toBe(true)
    expect(host.querySelector('[data-quiet-cleared="true"]')).not.toBeNull()

    // 5) 切换事件 × 渠道矩阵复选框（开启 inquiry.received 的 WEB_PUSH）并保存 -> PUT preferences + 回读 GET effective -> saved
    const webPushBox = host.querySelector<HTMLInputElement>('input[data-matrix-checkbox="inquiry.received:WEB_PUSH"]')
    const saveMatrixBtn = host.querySelector<HTMLButtonElement>('button[data-action="save-notify-matrix"]')
    expect(webPushBox && saveMatrixBtn).toBeTruthy()
    if (!webPushBox || !saveMatrixBtn) return

    fetchMock.mockClear()
    await act(async () => {
      webPushBox.click()
    })
    await act(async () => {
      saveMatrixBtn.click()
      await flushMicrotasks()
    })
    expect(fetchMock.mock.calls.some(([u, init]) => String(u) === '/api/notifications/preferences' && init?.method === 'PUT')).toBe(true)
    expect(fetchMock.mock.calls.some(([u]) => String(u).includes('/api/notifications/preferences/effective?eventType=inquiry.received'))).toBe(true)
    expect(savedChannelsByEvent['inquiry.received']).toContain('WEB_PUSH')
    const matrixForm = host.querySelector('[data-subform="notify-matrix"]')
    expect(matrixForm?.getAttribute('data-notify-save-state')).toBe('saved')

    // 再切换一次渠道复选框立即退出 saved 回到 idle
    await act(async () => {
      webPushBox.click()
    })
    expect(matrixForm?.getAttribute('data-notify-save-state')).toBe('idle')
  })

  it('品牌档案：对比度 < 4.5:1 强制禁用保存按钮并经 aria-describedby 关联精确比值（2.85:1），支持语气禁词增删与自托管 woff2 上传', async () => {
    const model = await loadModule<ProfileBrandModelModule>('app/settings/profile-brand/profile-brand-model')
    const { ProfileBrandWorkbench } = await loadModule<{ ProfileBrandWorkbench: ComponentType<ProfileBrandWorkbenchProps> }>(
      'app/settings/profile-brand/profile-brand-workbench',
    )

    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(String(input), 'https://merchant.example.test')
      const method = (init?.method ?? 'GET').toUpperCase()
      if (url.pathname === '/api/company/brand/fonts' && method === 'POST') {
        const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>
        return Response.json({
          ok: true,
          fontId: RAW_FONT_UUID,
          fileName: body.fileName ?? 'brand-custom.woff2',
          format: 'woff2',
          saved: true,
        })
      }
      if (url.pathname === '/api/company/brand/color-contrast' && method === 'GET') {
        return Response.json({
          required: 4.5,
          pairs: [{ pair: 'onPrimary/primary', status: 'pass', ratio: 14.62 }],
        })
      }
      return Response.json({})
    })
    vi.stubGlobal('fetch', fetchMock)

    const workspaceSummary = model.buildProfileBrandWorkspaceSummary({
      rawTenantId: RAW_TENANT_UUID,
      rawUserId: RAW_USER_UUID,
      locale: 'zh-CN',
    })

    await mountWithIntl(
      'zh-CN',
      h(ProfileBrandWorkbench, {
        locale: 'zh-CN',
        workspaceSummary,
        autoFetch: false,
        initialBrandDraft: {
          primaryColor: hex('222222'),
          onPrimaryColor: hex('686868'),
          backgroundColor: hex('ffffff'),
          textColor: hex('0f172a'),
          bannedTerms: ['全网最低'],
        },
      }),
    )

    // 1) 对比度 2.85:1 < 4.5:1：保存按钮强制 disabled，显式展示 2.85:1 并通过 aria-describedby 关联不达标原因
    const saveBrandBtn = host.querySelector<HTMLButtonElement>('button[data-action="save-brand-archive"]')
    expect(saveBrandBtn).not.toBeNull()
    expect(saveBrandBtn?.disabled).toBe(true)

    const describedById = saveBrandBtn?.getAttribute('aria-describedby') ?? ''
    expect(describedById.trim()).not.toBe('')
    const contrastAlert = document.getElementById(describedById)
    expect(contrastAlert).not.toBeNull()
    expect(contrastAlert?.getAttribute('role')).toBe('alert')
    expect(contrastAlert?.textContent ?? '').toContain('2.85:1')
    expect(contrastAlert?.textContent ?? '').toContain('4.5')

    // 强制触发 form submit 也必须 0 请求拦截
    const brandForm = host.querySelector<HTMLFormElement>('[data-section="brand-archive"] form')
    await act(async () => {
      brandForm?.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
      await flushMicrotasks()
    })
    expect(fetchMock).not.toHaveBeenCalled()

    // 2) 将前景文字色调整为高对比度达标色（14.62:1 >= 4.5:1）-> 保存按钮解除禁用
    const primaryInput = host.querySelector<HTMLInputElement>('input[name="primaryColor"]')
    const onPrimaryInput = host.querySelector<HTMLInputElement>('input[name="onPrimaryColor"]')
    expect(primaryInput && onPrimaryInput).toBeTruthy()
    if (!primaryInput || !onPrimaryInput || !saveBrandBtn) return

    await act(async () => {
      setInputValue(primaryInput, hex('1e293b'))
      setInputValue(onPrimaryInput, hex('ffffff'))
    })
    expect(saveBrandBtn.disabled).toBe(false)

    // 3) 增删品牌语气禁用词
    const termInput = host.querySelector<HTMLInputElement>('input[name="newBannedTerm"]')
    const addTermBtn = host.querySelector<HTMLButtonElement>('button[data-action="add-banned-term"]')
    expect(termInput && addTermBtn).toBeTruthy()
    if (!termInput || !addTermBtn) return

    await act(async () => {
      setInputValue(termInput, '绝对零风险')
    })
    await act(async () => {
      addTermBtn.click()
    })
    expect(host.querySelector('[data-banned-term-item="绝对零风险"]')).not.toBeNull()

    const removeOldBtn = host.querySelector<HTMLButtonElement>('button[data-action="remove-banned-term"][data-term="全网最低"]')
    expect(removeOldBtn).not.toBeNull()
    await act(async () => {
      removeOldBtn?.click()
    })
    expect(host.querySelector('[data-banned-term-item="全网最低"]')).toBeNull()

    // 4) 自托管字体上传：非 woff2（.ttf）前端拦截 0 请求；合法 .woff2 调用 POST /api/company/brand/fonts 且脱敏 UUID、绝不注入外部字体 CDN
    const fileInput = host.querySelector<HTMLInputElement>('input[name="brandFontFile"]')
    const uploadBtn = host.querySelector<HTMLButtonElement>('button[data-action="upload-brand-font"]')
    expect(fileInput && uploadBtn).toBeTruthy()
    if (!fileInput || !uploadBtn) return

    const badFont = new File([new Uint8Array([1, 2, 3, 4])], 'legacy-font.ttf', { type: 'font/ttf' })
    await act(async () => {
      selectFileOnInput(fileInput, badFont)
    })
    await act(async () => {
      uploadBtn.click()
      await flushMicrotasks()
    })
    expect(fetchMock).not.toHaveBeenCalled()
    expect(host.querySelector('[data-font-upload-error="true"]')).not.toBeNull()

    const validWoff2 = new File([new Uint8Array([0x77, 0x4f, 0x46, 0x32, 0x00, 0x01])], 'harmony-brand.woff2', { type: 'font/woff2' })
    await act(async () => {
      selectFileOnInput(fileInput, validWoff2)
    })
    await act(async () => {
      uploadBtn.click()
      await flushMicrotasks()
    })
    expect(fetchMock.mock.calls.some(([u, init]) => String(u) === '/api/company/brand/fonts' && init?.method === 'POST')).toBe(true)
    expect(host.textContent ?? '').toContain('harmony-brand.woff2')
    expect(host.innerHTML).not.toMatch(UUID_RE)
    expect(host.innerHTML).not.toMatch(/fonts\.googleapis\.com|fonts\.gstatic\.com/i)

    // 5) 提交保存品牌档案并调用 /api/company/brand/color-contrast 复核 -> saved
    await act(async () => {
      saveBrandBtn.click()
      await flushMicrotasks()
    })
    expect(fetchMock.mock.calls.some(([u, init]) => String(u) === '/api/company/brand/color-contrast' && (init?.method ?? 'GET') === 'GET')).toBe(true)
    expect(host.querySelector('[data-section="brand-archive"]')?.getAttribute('data-brand-save-state')).toBe('saved')
  })

  it('前端统一红线：403 只读成员 0 写按钮、501 未接入诚实态保留草稿、英文界面零中文残留且全部按钮满足 min-h-11', async () => {
    const model = await loadModule<ProfileBrandModelModule>('app/settings/profile-brand/profile-brand-model')
    const { ProfileBrandWorkbench } = await loadModule<{ ProfileBrandWorkbench: ComponentType<ProfileBrandWorkbenchProps> }>(
      'app/settings/profile-brand/profile-brand-workbench',
    )

    const workspaceSummary = model.buildProfileBrandWorkspaceSummary({
      rawTenantId: RAW_TENANT_UUID,
      rawUserId: RAW_USER_UUID,
      locale: 'en',
    })

    // 场景 A：服务端返回 403 只读成员 -> 全工作台 0 写按钮（0 <button>）
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => Response.json({ code: 'forbidden' }, { status: 403 })),
    )
    await mountWithIntl('en', h(ProfileBrandWorkbench, { locale: 'en', workspaceSummary, autoFetch: true }))
    await act(async () => {
      await flushMicrotasks()
    })
    expect(host.querySelector('[data-workbench="settings-profile-brand"]')?.getAttribute('data-access-state')).toBe('forbidden')
    expect(host.querySelectorAll('button').length).toBe(0)
    expect(host.textContent ?? '').not.toMatch(/[\u4e00-\u9fff]/)
    expect(host.innerHTML).not.toMatch(UUID_RE)

    // 场景 B：英文可编辑态 + 后端返回 501 未接入 -> 诚实展示未接入提示，绝不伪造 saved，完整保留输入，且所有按钮具备 min-h-11
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
        const method = (init?.method ?? 'GET').toUpperCase()
        if (method === 'PUT' || method === 'POST' || method === 'DELETE') {
          return Response.json({ code: 'not_implemented' }, { status: 501 })
        }
        return Response.json({ numericFacts: { employee_count: { t: 'number', n: 120 }, founded_year: { t: 'number', n: 2016 } } }, { status: 200 })
      }),
    )

    await mountWithIntl(
      'en',
      h(ProfileBrandWorkbench, {
        locale: 'en',
        workspaceSummary,
        autoFetch: false,
        initialCompanyDraft: {
          companyName: 'Apex Industrial Lighting Ltd.',
          registeredAddress: 'Suite 400, Harbor Park',
          employeeCount: '120',
          foundedYear: '2016',
        },
      }),
    )

    expect(host.textContent ?? '').not.toMatch(/[\u4e00-\u9fff]/)
    const allButtons = Array.from(host.querySelectorAll('button'))
    expect(allButtons.length).toBeGreaterThan(0)
    for (const btn of allButtons) {
      expect(btn.className, `按钮 ${btn.textContent} 必须包含 min-h-11`).toContain('min-h-11')
    }

    const saveCompanyBtn = host.querySelector<HTMLButtonElement>('button[data-action="save-company-profile"]')
    const companyNameInput = host.querySelector<HTMLInputElement>('input[name="companyName"]')
    await act(async () => {
      saveCompanyBtn?.click()
      await flushMicrotasks()
    })
    const companySection = host.querySelector<HTMLElement>('[data-section="company-profile"]')
    expect(companySection?.getAttribute('data-company-unconnected')).toBe('true')
    expect(companySection?.querySelector('[data-company-receipt="saved"]')).toBeNull()
    expect(companyNameInput?.value).toBe('Apex Industrial Lighting Ltd.')
  })
})
