// @vitest-environment happy-dom
// I7-WWW-SIGNUP-HANDOFF (UI-WW-03) 独立验收测试（J2-03 测试先行）：
// 覆盖：
//   1. buildSignupHandoffUrl 纯函数安全校验：仅允许 http/https adminUrl（防 javascript:/data:/开放重定向），固定落点至真实存在的 /login（非 404/405），
//      仅透传合法 invite、白名单 locale（zh-CN/en）与白名单归因参数（utm_source/utm_medium/utm_campaign/utm_content/utm_term/ref），绝不把邮箱/公司明文拼入 URL
//   2. JoinFunnel 交互闭环：校验失败留原表单聚焦首错且不展示交接卡；预检通过展示双语下一步交接卡（保留唯一 [role="status"] 与原预检文案，
//      不声称已开户/发信，零网络请求与零本地存储），编辑任意字段立即撤销交接卡；全部按钮与链接均具备 min-h-11（>=44px）
//   3. 双语首页（WwwLanding）到 /join 入口链路畅通，/join 路由转发白名单来源参数且英文零中文残留

import { existsSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { act, createElement as h, StrictMode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { JoinFunnel } from '@/components/join-funnel'
import { buildSignupHandoffUrl, pickAttributionParams, resolveSafeAdminLoginUrl } from '@/components/join-handoff'
import en from '@/components/messages/en.json'
import zhCN from '@/components/messages/zh-CN.json'
import { WwwLanding } from '@/components/www-landing'

const here = dirname(fileURLToPath(import.meta.url))
const WWW_SRC = join(here, '../src')

let host: HTMLDivElement
let root: Root
const blocked = vi.fn()

beforeEach(() => {
  blocked.mockReset()
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('fetch', blocked)
  vi.spyOn(XMLHttpRequest.prototype, 'send').mockImplementation(blocked)
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})

afterEach(async () => {
  await act(async () => root.unmount())
  host.remove()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  expect(blocked).not.toHaveBeenCalled()
  expect(localStorage.length + sessionStorage.length).toBe(0)
})

async function setInput(id: string, value: string) {
  const el = host.querySelector<HTMLInputElement>(`#${id}`)
  if (!el) throw new Error(`Missing #${id}`)
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set
  if (!setter) throw new Error('Missing input setter')
  await act(async () => {
    setter.call(el, value)
    el.dispatchEvent(new Event('input', { bubbles: true }))
  })
}

async function submitJoin() {
  const btn = host.querySelector<HTMLButtonElement>('button[type="submit"]')
  if (!btn) throw new Error('Missing submit button')
  await act(async () => btn.click())
}

describe('I7-WWW-SIGNUP-HANDOFF · buildSignupHandoffUrl 纯函数安全与隐私守卫', () => {
  it('安全拼接真实存在的 /login 落点，透传合法邀请码与白名单 utm/ref 参数，并剔除邮箱/公司等非白名单字段', () => {
    const url = buildSignupHandoffUrl('https://admin.example.invalid/custom-ignore?old=1#hash', {
      inviteCode: ' INV-2026-88 ',
      locale: 'en',
      searchParams: {
        utm_source: 'google',
        utm_medium: 'cpc',
        utm_campaign: 'launch',
        utm_content: 'hero-cta',
        utm_term: 'led-factory',
        ref: 'partner-a',
        email: 'owner@secret.invalid',
        company: 'Secret Co',
        redirect: 'https://evil.invalid',
      },
    })

    expect(url).not.toBeNull()
    const parsed = new URL(url ?? '')
    expect(parsed.origin).toBe('https://admin.example.invalid')
    expect(parsed.pathname).toBe('/login')
    expect(parsed.searchParams.get('invite')).toBe('INV-2026-88')
    expect(parsed.searchParams.get('locale')).toBe('en')
    expect(parsed.searchParams.get('utm_source')).toBe('google')
    expect(parsed.searchParams.get('utm_medium')).toBe('cpc')
    expect(parsed.searchParams.get('utm_campaign')).toBe('launch')
    expect(parsed.searchParams.get('utm_content')).toBe('hero-cta')
    expect(parsed.searchParams.get('utm_term')).toBe('led-factory')
    expect(parsed.searchParams.get('ref')).toBe('partner-a')
    expect(parsed.searchParams.has('email')).toBe(false)
    expect(parsed.searchParams.has('company')).toBe(false)
    expect(parsed.searchParams.has('redirect')).toBe(false)
    expect(url).not.toContain('secret.invalid')
  })

  it('拒绝 javascript:/data:/开放重定向/非法 URL，且非法邀请码不写入 invite 参数', () => {
    for (const unsafe of ['javascript:alert(1)', 'data:text/html,<h1>x</h1>', 'vbscript:msgbox(1)', '//evil.invalid/login', 'not-a-url', '']) {
      expect(buildSignupHandoffUrl(unsafe, { inviteCode: 'INV-2026-88', locale: 'zh-CN' }), unsafe).toBeNull()
      expect(resolveSafeAdminLoginUrl(unsafe), unsafe).toBeNull()
    }

    const withBadInvite = buildSignupHandoffUrl('http://localhost:3100', {
      inviteCode: 'bad<script>',
      locale: 'zh-CN',
      searchParams: new URLSearchParams('utm_source=test&email=leak@example.invalid'),
    })
    expect(withBadInvite).not.toBeNull()
    const parsed = new URL(withBadInvite ?? '')
    expect(parsed.pathname).toBe('/login')
    expect(parsed.searchParams.has('invite')).toBe(false)
    expect(parsed.searchParams.get('utm_source')).toBe('test')
    expect(parsed.searchParams.has('email')).toBe(false)
  })

  it('pickAttributionParams 仅提取白名单 utm_* 与 ref 键', () => {
    const picked = pickAttributionParams({
      utm_source: ['test', 'second'],
      utm_campaign: 'launch',
      email: 'drop@example.invalid',
      foo: 'bar',
    })
    expect(picked).toEqual({ utm_source: 'test', utm_campaign: 'launch' })
  })
})

describe('I7-WWW-SIGNUP-HANDOFF · JoinFunnel 双语交接闭环与 44px 触控高度', () => {
  it.each(['zh-CN', 'en'] as const)(
    '%s：校验失败留原表单不显示交接卡；预检通过展示安全交接卡（不含邮箱、不假称开户）且所有链接/按钮 >=44px',
    async (locale) => {
      await act(async () => {
        root.render(
          h(
            StrictMode,
            null,
            h(JoinFunnel, {
              locale,
              adminUrl: 'https://admin.example.invalid/',
              attributionParams: { utm_source: 'test', utm_campaign: 'launch' },
            }),
          ),
        )
      })

      // 初始与校验失败均不展示交接卡
      expect(host.querySelector('[data-signup-handoff-card]')).toBeNull()
      await submitJoin()
      expect(host.querySelector('[data-signup-handoff-card]')).toBeNull()
      expect(document.activeElement).toBe(host.querySelector('#join-company'))

      // 全部交互链接与提交按钮具备 min-h-11（>=44px）
      for (const el of host.querySelectorAll('a, button')) {
        expect(el.className, `控件应具备 min-h-11：${el.textContent}`).toContain('min-h-11')
      }

      // 填全合法信息提交预检
      await setInput('join-company', 'Luminex Lighting Co.')
      await setInput('join-email', 'private-owner@luminex.invalid')
      await setInput('join-invite', 'INV-2026-88')
      await submitJoin()

      // 保留唯一 [role="status"] 与原预检文案，兼容既有锁测
      const statuses = host.querySelectorAll('[role="status"]')
      expect(statuses).toHaveLength(1)
      expect(statuses[0]?.textContent).toBe((locale === 'en' ? en : zhCN).join.precheckReady)

      // 交接卡展示安全 /login 链接（带 invite 与 utm，不含明文邮箱/公司）
      const card = host.querySelector('[data-signup-handoff-card="true"]')
      expect(card).toBeTruthy()
      const continueLink = card?.querySelector<HTMLAnchorElement>('a[data-action="continue-to-console"]')
      expect(continueLink).toBeTruthy()
      expect(continueLink?.className).toContain('min-h-11')

      const href = continueLink?.getAttribute('href') ?? ''
      const parsed = new URL(href)
      expect(parsed.origin).toBe('https://admin.example.invalid')
      expect(parsed.pathname).toBe('/login')
      expect(parsed.searchParams.get('invite')).toBe('INV-2026-88')
      expect(parsed.searchParams.get('utm_source')).toBe('test')
      expect(parsed.searchParams.get('utm_campaign')).toBe('launch')
      expect(parsed.searchParams.get('locale')).toBe(locale)
      expect(href).not.toContain('private-owner')
      expect(href).not.toContain('Luminex')

      if (locale === 'en') {
        expect(host.textContent).not.toMatch(/[\u4e00-\u9fff]/)
      }

      // 编辑任意字段立即撤销交接卡
      await setInput('join-invite', 'INV-2026-99')
      expect(host.querySelector('[data-signup-handoff-card]')).toBeNull()
    },
  )

  it('双语首页到 /join 入口可达，且 /join/page.tsx 读取 searchParams 透传白名单参数', () => {
    for (const locale of ['zh-CN', 'en'] as const) {
      const homeHtml = renderToStaticMarkup(
        h(WwwLanding, {
          locale,
          adminUrl: 'https://admin.example.invalid',
          skipToContentLabel: locale === 'en' ? 'Skip to content' : '跳到正文',
          languageSwitcher: null,
        }),
      )
      expect(homeHtml).toContain('href="/join"')
    }

    const joinPageSrc = readFileSync(join(WWW_SRC, 'app/join/page.tsx'), 'utf8')
    expect(joinPageSrc).toContain('searchParams')
    expect(joinPageSrc).toContain('pickAttributionParams')
    expect(existsSync(join(WWW_SRC, 'components/join-handoff.ts'))).toBe(true)
  })
})
