// The receipt after a publish links to the public address, on a platform subdomain as much as on a custom domain.
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import en from '@/app/onboarding/preflight/messages.en.json'
import { PostPublishDonePanel } from '@/app/onboarding/preflight/post-publish-done-panel'

const release = { id: '11111111-1111-4111-8111-111111111111', version: 1, publishedAt: '2026-01-01T00:00:00Z', createdAt: '2026-01-01T00:00:00Z' }
const render = (liveHostname: string | null) =>
  renderToStaticMarkup(
    createElement(PostPublishDonePanel, {
      copy: en,
      release: release as never,
      liveHostname,
      todos: [],
      isRefreshingTodos: false,
      onRefreshTodos: () => {},
      onBackToChecklist: () => {},
    }),
  )

describe('first publish receipt', () => {
  it('links to the live address', () => {
    expect(render('acme.example.test')).toContain('href="https://acme.example.test"')
  })

  it('shows no link while the address is unknown', () => {
    expect(render(null)).not.toContain('href="https://')
  })
})
