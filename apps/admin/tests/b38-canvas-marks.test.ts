// @vitest-environment happy-dom
// The canvas as Puck really draws it: it hands a block every optional field, empty. The block note says exactly what
// publishing leaves out.
import { Puck } from '@puckeditor/core'
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { afterAll, describe, expect, it } from 'vitest'
import { buildPuckConfig } from '@/editor/puck-config'
import { FULL_BLOCK_REGISTRY } from '../../renderer/src/extended-blocks.ts'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
const el = document.createElement('div')
document.body.append(el)
const root = createRoot(el)
afterAll(async () => {
  // Puck starts a 500 ms timer on mount and never clears it: let it fire while the page still exists
  await act(() => new Promise((done) => setTimeout(done, 600)))
  await act(() => root.unmount())
})

const marked = async (blocks: [type: string, extra?: Record<string, unknown>][]) => {
  const config = buildPuckConfig(FULL_BLOCK_REGISTRY, { locale: 'en', requiredBlockIds: [] })
  const content = blocks.map(([type, extra], i) => ({
    type,
    props: { ...structuredClone(FULL_BLOCK_REGISTRY.get(type)?.defaults as Record<string, unknown>), id: `b-${i}`, ...extra },
  }))
  await act(async () => {
    root.render(createElement(Puck, { key: blocks.join(), config, data: { content, root: { props: {} } } as never, iframe: { enabled: false } }))
  })
  await act(() => new Promise((done) => setTimeout(done, 200)))
  return el.querySelectorAll('[data-example-mark]').length
}

describe('the note on a block', () => {
  it.each(['Announcement', 'Showcase', 'Video', 'GlobalTrade'])('is on an untouched %s', async (type) => {
    expect(await marked([[type]])).toBe(1)
  })
  it('is not on a block that is published: the inquiry form of a new page, a story with its own summary', async () => {
    expect(await marked([['InquiryForm'], ['AboutStory', { title: 'Our plant', summary: 'We build lamps in Johor.' }]])).toBe(0)
  })
})
