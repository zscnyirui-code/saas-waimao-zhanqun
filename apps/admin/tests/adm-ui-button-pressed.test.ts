// @vitest-environment happy-dom
// ADM-UI-BUTTON-PRESSED：Button 3:20，docs/engineering/evidence/design-polish-2026-12-01/after/lib-buttons.png。
// 挂载真实表单与外壳；用替身截断 server action，不发邮件或改会话。按住/松开的浏览器实际绘制另用 Playwright 对照。
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { act, createElement as h, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { LoginForm } from '@/app/login/login-form'
import { AppShell } from '@/components/app-shell'
import { Button } from '@/components/ui/button'

const actions = vi.hoisted(() => ({
  requestCode: vi.fn(async () => ({ step: 'code', email: 'test@example.test' })),
  verifyCode: vi.fn(async () => ({ step: 'code' })),
  signOut: vi.fn(async () => undefined),
  setLocale: vi.fn(async () => undefined),
}))
vi.mock('@/app/login/actions', () => actions)
vi.mock('@/app/actions', () => actions)
vi.mock('next-intl', () => ({ useLocale: () => 'en', useTranslations: () => (key: string) => key }))
vi.mock('next-intl/server', () => ({ getTranslations: async () => (key: string) => key }))
vi.mock('@/server/profile', () => ({ isLocalProfile: () => false }))
vi.mock('@/components/desktop-nav', () => ({ DesktopNavList: () => null }))

const css = readFileSync(join(dirname(fileURLToPath(import.meta.url)), '../src/app/globals.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')
// 测试 DOM 没有实际按键按住状态。用标记表示 :active，令测试 DOM 未实现的 :enabled 仅命中可用的表单控件。
const rules = Array.from(css.matchAll(/([^{}]+)\{([^{}]*)\}/g), ([, selector, declarations]) => ({
  selector: (selector ?? '').trim(),
  declarations: (declarations ?? '').replace(/\s+/g, ''),
})).filter(({ selector }) => selector.includes(':active'))

function pressed(el: Element) {
  el.setAttribute('data-holding', '')
  if (el.matches('button, input, select, textarea') && !el.matches(':disabled')) el.setAttribute('data-form-enabled', '')
  try {
    return rules
      .filter(({ selector }) => el.matches(selector.replaceAll(':active', '[data-holding]').replaceAll(':enabled', '[data-form-enabled]')))
      .map((r) => r.declarations)
      .join(';')
  } finally {
    el.removeAttribute('data-holding')
    el.removeAttribute('data-form-enabled')
  }
}

function expectGuarded(button: HTMLButtonElement, variant: 'primary' | 'outline') {
  expect(button.disabled).toBe(false)
  expect(button.classList.contains('ui-interactive')).toBe(true)
  const style = pressed(button)
  expect(style).toContain(variant === 'primary' ? 'background-color:var(--color-brand-strong)' : 'background-color:var(--color-surface-muted)')
  if (variant === 'outline') expect(style).toContain('border-color:var(--color-line-strong)')
  expect(style).not.toMatch(/(transform|scale|translate|outline|box-shadow|animation|transition):|#[\da-f]{3,8}|rgba?\(/i)
  button.disabled = true
  expect(pressed(button)).toBe('')
  button.disabled = false
  for (const state of ['aria-busy', 'aria-disabled']) {
    button.setAttribute(state, 'true')
    expect(pressed(button)).toBe('')
    button.removeAttribute(state)
  }
  // 同样的样式标记透传给 asChild 链接或输入时也不能带出原生按钮的按压态。
  for (const tag of ['a', 'input']) {
    const other = document.createElement(tag)
    for (const attr of Array.from(button.attributes)) other.setAttribute(attr.name, attr.value)
    button.after(other)
    expect(pressed(other)).toBe('')
    other.remove()
  }
}

let container: HTMLDivElement
let root: Root
beforeEach(() => {
  vi.clearAllMocks()
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
})
afterEach(async () => {
  await act(async () => root.unmount())
  container.remove()
  vi.unstubAllGlobals()
})

async function mount(children: ReactNode) {
  await act(async () => root.render(children))
}
function get<T extends HTMLElement>(selector: string) {
  const el = container.querySelector<T>(selector)
  if (!el) throw new Error(`Expected ${selector}`)
  return el
}
async function submitEmail() {
  const email = get<HTMLInputElement>('input[name=email]')
  email.value = 'test@example.test'
  await act(async () => get<HTMLButtonElement>('button[type=submit]').click())
  expect(actions.requestCode).toHaveBeenCalledTimes(1)
}
async function mountShell() {
  await mount(
    await AppShell({
      current: '/',
      title: 'Home',
      children: h(
        'div',
        null,
        h(Button, { variant: 'outline' }, 'Other'),
        h(Button, { asChild: true, variant: 'outline' }, h('a', { href: '/editor' }, 'Editor')),
        h('button', { type: 'button', className: 'ui-interactive bg-brand' }, 'Editor action'),
      ),
    }),
  )
}

describe('ADM-UI-BUTTON-PRESSED · Button 3:20', () => {
  it('发码与验证两步都有可用态限定的主按钮；输入和换邮箱链接不变', async () => {
    await mount(h(LoginForm, { available: true }))
    expectGuarded(get('button[type=submit]'), 'primary')
    expect(pressed(get('input[name=email]'))).toBe('')
    await submitEmail()
    expectGuarded(get('button[type=submit]'), 'primary')
    expect(pressed(get('input[name=code]'))).toBe('')
    expect(pressed(get('a[href="/login"]'))).toBe('')
  })

  it('发码与登录保持原生表单动作各一次，验证码框仍接收焦点', async () => {
    await mount(h(LoginForm, { available: true }))
    expect(actions.requestCode).not.toHaveBeenCalled()
    await submitEmail()
    const code = get<HTMLInputElement>('input[name=code]')
    expect(document.activeElement).toBe(code)
    code.value = '123456'
    await act(async () => get<HTMLButtonElement>('button[type=submit]').click())
    expect(actions.verifyCode).toHaveBeenCalledTimes(1)
    expect(actions.requestCode).toHaveBeenCalledTimes(1)
  })

  it('语言菜单和退出原生按钮仅可用、非忙碌时显示描边按下态', async () => {
    await mountShell()
    expectGuarded(get('header button[aria-haspopup=menu]'), 'outline')
    expectGuarded(get('header form button[type=submit]'), 'outline')
  })

  it('退出只提交原动作一次；不波及更多抽屉、链接、编辑按钮及其它通用 Button', async () => {
    await mountShell()
    expect(pressed(get('button[aria-haspopup=dialog]'))).toBe('')
    expect(pressed(get('header a[href="/editor"]'))).toBe('')
    const others = container.querySelectorAll('main button, main a')
    expect(others).toHaveLength(3)
    for (const other of others) expect(pressed(other)).toBe('')
    expect(actions.signOut).not.toHaveBeenCalled()
    await act(async () => get<HTMLButtonElement>('header form button[type=submit]').click())
    expect(actions.signOut).toHaveBeenCalledTimes(1)
    expect(actions.setLocale).not.toHaveBeenCalled()
  })

  it('保留键盘焦点框与减弱动效约束，150ms ease-out 不引入缩放或位移', () => {
    expect(css).toMatch(/:focus-visible\s*\{[^}]*outline:\s*2px solid var\(--color-brand\)[^}]*var\(--color-focus-ring\)/)
    const transitions = /\.ui-interactive\s*\{\s*@media\s*\(prefers-reduced-motion:\s*no-preference\)\s*\{([^}]*)\}/.exec(css)?.[1]
    expect(transitions).toContain('background-color 150ms ease-out')
    expect(transitions).toContain('border-color 150ms ease-out')
    expect(transitions).not.toMatch(/transform|scale|translate|\ball\b/)
  })
})
