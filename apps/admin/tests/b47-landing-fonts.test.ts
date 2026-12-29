// A landing page published onto the live release keeps every font file the stylesheet names, not only the preloaded ones.
import { siteFonts } from '@platform/renderer/site-fonts'
import { expect, it } from 'vitest'
import { addLandingPage } from '@/server/campaign-release'

it('brings the whole font set with the landing page', () => {
  const fonts = siteFonts({ heading: 'manrope', body: 'inter' }, ['en', 'ru'])
  if (!fonts) throw new Error('no fonts')
  const compiled = {
    'offer/index.html': { content: `<link rel="stylesheet" href="/assets/site.0123456789ab.css">`, contentType: 'text/html' },
    'assets/site.0123456789ab.css': { content: fonts.css, contentType: 'text/css' },
    ...fonts.files,
    ...fonts.binaryFiles,
  }
  const files = addLandingPage({}, compiled, '/offer', [])
  expect(Object.keys(files).sort()).toEqual(Object.keys(compiled).sort())
})
