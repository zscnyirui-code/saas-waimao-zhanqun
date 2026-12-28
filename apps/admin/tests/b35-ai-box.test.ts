// @vitest-environment happy-dom
// What a member reads about a model-written text: it may hold claims of its own, only the marked values are confirmed, and
// the reference translation may not be whole.
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { describe, expect, it } from 'vitest'
import { AiCheckTick } from '@/components/ai/ai-check-tick'
import { forgetAllAiAnswers, MeteredTextBox } from '@/components/ai/metered-text-box'

describe('the note on a model-written text', () => {
  const mount = async (node: Parameters<ReturnType<typeof createRoot>['render']>[0]) => {
    const host = document.body.appendChild(document.createElement('div'))
    const root = createRoot(host)
    await act(async () => root.render(node))
    return host
  }

  it('the tick says what the member is vouching for', async () => {
    const host = await mount(createElement(AiCheckTick, { locale: 'en', checked: false, onChange: () => {} }))
    for (const word of ['every sentence', 'promises', 'prices', 'origin', 'certificate']) expect(host.textContent).toContain(word)
  })

  it('warns, marks the confirmed values and says when to have the translation read', async () => {
    const answer = {
      status: 'ok' as const,
      preview: 'The beam angle is 60 degrees. We love our 60 degrees.',
      spans: [[18, 28]] as [number, number][],
      confirmed: ['60 degrees'],
      translationDoubt: true,
      warnings: ['可在户外使用。'],
    }
    const host = await mount(
      createElement(MeteredTextBox, { locale: 'en', status: { state: 'ready', upTo: null, price: null }, label: 'Write', run: async () => answer }),
    )
    await act(async () => host.querySelector<HTMLButtonElement>('button')?.click())
    expect(host.querySelector('[data-ai-warning]')?.textContent).toContain('every sentence')
    expect([...host.querySelectorAll('mark[data-ai-value]')].map((m) => m.textContent)).toEqual(['60 degrees'])
    expect(host.querySelector('[data-ai-translation-doubt]')?.textContent).toContain('may be incomplete')
    expect(host.querySelector('[data-ai-warnings]')?.textContent).toContain('可在户外使用。')
  })

  it('sign-out leaves no paid answer in the tab', () => {
    sessionStorage.setItem('ai-reply:x', '1')
    sessionStorage.setItem('ai:ai-draft:p:en', '1')
    sessionStorage.setItem('other', '1')
    forgetAllAiAnswers()
    expect(Object.keys(sessionStorage)).toEqual(['other'])
    sessionStorage.clear()
  })
})
