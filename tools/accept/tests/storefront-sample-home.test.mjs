// STOREFRONT:/ : the public storefront home is a labelled sample with no inquiry form and a sign-up link.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { buildSampleCompileInput, compileSampleRelease, SIGN_UP_URL } from '../../../infra/deploy/storefront-sample.mjs'

const artifact = compileSampleRelease(buildSampleCompileInput({ releaseId: 'sample-test', baseUrl: 'https://storefront.residential-agent.com' }))
const pages = Object.entries(artifact.files)
  .filter(([path]) => path.endsWith('.html'))
  .map(([path, file]) => ({ path, html: String(file.content) }))

test('every sample page says it is a sample, links to sign-up and has no way to send an inquiry', () => {
  assert.ok(pages.length >= 8, pages.map((p) => p.path).join())
  assert.doesNotMatch(artifact.files['sitemap.xml'].content, /inquiry/)
  for (const { path, html } of pages) {
    assert.ok(/Sample website\.|示例网站。/.test(html), path)
    assert.ok(html.includes(`href="${SIGN_UP_URL}"`), path)
    assert.ok(!/<form|\/_api\/inquiry|#inquiry|mailto:/.test(html), path)
    assert.ok(!/ISO 9001|Co\., Ltd|sales@/.test(html), path)
    assert.ok(html.includes('noindex'), path)
  }
})

test('the storefront service publishes this sample on the public host names', () => {
  const entry = readFileSync(new URL('../../../infra/deploy/storefront-entry.mjs', import.meta.url), 'utf8')
  assert.match(entry, /buildSampleCompileInput/)
  assert.doesNotMatch(entry, /Architectural Lighting/)
})
