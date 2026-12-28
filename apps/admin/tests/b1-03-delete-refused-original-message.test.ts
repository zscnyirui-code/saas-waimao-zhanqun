// @vitest-environment happy-dom
// B1-03 / B1-13: a refused file that is still a logo cannot be deleted, and the page of original files says what to do first.
// The answer of the route itself is covered in b1-03-upload-scan-refusals-real-flow.test.ts.
import { act, createElement as h } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, expect, it, vi } from 'vitest'

const refresh = vi.hoisted(() => vi.fn())
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh }) }))

import en from '@/app/assets/originals/messages.en.json'
import zhCN from '@/app/assets/originals/messages.zh-CN.json'
import { OriginalsList } from '@/app/assets/originals/originals-list'

afterEach(() => {
  vi.unstubAllGlobals()
  document.body.replaceChildren()
  refresh.mockClear()
})

async function deleteAndRead(copy: typeof en, answer: unknown): Promise<string> {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('fetch', async (_: string, init?: RequestInit) =>
    init?.method === 'DELETE' ? Response.json(answer, { status: 409 }) : Response.json({ affected: [] }),
  )
  const host = document.body.appendChild(document.createElement('div'))
  const view = createRoot(host)
  const file = { id: '11223344-5566-4777-8899-aabbccddeeff', fileName: 'pest.png', sizeBytes: 10, createdAtIso: '2026-12-27T00:00:00.000Z' }
  await act(async () => view.render(h(OriginalsList, { copy, files: [file], canDelete: true })))
  await act(async () => host.querySelector<HTMLButtonElement>('[data-original="pest.png"] button')?.click())
  const confirm = [...host.querySelectorAll<HTMLButtonElement>('dialog button')].find((button) => button.textContent === copy.confirm)
  expect(confirm).toBeDefined()
  await act(async () => confirm?.click())
  const text = host.querySelector('[role="alert"]')?.textContent ?? ''
  await act(async () => view.unmount())
  return text
}

it.each([
  ['en', en, /virus scan refused/i, /choose another logo/i],
  ['zh-CN', zhCN as typeof en, /未通过病毒扫描/, /选择其他标志/],
] as const)('says to choose another logo first (%s)', async (_, copy, why, todo) => {
  const text = await deleteAndRead(copy, { code: 'conflict', error: 'conflict', reason: 'refused_logo_in_use' })
  expect(text).toMatch(why)
  expect(text).toMatch(todo)
  expect(refresh).not.toHaveBeenCalled()
  // any other file in use keeps its own message
  const other = await deleteAndRead(copy, { code: 'conflict', error: 'conflict' })
  expect(other).toBe(copy.inUse)
})
