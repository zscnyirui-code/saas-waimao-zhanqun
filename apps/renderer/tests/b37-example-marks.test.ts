// What the publish leaves out or rewrites is what the editor and the publish notices report: one function, one list.
import { describe, expect, it } from 'vitest'
import { FULL_BLOCK_REGISTRY } from '../src/extended-blocks.ts'
import { exampleMarks } from '../src/unfilled-examples.ts'

const block = (type: string, id: string, extra: Record<string, unknown> = {}) => ({
  type,
  props: { ...structuredClone(FULL_BLOCK_REGISTRY.get(type)?.defaults as Record<string, unknown>), id, ...extra },
})
const page = (content: unknown[]) => ({ root: { props: { title: 'Factory' } }, content }) as never

describe('example marks', () => {
  it('names the block the publish leaves out and the fields it does not publish as they are', () => {
    const marks = exampleMarks(page([block('Faq', 'a'), block('Hero', 'b'), block('TeamGrid', 'c')]), 'en')
    expect(marks.find((m) => m.id === 'a')).toMatchObject({ left: true })
    expect(marks.find((m) => m.id === 'b')).toMatchObject({ left: false, fields: expect.arrayContaining(['headline']) })
    expect(marks.find((m) => m.id === 'c')).toMatchObject({ left: true })
  })

  it('says nothing about a block the merchant wrote, or one the merchant hid', () => {
    const own = block('Hero', 'b', { headline: 'LED panels from our plant' })
    expect(exampleMarks(page([own, block('TeamGrid', 'c', { hidden: true })]), 'en')).toEqual([])
  })

  it('looks inside containers', () => {
    const section = block('Section', 's', { children: [block('TeamGrid', 'c')] })
    expect(exampleMarks(page([section]), 'zh-CN').map((m) => m.id)).toContain('c')
  })
})
