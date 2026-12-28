// A product photo in the catalogue is a card's or a row's picture, not the whole screen.
import { describe, expect, it } from 'vitest'
import { compileStaticSiteRelease } from '../src/compiler.ts'
import { buildDemoCompileInput } from '../src/demo-site.ts'
import { FULL_BLOCK_REGISTRY } from '../src/extended-blocks.ts'

const css = Object.entries(compileStaticSiteRelease(buildDemoCompileInput(), FULL_BLOCK_REGISTRY).files)
  .filter(([path]) => path.endsWith('.css'))
  .map(([, file]) => String(file.content))
  .join('\n')

describe('catalogue photos', () => {
  it('keeps a lone product in one column of the grid', () => {
    expect(css).toContain('.block-catalog .card-grid { grid-template-columns: repeat(auto-fill, minmax(min(100%, 220px), 1fr)); }')
  })

  it('gives the photo of a list row a width of its own', () => {
    expect(css).toContain('.catalog-list-item .card-img { inline-size: min(100%, 16rem); }')
  })
})
