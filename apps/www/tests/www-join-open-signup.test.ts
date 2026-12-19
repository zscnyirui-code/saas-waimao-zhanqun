// @vitest-environment happy-dom
// WWW-JOIN-OPEN-SIGNUP 独立验收测试（J2-03 先锁后写；所有者 2026-12-18 裁定，见 docs/ADR/0009、R-145、R-150）：
// 1. 注册不再需要邀请码：/join 只要求公司名称与工作邮箱，邀请码/推荐码一栏选填，留空也能通过预检；
// 2. 填了就校验格式（原邀请码格式或 8 位推荐码，推荐码忽略大小写、空格与连字符），格式不对时清楚标错并聚焦；
// 3. 推荐码随交接链接以 referral=<规范化推荐码> 传给商户后台，不含邮箱/公司明文；原 invite 透传保持不变；
// 4. 支持 /join?ref=CODE（或 ?referral=CODE）预填推荐码，非推荐码格式的 ref 只当来源归因、不预填；
// 5. /join 中英文案不再出现邀请制字样，并标明推荐码选填。
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { act, createElement as h, StrictMode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { JoinFunnel } from '@/components/join-funnel'
import { buildSignupHandoffUrl, parseJoinReferralParam } from '@/components/join-handoff'
import { normalizeJoinReferralCode, validateJoinInput } from '@/components/join-validation'
import en from '@/components/messages/en.json'
import zhCN from '@/components/messages/zh-CN.json'

const localeState = vi.hoisted(() => ({ current: 'zh-CN' as 'zh-CN' | 'en' }))

vi.mock('next-intl/server', () => ({
  getLocale: async () => localeState.current,
  getTranslations: async () => (key: string) => key,
}))
vi.mock('@/app/actions', () => ({ setLocale: vi.fn() }))
vi.mock('@/components/language-switcher', () => ({ LanguageSwitcher: () => h('span', null, 'LANG') }))

const HERE = dirname(fileURLToPath(import.meta.url))
const WWW_SRC = resolve(HERE, '../src')
const ADMIN = 'https://merchant.example.invalid'
const INVITE_ONLY_RE =
  /凭邀请码|邀请码开户|内测开通|内测开户|有效邀请码|invite-only|register with an invitation|valid invitation code|closed onboarding|validate invite/i

interface JoinPageModule {
  default: (props: { searchParams?: Promise<Record<string, string | string[] | undefined>> }) => Promise<ReturnType<typeof h>>
}

let root: Root
let host: HTMLDivElement

beforeEach(() => {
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

function field(id: string): HTMLInputElement {
  const el = host.querySelector<HTMLInputElement>(`#${id}`)
  if (!el) throw new Error(`missing #${id}`)
  return el
}
async function setValue(id: string, value: string) {
  const el = field(id)
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set
  if (!setter) throw new Error('missing setter')
  await act(async () => {
    setter.call(el, value)
    el.dispatchEvent(new Event('input', { bubbles: true }))
  })
}
async function submit() {
  const button = host.querySelector<HTMLButtonElement>('button[type=submit]')
  if (!button) throw new Error('missing submit')
  const guard = (event: Event) => event.preventDefault()
  document.addEventListener('submit', guard)
  try {
    await act(async () => button.click())
  } finally {
    document.removeEventListener('submit', guard)
  }
}
function continueHref(): URL | null {
  const link = host.querySelector<HTMLAnchorElement>('a[data-action="continue-to-console"]')
  return link ? new URL(link.getAttribute('href') ?? '') : null
}

describe('WWW-JOIN-OPEN-SIGNUP · 纯函数', () => {
  it('邀请码/推荐码留空即通过；填了才校验格式', () => {
    expect(validateJoinInput({ company: 'Luminex Lighting Co.', email: 'owner@example.com', inviteCode: '' })).toEqual({
      ok: true,
      errors: { company: false, email: false, inviteCode: false },
    })
    expect(validateJoinInput({ company: 'Luminex Lighting Co.', email: 'owner@example.com', inviteCode: '   ' }).ok).toBe(true)
    expect(validateJoinInput({ company: 'Luminex Lighting Co.', email: 'owner@example.com', inviteCode: 'ab' }).errors.inviteCode).toBe(true)
    expect(validateJoinInput({ company: 'Luminex Lighting Co.', email: 'owner@example.com', inviteCode: '9f3a-c21b' }).ok).toBe(true)
    expect(validateJoinInput({ company: 'Luminex Lighting Co.', email: 'owner@example.com', inviteCode: 'INV-2026-88' }).ok).toBe(true)
    expect(validateJoinInput({ company: '', email: 'bad', inviteCode: '' }).errors).toEqual({ company: true, email: true, inviteCode: false })
  })

  it('推荐码规范化：去空格与连字符、转大写，只接受 8 位十六进制', () => {
    expect(normalizeJoinReferralCode(' 9f3a-c21b ')).toBe('9F3AC21B')
    expect(normalizeJoinReferralCode('9F3A C21B')).toBe('9F3AC21B')
    expect(normalizeJoinReferralCode('INV-2026-88')).toBeNull()
    expect(normalizeJoinReferralCode('9F3AC21')).toBeNull()
    expect(normalizeJoinReferralCode('9F3AC21BA')).toBeNull()
    expect(normalizeJoinReferralCode('')).toBeNull()
    expect(normalizeJoinReferralCode(undefined)).toBeNull()
  })

  it('URL 预填：优先 referral，其次 ref；非推荐码格式的 ref 不预填', () => {
    expect(parseJoinReferralParam({ ref: '9f3a-c21b' })).toBe('9F3AC21B')
    expect(parseJoinReferralParam('?ref=ab12cd34&utm_source=x')).toBe('AB12CD34')
    expect(parseJoinReferralParam(new URLSearchParams({ referral: '11112222', ref: 'AB12CD34' }))).toBe('11112222')
    expect(parseJoinReferralParam({ ref: 'partner-a' })).toBeNull()
    expect(parseJoinReferralParam({ ref: ['ab12cd34', 'ffffffff'] })).toBe('AB12CD34')
    expect(parseJoinReferralParam(undefined)).toBeNull()
  })

  it('交接链接：推荐码写入 referral（规范化），留空不写 invite/referral，原邀请码仍走 invite', () => {
    const withReferral = new URL(buildSignupHandoffUrl(ADMIN, { inviteCode: '9f3a-c21b', locale: 'en' }) ?? '')
    expect(withReferral.pathname).toBe('/login')
    expect(withReferral.searchParams.get('referral')).toBe('9F3AC21B')

    const spaced = new URL(buildSignupHandoffUrl(ADMIN, { inviteCode: '9f3a c21b' }) ?? '')
    expect(spaced.searchParams.get('referral')).toBe('9F3AC21B')

    const empty = new URL(buildSignupHandoffUrl(ADMIN, { inviteCode: '', locale: 'zh-CN' }) ?? '')
    expect(empty.searchParams.has('invite')).toBe(false)
    expect(empty.searchParams.has('referral')).toBe(false)

    const legacy = new URL(buildSignupHandoffUrl(ADMIN, { inviteCode: 'INV-2026-88' }) ?? '')
    expect(legacy.searchParams.get('invite')).toBe('INV-2026-88')
    expect(legacy.searchParams.has('referral')).toBe(false)

    const attributed = new URL(buildSignupHandoffUrl(ADMIN, { inviteCode: '', searchParams: { ref: 'AB12CD34', email: 'x@y.z' } }) ?? '')
    expect(attributed.searchParams.get('ref')).toBe('AB12CD34')
    expect(attributed.searchParams.has('email')).toBe(false)
  })
})

describe.each(['zh-CN', 'en'] as const)('WWW-JOIN-OPEN-SIGNUP · /join %s', (locale) => {
  const copy = (locale === 'en' ? en : zhCN).join

  it('文案无邀请制字样，推荐码一栏标明选填且不是必填控件', () => {
    const html = renderToStaticMarkup(h(JoinFunnel, { locale, adminUrl: ADMIN }))
    expect(html).not.toMatch(INVITE_ONLY_RE)
    for (const key of [
      'eyebrow',
      'title',
      'subtitle',
      'prepValue',
      'inviteLabel',
      'inviteHint',
      'inviteError',
      'submitButton',
      'precheckReady',
      'handoffBody',
    ] as const) {
      expect(copy[key], key).not.toMatch(INVITE_ONLY_RE)
    }
    expect(copy.inviteLabel).toMatch(locale === 'en' ? /optional/i : /选填/)
    expect(copy.inviteLabel).toMatch(locale === 'en' ? /referral/i : /推荐码/)
    expect(html).toMatch(/<input[^>]*id="join-company"[^>]*required/)
    expect(html).toMatch(/<input[^>]*id="join-email"[^>]*required/)
    expect(html).not.toMatch(/<input(?=[^>]*id="join-invite")[^>]*required/)
  })

  it('只填公司和邮箱即可通过预检，交接链接不带 invite/referral', async () => {
    await act(async () => root.render(h(StrictMode, null, h(JoinFunnel, { locale, adminUrl: ADMIN }))))
    await setValue('join-company', 'Sample Lighting Co.')
    await setValue('join-email', 'owner@example.invalid')
    await submit()
    expect(field('join-invite').getAttribute('aria-invalid')).toBe('false')
    expect(host.querySelector('[role="status"]')?.textContent).toBe(copy.precheckReady)
    const href = continueHref()
    expect(href?.pathname).toBe('/login')
    expect(href?.searchParams.has('invite')).toBe(false)
    expect(href?.searchParams.has('referral')).toBe(false)
    expect(href?.toString()).not.toContain('owner%40example.invalid')
  })

  it('填了格式错误的推荐码：标错、聚焦该栏，改为留空后可以继续', async () => {
    await act(async () => root.render(h(StrictMode, null, h(JoinFunnel, { locale, adminUrl: ADMIN }))))
    await setValue('join-company', 'Sample Lighting Co.')
    await setValue('join-email', 'owner@example.invalid')
    await setValue('join-invite', 'ab')
    await submit()
    expect(document.activeElement).toBe(field('join-invite'))
    expect(field('join-invite').getAttribute('aria-invalid')).toBe('true')
    expect(host.querySelector('#join-invite-error')?.textContent).toBe(copy.inviteError)
    await setValue('join-invite', '')
    await submit()
    expect(host.querySelector('[role="status"]')?.textContent).toBe(copy.precheckReady)
  })

  it('initialReferralCode 预填推荐码并随交接链接传 referral', async () => {
    await act(async () => root.render(h(StrictMode, null, h(JoinFunnel, { locale, adminUrl: ADMIN, initialReferralCode: '9F3AC21B' }))))
    expect(field('join-invite').value).toBe('9F3AC21B')
    await setValue('join-company', 'Sample Lighting Co.')
    await setValue('join-email', 'owner@example.invalid')
    await submit()
    expect(continueHref()?.searchParams.get('referral')).toBe('9F3AC21B')
  })
})

describe('WWW-JOIN-OPEN-SIGNUP · /join 路由读取 ?ref= 预填', () => {
  async function renderPage(query: Record<string, string>) {
    localeState.current = 'zh-CN'
    const mod = (await import(/* @vite-ignore */ resolve(WWW_SRC, 'app/join/page.tsx'))) as unknown as JoinPageModule
    const element = await mod.default({ searchParams: Promise.resolve(query) })
    await act(async () => root.render(h(StrictMode, null, element)))
  }

  it('?ref=推荐码 预填（规范化）', async () => {
    await renderPage({ ref: '9f3a-c21b', utm_source: 'merchant_share' })
    expect(field('join-invite').value).toBe('9F3AC21B')
  })

  it('?ref=非推荐码 只做来源归因，不预填', async () => {
    await renderPage({ ref: 'blueprint' })
    expect(field('join-invite').value).toBe('')
  })
})
