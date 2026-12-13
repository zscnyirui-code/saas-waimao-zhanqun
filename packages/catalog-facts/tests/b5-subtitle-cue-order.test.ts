import { createBrandAndCatalogStudio, createCatalogFactsService } from '@platform/catalog-facts'
import { expect, it } from 'vitest'

const segment = (startSec: number, endSec: number, texts: Readonly<Record<string, string>>) => Object.freeze({ startSec, endSec, texts: Object.freeze(texts) })

// Each synthetic cue has one text line. Compare its times and caption, not how cue IDs are formatted.
function timingsAndCaptions(track: string | undefined) {
  return track
    ?.trimEnd()
    .split(/\r?\n\r?\n/)
    .slice(1)
    .map((cue) => cue.split(/\r?\n/).slice(-2))
}

it('orders WebVTT cues in each locale without changing overlaps, equal starts or the supplied transcript', () => {
  const audit = { async record() {} }
  const catalogFacts = createCatalogFactsService({ audit })
  const studio = createBrandAndCatalogStudio({ catalogFacts, audit })
  const tenantId = 'subtitle-order-fixture'
  const asset = catalogFacts.registerAsset({
    tenantId,
    sha256: 'synthetic-video-for-cue-order',
    width: 1280,
    height: 720,
    origin: 'MERCHANT',
    hasThirdPartyWatermark: false,
  })
  const transcriptSegments = Object.freeze([
    segment(12, 20, { en: 'Closing shot', fr: 'Plan final' }),
    segment(2, 15, { en: 'First opening cue', fr: 'Premier plan' }),
    segment(2, 6, { en: 'Second opening cue' }),
    segment(8, 13, { fr: 'Second plan' }),
  ])
  const { subtitleTracksVtt } = studio.buildVideoTranscodeAndSubtitles({ tenantId, assetId: asset.id, durationSec: 25, transcriptSegments })
  expect(timingsAndCaptions(subtitleTracksVtt.en)).toEqual([
    ['00:00:02.000 --> 00:00:15.000', 'First opening cue'],
    ['00:00:02.000 --> 00:00:06.000', 'Second opening cue'],
    ['00:00:12.000 --> 00:00:20.000', 'Closing shot'],
  ])
  expect(timingsAndCaptions(subtitleTracksVtt.fr)).toEqual([
    ['00:00:02.000 --> 00:00:15.000', 'Premier plan'],
    ['00:00:08.000 --> 00:00:13.000', 'Second plan'],
    ['00:00:12.000 --> 00:00:20.000', 'Plan final'],
  ])
})
