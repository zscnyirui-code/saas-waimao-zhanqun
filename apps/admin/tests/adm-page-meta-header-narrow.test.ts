// At 390 px the two header buttons squeezed the page description into a column a few characters wide.
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

const page = readFileSync(new URL('../src/app/seo/page-meta/page.tsx', import.meta.url), 'utf8')

describe('page SEO header on a narrow screen', () => {
  it('gives the title and description the full row, so the buttons wrap below', () => {
    const block = page.match(/<div className="([^"]*)">\s*<h1 /)?.[1]?.split(' ') ?? []
    expect(block).toContain('w-full')
    expect(block).not.toContain('flex-1')
  })
})
