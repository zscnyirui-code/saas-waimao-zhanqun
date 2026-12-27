// @vitest-environment happy-dom
// Second browser walk, on the screens: retry after a reload, the reply subject, and a refused attachment download.
import { act, createElement as h, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { InquiryStudioWorkbench } from '@/app/inquiries/studio/inquiry-studio-workbench'
import { InquiryThread } from '@/components/inquiries/inquiry-thread'

const ID = '11111111-1111-4111-8111-111111111199'
let root: Root | null = null
const unmount = async () => {
  await act(async () => root?.unmount())
  root = null
  document.body.innerHTML = ''
}
afterEach(async () => {
  await unmount()
  vi.unstubAllGlobals()
})
const settle = () => act(async () => new Promise((resolve) => setTimeout(resolve, 0)))
async function mount(node: ReactNode) {
  const host = document.body.appendChild(document.createElement('div'))
  root = createRoot(host)
  await act(async () => root?.render(node))
  await settle()
  return host
}
const click = async (selector: string) => {
  await act(async () => document.querySelector<HTMLElement>(selector)?.click())
  await settle()
  await settle()
}

// the page after a reload: the failed draft comes back without an id
const failedSnapshot = (extra: object = {}) =>
  h(InquiryStudioWorkbench, {
    locale: 'en',
    fetchTelemetry: false,
    initialSnapshot: {
      actorRole: 'admin',
      channelConfigured: true,
      initialSelectedInquiryId: ID,
      inquiries: [
        {
          id: ID,
          status: 'NEW',
          isMine: true,
          message: 'hi',
          draft: { id: '', status: 'FAILED', language: 'en', subject: '', body: 'Hello', failureReason: 'provider_rejected:422' },
          ...extra,
        },
      ],
    },
  })

/** Like the database: a key and a draft are each used once. */
function server() {
  const usedKeys = new Set<string>()
  const subjects: string[] = []
  const answers: number[] = []
  let drafts = 0
  vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body ?? '{}'))
    if (url.endsWith('/reply-draft')) {
      subjects.push(body.subject)
      drafts += 1
      return Response.json({ draft: { id: `00000000-0000-4000-8000-${String(drafts).padStart(12, '0')}` } })
    }
    const fresh = !usedKeys.has(body.idempotencyKey)
    usedKeys.add(body.idempotencyKey)
    answers.push(fresh ? 200 : 409)
    return fresh ? Response.json({ outboundMessage: { status: 'SENT', deliveryEnvironment: 'LIVE' } }) : Response.json({ code: 'conflict' }, { status: 409 })
  })
  return { subjects, answers, usedKeys }
}

describe('inquiry walk faults on screen, second walk', () => {
  it('a retry after each reload uses a key of its own draft', async () => {
    const api = server()
    for (let reload = 0; reload < 2; reload += 1) {
      await mount(failedSnapshot())
      await click('[data-studio-action="retry-send"]')
      await unmount()
    }
    expect(api.answers).toEqual([200, 200])
  })

  it.each([
    [{}, 'Re: Your inquiry'],
    [{ subject: 'LED floodlights' }, 'Re: LED floodlights'],
    [{ subject: 'Re: LED floodlights' }, 'Re: LED floodlights'],
  ])('the reply subject comes from the inquiry, never from a placeholder (%o)', async (extra, subject) => {
    const api = server()
    await mount(failedSnapshot(extra))
    await click('[data-studio-action="retry-send"]')
    expect(api.subjects).toEqual([subject])
  })

  it.each([
    ['en', 503, { code: 'external_unavailable' }, /virus scanner is not answering/],
    ['en', 403, { code: 'forbidden', reason: 'infected' }, /did not pass the virus check/],
    ['en', 422, { code: 'validation_failed', reason: 'file_cannot_be_checked' }, /password-protected/],
    ['en', 404, { code: 'not_found' }, /cannot be downloaded/],
    ['zh-CN', 503, { code: 'external_unavailable' }, /病毒扫描暂时没有响应/],
  ])('a refused attachment says why on the page (%s %i)', async (locale, status, body, words) => {
    vi.stubGlobal('fetch', async () => Response.json(body, { status }))
    const host = await mount(
      h(InquiryThread, {
        locale,
        entries: [
          { id: ID, kind: 'buyer', atIso: '2026-12-15T09:00:00.000Z', body: 'hi', attachments: [{ id: 'f1', fileName: 'a.pdf', sizeBytes: 10 }] },
        ] as never,
      }),
    )
    const link = host.querySelector('a[href$="/attachments/f1"]')
    expect(link).not.toBeNull()
    const event = new MouseEvent('click', { bubbles: true, cancelable: true })
    await act(async () => void link?.dispatchEvent(event))
    await settle()
    expect(event.defaultPrevented).toBe(true)
    expect(host.querySelector('[role="alert"]')?.textContent).toMatch(words)
  })
})
