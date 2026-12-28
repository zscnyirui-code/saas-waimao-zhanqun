// @vitest-environment happy-dom
// Batch 39: what the next publish will say is on screen wherever a publish is started or scheduled, and never in the way.

import { readFileSync } from 'node:fs'
import path from 'node:path'
import { act, createElement as h } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { SiteReleasesConsole } from '@/app/site/releases/site-releases-console'

const WORDS = 'The certificate CE is on your live site and its check is waiting. If you publish now, it leaves the site.'
const snapshot = { site: { id: 's', defaultLocale: 'en', locales: ['en'], currentReleaseId: null, draftPageCount: 1 }, releases: [] }
const schedule = { canManage: true, runnerAlive: true, runnerLastRunAt: null, timeZone: 'UTC', items: [] }

describe('b39 pre-publish notices on /site/releases', () => {
  let host: HTMLDivElement
  let root: Root
  const asked: string[] = []
  beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    asked.length = 0
    host = document.createElement('div')
    document.body.append(host)
    root = createRoot(host)
  })
  afterEach(async () => {
    await act(async () => root.unmount())
    host.remove()
    vi.unstubAllGlobals()
  })

  async function open(answer: () => Response, locale = 'en') {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) => {
        asked.push(String(url))
        return String(url).includes('draftChecks') ? answer() : new Response('{}', { status: 200 })
      }),
    )
    await act(async () =>
      root.render(h(SiteReleasesConsole, { locale, initialSnapshot: snapshot, initialSchedule: schedule, canPublish: true, askDraftNotices: true } as never)),
    )
    await act(async () => new Promise((resolve) => setTimeout(resolve, 0)))
    const publish = host.querySelector('[data-release-action="publish"]') as HTMLButtonElement
    return { publish, lists: [...host.querySelectorAll('[data-draft-notices]')].map((node) => node.textContent ?? '') }
  }

  it('shows them by the publish button and by the schedule form, before any click', async () => {
    const answer = { draftLeftOut: [{ text: WORDS, href: '/facts' }], draftFindings: [{ message: 'Page / names UL.', fixUrl: '/editor' }] }
    const page = await open(() => new Response(JSON.stringify(answer), { status: 200 }))
    expect(page.lists).toHaveLength(2)
    for (const list of page.lists) {
      expect(list).toContain(WORDS)
      expect(list).toContain('Page / names UL.')
    }
    expect(page.publish.disabled).toBe(false)
    expect(asked.filter((url) => url.includes('draftChecks'))).toEqual(['/api/releases?draftChecks=en'])
  })

  it.each([
    ['en', 'could not be loaded'],
    ['zh-CN', '没有读到'],
  ])('%s: says so when they cannot be read, and publishing stays open', async (locale, words) => {
    const page = await open(() => new Response('{}', { status: 500 }), locale)
    expect(page.lists[0]).toContain(words)
    expect(page.publish.disabled).toBe(false)
  })
})

// The screens show the notices only where their page asks for them: the release and mobile pages do. The editor cannot:
// a locked test fixes what its page reads and requests on open.
describe('b39 pages that start a publish', () => {
  it.each([
    ['app/site/releases/page.tsx', 'askDraftNotices'],
    ['app/mobile/page.tsx', 'askDraftNotices'],
    ['app/mobile/approvals/page.tsx', 'askDraftNotices'],
  ])('%s asks for them', (page, words) => {
    expect(readFileSync(path.resolve(import.meta.dirname, '../src', page), 'utf8')).toContain(words)
  })
})
