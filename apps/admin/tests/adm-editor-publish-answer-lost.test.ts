// The answer to a publish can be lost after the site went live. What is live on the server decides what the editor says.
import { afterEach, expect, it, vi } from 'vitest'
import { findReleaseSince, waitForRelease } from '@/app/editor/publish-check'

const SERVER_NOW = '2026-12-30T11:00:30.000Z'
const snapshot = (publishedAt: string | null, current = 'r2') =>
  Response.json(
    {
      publicHost: 'shop.example.test',
      site: { currentReleaseId: current },
      releases: [
        { id: 'r2', version: 2, status: 'LIVE', publishedAt },
        { id: 'r1', version: 1, status: 'SUPERSEDED', publishedAt: '2026-12-30T11:00:20.000Z' },
      ],
    },
    { headers: { date: new Date(SERVER_NOW).toUTCString() } },
  )
const answer = (...responses: (Response | Error)[]) => {
  const fetcher = vi.fn(async () => {
    const next = responses.shift() ?? new Error('no answer left')
    if (next instanceof Error) throw next
    return next
  })
  vi.stubGlobal('fetch', fetcher)
  return fetcher
}
afterEach(() => vi.unstubAllGlobals())

it('finds the version that went live since the publish began, by the clock of the server', async () => {
  // this device's own clock plays no part: only how long ago the publish began
  answer(snapshot('2026-12-30T11:00:10.000Z'))
  expect(await findReleaseSince(() => 25_000)).toEqual({
    known: true,
    release: { releaseId: 'r2', version: 2, publishedAt: '2026-12-30T11:00:10.000Z', hostname: 'shop.example.test' },
  })
})

it('does not take an older version for this publish', async () => {
  answer(snapshot('2026-12-30T10:59:00.000Z'), snapshot(null), snapshot('2026-12-30T11:00:10.000Z', 'r9'))
  for (let i = 0; i < 3; i++) expect(await findReleaseSince(() => 25_000)).toEqual({ known: true, release: null })
})

it('does not claim to know when the server cannot be asked', async () => {
  answer(new Error('offline'), new Response('gateway timeout', { status: 504 }), Response.json({ site: null, releases: [] }))
  for (let i = 0; i < 3; i++) expect(await findReleaseSince(() => 25_000)).toEqual({ known: false })
})

it('asks again while the server may still be at work, and gives up in the end', async () => {
  const fetcher = answer(new Error('offline'), snapshot('2026-12-30T10:59:00.000Z'), snapshot('2026-12-30T11:00:10.000Z'))
  expect((await waitForRelease(() => 25_000, [1, 1, 1]))?.releaseId).toBe('r2')
  expect(fetcher).toHaveBeenCalledTimes(3)
  answer(new Error('offline'), new Error('offline'))
  expect(await waitForRelease(() => 25_000, [1])).toBeNull()
})
