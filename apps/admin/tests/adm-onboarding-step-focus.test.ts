// @vitest-environment happy-dom
// A3-01：仅通过本地上下步按钮切换真实向导；不打开链接、选文件、确认事实、生成草稿或发布。
// 断网浏览器另验 Enter、Space 以及 Tab 的原生行为；这里检验焦点归属和顺序起点。
import { act, createElement as h, StrictMode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { IndustryDirectory } from '@/app/onboarding/industry-directory'
import en from '@/app/onboarding/messages/en.json'
import zh from '@/app/onboarding/messages/zh-CN.json'
import { OnboardingWizard } from '@/app/onboarding/onboarding-wizard'

let root: Root
let host: HTMLDivElement
let before: HTMLButtonElement
const network = vi.fn<typeof fetch>()
const steps = ['industry', 'upload', 'capture', 'theme', 'generate', 'launch'] as const
type Step = (typeof steps)[number]
const titles = { industry: 'l09', upload: 'l04', capture: 'l12', theme: 'l10', generate: 'l05', launch: 'l11' } as const
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('fetch', network.mockReset().mockRejectedValue(Error('Unexpected request')))
  before = document.createElement('button')
  host = document.createElement('div')
  document.body.append(before, host)
  root = createRoot(host)
  before.focus()
})
afterEach(async () => {
  await act(async () => root.unmount())
  host.remove()
  before.remove()
  vi.unstubAllGlobals()
  expect(network).not.toHaveBeenCalled()
})
function get<T extends HTMLElement = HTMLElement>(selector: string, scope: ParentNode = host): T {
  const el = scope.querySelector<T>(selector)
  if (!el) throw Error('Missing ' + selector)
  return el
}
function active(step: Step) {
  expect(host.querySelectorAll('[data-onboarding-step]')).toHaveLength(1)
  return get('[data-onboarding-step=' + step + ']')
}
async function press(control: HTMLButtonElement | HTMLInputElement) {
  expect(control.disabled).toBe(false)
  await act(async () => control.focus())
  expect(document.activeElement === control).toBe(true)
  await act(async () => control.click())
}
const next = () => press(get<HTMLButtonElement>('[data-onboarding-action=next]'))
for (const locale of ['zh-CN', 'en'] as const) {
  const copy = locale === 'en' ? en : zh
  async function render() {
    const directory = h(IndustryDirectory, { locale })
    await act(async () => root.render(h(StrictMode, null, h(OnboardingWizard, { locale, directory }))))
  }
  function heading(step: Step) {
    const section = active(step)
    const title = get('h2', section)
    expect(title.textContent).toBe(copy[titles[step]].title)
    expect(title.closest('[hidden],[inert],[aria-hidden=true]')).toBeNull()
    expect(document.activeElement === title, 'Focus should move to the active step heading: ' + step).toBe(true)
    expect(title.tabIndex).toBe(-1)
    const first = Array.from(section.querySelectorAll<HTMLElement>('input,button,a[href],select,textarea')).find(
      (el) => el.tabIndex >= 0 && !el.matches(':disabled') && !el.closest('[hidden],[inert]'),
    )
    if (!first) throw Error('Missing next keyboard control')
    expect(title.compareDocumentPosition(first) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  }
  async function previous() {
    const back = Array.from(host.querySelectorAll('footer button')).find((btn) => btn.textContent === copy.actions.prev)
    if (!(back instanceof HTMLButtonElement)) throw Error('Missing previous step')
    await press(back)
  }
  async function advance(index: number) {
    await render()
    for (let i = 0; i < index; i++) await next()
  }
  it.each(steps.slice(1))(locale + '：前进到 %s 后定位可见的当前标题，不额外占用 Tab 停靠点', async (step) => {
    await advance(steps.indexOf(step))
    heading(step)
  })
  it.each(steps.slice(0, -1))(locale + '：返回 %s 后定位重新挂载的标题', async (step) => {
    await advance(steps.indexOf(step) + 1)
    await previous()
    heading(step)
  })
  it(locale + '：首屏、重渲染和同一步选项变化均不抢焦点', async () => {
    await render()
    expect(document.activeElement === before).toBe(true)
    const option = get<HTMLButtonElement>('button[aria-pressed=false]', active('industry'))
    await press(option)
    expect(document.activeElement === option).toBe(true)
    await render()
    expect(document.activeElement === option).toBe(true)
  })
  it(locale + '：行业目录在途和结束不触发换步定位', async () => {
    await render()
    expect(network).not.toHaveBeenCalled()
    let resolve!: (r: Response) => void
    const directory = vi.fn<typeof fetch>().mockReturnValueOnce(
      new Promise<Response>((done) => {
        resolve = done
      }),
    )
    vi.stubGlobal('fetch', directory)
    const toggle = get<HTMLButtonElement>('button[aria-expanded=false]', active('industry'))
    await press(toggle)
    expect(directory).toHaveBeenCalledTimes(1)
    expect(document.activeElement === toggle).toBe(true)
    const option = get<HTMLButtonElement>('button[aria-pressed=false]', active('industry'))
    await act(async () => option.focus())
    await act(async () => resolve(Response.json({ packs: [], nextCursor: null })))
    expect(document.activeElement === option).toBe(true)
    expect(directory).toHaveBeenCalledTimes(1)
    expect(toggle.getAttribute('aria-expanded')).toBe('true')
  })
  it(locale + '：第一步校验被拒绝时仍定位具体语言，不能跳步或回到标题', async () => {
    await render()
    const boxes = active('industry').querySelectorAll<HTMLInputElement>('input[type=checkbox]')
    const first = boxes[0],
      second = boxes[1]
    if (!first || !second) throw Error('Missing language fields')
    await press(first)
    await press(second)
    await next()
    expect(get('[role=alert]', active('industry')).textContent).toBe(copy.l09.localeError)
    expect(document.activeElement === first).toBe(true)
  })
  it(locale + '：第二步仅编辑不定位标题；校验受阻仍保留输入和具体字段焦点', async () => {
    await advance(1)
    const field = get<HTMLInputElement>('[data-onboarding-field=source-url]', active('upload'))
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set
    if (!setter) throw Error('Missing setter')
    await act(async () => {
      field.focus()
      setter.call(field, 'sample')
      field.dispatchEvent(new Event('input', { bubbles: true }))
    })
    expect(document.activeElement === field).toBe(true)
    await next()
    expect(get('[role=alert]', active('upload')).textContent).toBe(copy.l04.urlError)
    expect(document.activeElement === field).toBe(true)
    expect(field.value).toBe('sample')
  })
}
