// The CSS build keeps only the last of the two spellings of backdrop-filter: the standard one has to be it.
import { readFileSync } from 'node:fs'
import { expect, it } from 'vitest'

it('writes the prefixed backdrop-filter before the standard one', () => {
  const css = readFileSync(new URL('../src/app/editor/editor-window.css', import.meta.url), 'utf8')
  const lines = [...css.matchAll(/^\s*(-webkit-)?backdrop-filter:/gm)].map((match) => (match[1] ? 'prefixed' : 'standard'))
  expect(lines).toEqual(['prefixed', 'standard', 'prefixed', 'standard'])
})
