// STOREFRONT:/ : the public storefront home is a labelled sample with no inquiry form and a sign-up link.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { compileStaticSiteRelease } from '../../../apps/renderer/src/compiler.ts'
import { FULL_BLOCK_REGISTRY } from '../../../apps/renderer/src/extended-blocks.ts'
import { buildSampleCompileInput, SIGN_UP_URL } from '../../../infra/deploy/storefront-sample.mjs'

const artifact = compileStaticSiteRelease(
  buildSampleCompileInput({ releaseId: 'sample-test', baseUrl: 'https://storefront.residential-agent.com' }),
  FULL_BLOCK_REGISTRY,
)
const pages = Object.entries(artifact.files)
  .filter(([path]) => path.endsWith('.html'))
  .map(([path, file]) => ({ path, html: String(file.content) }))

test('every sample page says it is a sample, links to sign-up and has no way to send an inquiry', () => {
  assert.ok(pages.length >= 6, pages.map((p) => p.path).join())
  for (const { path, html } of pages) {
    assert.match(html, /Sample website\.|示例网站。/, path)
    assert.ok(html.includes(`href="${SIGN_UP_URL}"`), path)
    assert.doesNotMatch(html, /<form|\/_api\/inquiry|#inquiry|mailto:/, path)
    assert.doesNotMatch(html, /ISO 9001|Co\., Ltd|sales@/, path)
    assert.match(html, /noindex/, path)
  }
})

test('the storefront service publishes this sample on the public host names', () => {
  const entry = readFileSync(new URL('../../../infra/deploy/storefront-entry.mjs', import.meta.url), 'utf8')
  assert.match(entry, /buildSampleCompileInput/)
  assert.doesNotMatch(entry, /Architectural Lighting/)
})
