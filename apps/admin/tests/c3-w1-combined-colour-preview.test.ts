// @vitest-environment happy-dom
// Trial merge of Wave 1: a colour that could not be stored (#2299), then Preview of a real site, which saves first and shows
// that saved version (#2298). The stored colours are shown, the note says so, and the preview is not called outdated at once.
import { act } from 'react'
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest'
import copy from '@/app/editor/window-messages/en.json'
import { resetReads } from './c3-pr2299-review1-reads.ts'
import {
  closeDb,
  eventually,
  GOOD,
  MAIN,
  newShop,
  onCanvas,
  openDb,
  openShop,
  own,
  painted,
  pick,
  press,
  serveRoutes,
  showLooks,
  storedColours,
} from './c3-pr2299-review1-shop.ts'
import { closeEditor, loadParts, settle } from './c3-pr2299-window.ts'

const env = vi.hoisted(() => ({ session: { tenantId: '', userId: '' }, getDb: vi.fn() }))
vi.mock('@/server/db', () => ({ getDb: env.getDb }))
vi.mock('@/server/session', () => ({ currentSession: async () => env.session, requireSession: async () => env.session }))
vi.mock('next-intl/server', () => ({ getLocale: async () => 'en', getTranslations: async () => (key: string) => key }))
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: vi.fn(), push: vi.fn(), replace: vi.fn() }) }))
vi.mock('@/app/editor/actions', async (original) => {
  const real = await original<typeof import('@/app/editor/actions')>()
  const { answered } = await import('./c3-pr2299-review1-reads.ts')
  return {
    ...real,
    saveThemeAction: async () => {
      throw new Error('offline')
    },
    loadThemeAction: (...args: []) => answered(() => real.loadThemeAction(...args)),
  }
})
vi.mock('@/app/editor/publish-action', () => ({ publishReleaseAction: vi.fn() }))

beforeAll(async () => {
  env.getDb.mockResolvedValue(await openDb())
  await loadParts()
}, 120_000)
beforeEach(async () => {
  await serveRoutes()
})
afterEach(async () => {
  resetReads()
  await closeEditor()
  vi.unstubAllGlobals()
})
afterAll(closeDb)

it('previews a real site with the stored colours, says that the new one was not saved, and is not outdated at once', async () => {
  const shop = await newShop('trial-preview')
  env.session = shop.owner
  await openShop(shop)
  await showLooks()
  await act(async () => pick(MAIN, GOOD))
  // asked for while the colour still waits to be stored
  await press('preview')
  const frame = () => document.querySelector<HTMLIFrameElement>('iframe[sandbox="allow-scripts allow-forms"][srcdoc]')
  await eventually(() => frame() !== null, 'the preview', 10_000)
  await settle(500)
  const primary = /--color-primary:\s*(#[0-9a-fA-F]{6})/.exec(frame()?.getAttribute('srcdoc') ?? '')?.[1]?.toLowerCase()
  expect({ primary, canvas: onCanvas(), swatch: painted(MAIN) }).toEqual({ primary: own.primary, canvas: own.primary, swatch: own.primary })
  expect(await storedColours(shop)).toEqual({})
  expect(frame()?.closest('dialog')?.textContent).toContain(copy.colourNotPreviewed)
  // the version that was saved for the preview is named, so this is the preview of the real site
  expect(Number(document.querySelector('[data-preview-version]')?.getAttribute('data-preview-version'))).toBeGreaterThan(0)
  expect(document.querySelector('[data-preview-stale]')).toBeNull()
}, 60_000)
