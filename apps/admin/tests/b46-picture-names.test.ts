import type { PageData } from '@platform/sitespec'
import { describe, expect, it } from 'vitest'
import { applyBlockImageEdit } from '../src/editor/mobile-simple'
import { keptFileName } from '../src/server/asset-name'

const fileName = 'PRIVATE-cost-38USD.png'
const page = (alt: string) =>
  ({
    root: { props: {} },
    content: [{ type: 'Hero', props: { id: 'hero-1', media: { kind: 'image', image: { assetId: 'old', alt } } } }],
    zones: {},
  }) as unknown as PageData
const image = (data: PageData) => (data.content[0]?.props as unknown as { media: { image: { assetId: string; alt: string } } }).media.image
const photo = (alt?: string) =>
  ({ assetId: 'new', label: fileName, origin: 'UPLOADED', ...(alt === undefined ? {} : { alt }) }) as unknown as Parameters<
    typeof applyBlockImageEdit
  >[3]

describe('a picture changed in the phone editor', () => {
  it('never takes its file name as the public description', () => {
    expect(image(applyBlockImageEdit(page(''), 'hero-1', 'media', photo(), 'en'))).toEqual({ assetId: 'new', alt: '' })
  })
  it('keeps the description already written, and takes the one of the picture when it has one', () => {
    expect(image(applyBlockImageEdit(page('Our factory'), 'hero-1', 'media', photo(), 'en')).alt).toBe('Our factory')
    expect(image(applyBlockImageEdit(page('Our factory'), 'hero-1', 'media', photo('Assembly hall'), 'en')).alt).toBe('Assembly hall')
  })
})

it('a long file name is not cut through the middle of a character', () => {
  const kept = keptFileName(`${'a'.repeat(159)}😀.png`)
  expect(kept).toBe(`${'a'.repeat(159)}😀`)
})
