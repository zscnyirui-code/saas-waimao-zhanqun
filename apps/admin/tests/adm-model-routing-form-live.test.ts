// @vitest-environment happy-dom
// H1-12 /settings/model/routing as the merchant uses it: a saved model the platform stopped offering must not lock the
// form, and there is a way back to the platform standard. The stubbed fetch answers like the task route.
import { act, createElement as h } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const refresh = vi.hoisted(() => vi.fn())
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh }) }))

import { LiveRoutingMatrix } from '@/app/settings/model/routing/live-routing-matrix'
import type { TaskRoute } from '@/server/model-routing-pg'

const OFFERED = ['sg-a', 'sg-b']
const STANDARD = { en: /platform standard/i, 'zh-CN': /平台标准/ } as const
const model = (key: string) => ({ key, label: `${key} (mistral, SG)` })
const assistant = (patch: Partial<TaskRoute> = {}, offered: readonly string[] = OFFERED): TaskRoute => ({
  task: 'assistant',
  source: 'choice',
  primary: model('sg-a'),
  fallback: null,
  options: offered.map((key) => ({ ...model(key), dataRegion: 'SG', refusal: null })),
  ...patch,
})

describe('H1-12 the live routing form', () => {
  let host: HTMLDivElement
  let root: Root
  let offered: readonly string[]
  let refuseWith: { status: number; code: string } | null
  let sent: { method: string; url: string; body: Record<string, unknown> | null }[]

  const show = (route: TaskRoute, { canEdit = true, locale = 'en' as 'en' | 'zh-CN' } = {}) =>
    act(async () => root.render(h(LiveRoutingMatrix, { locale, view: { canEdit, platformConfigured: true, tasks: [route] } })))
  const select = (part: 'primary' | 'fallback') => host.querySelector(`#route-assistant-${part}`) as HTMLSelectElement
  /** A browser fires no change event when the option that is already shown is picked */
  const pick = (part: 'primary' | 'fallback', value: string) =>
    act(async () => {
      const el = select(part)
      if (el.value === value) return
      el.value = value
      el.dispatchEvent(new Event('change', { bubbles: true }))
    })
  const save = () => act(async () => (host.querySelector('button[type="submit"]') as HTMLButtonElement).click())
  const standardButton = (locale: 'en' | 'zh-CN' = 'en') =>
    [...host.querySelectorAll('button')].find((b) => STANDARD[locale].test(b.textContent ?? '')) as HTMLButtonElement | undefined
  const alertText = () => host.querySelector('[role="alert"]')?.textContent ?? null
  const status = () => host.querySelector('[role="status"]')?.textContent

  beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    offered = OFFERED
    refuseWith = null
    sent = []
    refresh.mockClear()
    vi.stubGlobal('fetch', async (url: string, init: { method: string; headers?: Record<string, string>; body?: string }) => {
      const body = init.body ? (JSON.parse(init.body) as Record<string, unknown>) : null
      sent.push({ method: init.method, url, body })
      const answer = (code: number, payload: unknown) => ({ ok: code < 400, status: code, json: async () => payload })
      // Every JSON mutation route of this app refuses a request without a JSON body
      if (!body || init.headers?.['content-type'] !== 'application/json') return answer(400, { code: 'invalid_input' })
      if (refuseWith) return answer(refuseWith.status, { code: refuseWith.code })
      if (init.method === 'DELETE') return answer(200, { task: 'assistant' })
      const keys = [body?.primaryEndpointKey, body?.fallbackEndpointKey].filter((k) => k !== null)
      if (!keys.every((k) => offered.includes(k as string))) return answer(409, { code: 'precondition_failed', reason: 'endpoint_unavailable' })
      return answer(200, { task: 'assistant', confirmedEndpointKey: body?.primaryEndpointKey, fallbackEndpointKey: body?.fallbackEndpointKey })
    })
    host = document.createElement('div')
    document.body.append(host)
    root = createRoot(host)
  })

  afterEach(async () => {
    await act(async () => root.unmount())
    host.remove()
    vi.unstubAllGlobals()
  })

  it('saves a new primary and backup that are offered', async () => {
    await show(assistant())
    await pick('primary', 'sg-b')
    await pick('fallback', 'sg-a')
    await save()
    expect(sent).toEqual([{ method: 'PUT', url: '/api/model-routing/tasks/assistant', body: { primaryEndpointKey: 'sg-b', fallbackEndpointKey: 'sg-a' } }])
    expect(status()).toBe('Saved.')
  })

  it('a saved primary that is no longer offered can be replaced by the only model left', async () => {
    offered = ['sg-b']
    await show(assistant({ primary: model('sg-old') }, offered))
    await pick('primary', 'sg-b')
    await save()
    expect(sent.map((s) => s.body?.primaryEndpointKey)).toEqual(['sg-b'])
    expect(alertText()).toBeNull()
    expect(status()).toBe('Saved.')
  })

  it('a saved backup that is no longer offered does not block saving another primary', async () => {
    await show(assistant({ fallback: model('sg-old') }))
    await pick('primary', 'sg-b')
    await pick('fallback', '')
    await save()
    expect(alertText()).toBeNull()
    expect(sent.map((s) => s.body)).toEqual([{ primaryEndpointKey: 'sg-b', fallbackEndpointKey: null }])
    expect(status()).toBe('Saved.')
  })

  it('goes back to the platform standard, and the form no longer shows the dropped model', async () => {
    await show(assistant())
    const button = standardButton()
    expect(button, 'a button that restores the platform standard').toBeDefined()
    await act(async () => button?.click())
    expect(sent.map((s) => [s.method, s.url])).toEqual([['DELETE', '/api/model-routing/tasks/assistant']])
    expect(refresh).toHaveBeenCalledTimes(1)
    await show(assistant({ source: 'none', primary: null }))
    expect(select('primary').value).toBe('')
    expect(standardButton()).toBeUndefined()
  })

  it('says so when the reset is refused, and keeps the chosen model', async () => {
    refuseWith = { status: 403, code: 'forbidden' }
    await show(assistant())
    const button = standardButton()
    expect(button, 'a button that restores the platform standard').toBeDefined()
    await act(async () => button?.click())
    expect(alertText()).toBe('Not saved. Only the owner or an admin can change models.')
    expect(refresh).not.toHaveBeenCalled()
    expect(select('primary').value).toBe('sg-a')
  })

  it('offers the way back in Chinese too, but not to a member who cannot change models', async () => {
    await show(assistant(), { locale: 'zh-CN' })
    expect(standardButton('zh-CN')).toBeDefined()
    await show(assistant(), { canEdit: false })
    expect(standardButton()).toBeUndefined()
  })
})
