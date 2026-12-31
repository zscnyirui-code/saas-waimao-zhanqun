// #2297, points 4, 5 and 6: the starter photos themselves. Every one is there, is the file its record describes, says who
// made it and under which licence, and describes what it shows; the unsuitable ones are gone; none can go missing in silence.
import { createHash } from 'node:crypto'
import { readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { FULL_BUILTIN_SITE_TEMPLATES } from '@platform/renderer/builtin-site-templates'
import { STARTER_CC0_MEDIA, starterCc0Label } from '@platform/renderer/example-content'
import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/server/db', () => ({ getDb: vi.fn() }))
vi.mock('@/server/session', () => ({ requireSession: vi.fn() }))
const disk = vi.hoisted(() => ({ fail: undefined as undefined | 'ENOENT' | 'EACCES' | 'empty' }))
vi.mock('node:fs/promises', async (original) => {
  const real = await original<typeof import('node:fs/promises')>()
  const readFile = async (file: never, ...rest: never[]) => {
    if (disk.fail && String(file).endsWith('.webp')) {
      if (disk.fail === 'empty') return Buffer.alloc(0)
      throw Object.assign(new Error(`${disk.fail}: open '${String(file)}'`), { code: disk.fail })
    }
    return real.readFile(file, ...rest)
  }
  return { ...real, readFile, default: { ...real, readFile } }
})

import { readMerchantAsset } from '@/server/merchant-assets'
import { readStarterCc0Bytes } from '@/server/starter-cc0-disk'

const ROOT = path.resolve(import.meta.dirname, '../../..')
const DIR = path.join(ROOT, 'apps/admin/public/starter-media/cc0')
interface Entry {
  assetId: string
  file: string
  publicPath: string
  industry: string
  role: string
  width: number
  height: number
  bytes: number
  sha256: string
  license: string
  sourceTitle: string
  sourceUrl: string
  author: string
  label: Record<'en' | 'zh-CN' | 'zh-TW', string>
}
const RECORD = JSON.parse(readFileSync(path.join(DIR, 'LICENSE-MEDIA.json'), 'utf8')) as {
  spdxLicense: string
  licenseUrl: string
  count: number
  totalBytes: number
  assets: Entry[]
}
const sha256 = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex')

/** Width and height as the WebP file itself states them */
function webpSize(file: Buffer): { width: number; height: number } {
  if (file.toString('latin1', 0, 4) !== 'RIFF' || file.toString('latin1', 8, 12) !== 'WEBP') throw new Error('not a WebP file')
  if (file.readUInt32LE(4) + 8 > file.length) throw new Error('the file is cut off')
  const kind = file.toString('latin1', 12, 16)
  if (kind === 'VP8X') return { width: file.readUIntLE(24, 3) + 1, height: file.readUIntLE(27, 3) + 1 }
  if (kind === 'VP8L') {
    const bits = file.readUInt32LE(21)
    return { width: (bits & 0x3fff) + 1, height: ((bits >>> 14) & 0x3fff) + 1 }
  }
  if (kind === 'VP8 ') return { width: file.readUInt16LE(26) & 0x3fff, height: file.readUInt16LE(28) & 0x3fff }
  throw new Error(`unknown WebP kind ${kind}`)
}

// the 13 photos that were taken out, by what they were (the bytes, so that a new name does not bring one back)
const UNSUITABLE = {
  'an identifiable person (lighting, application)': 'bc8122159161227d16a19692cd9c141359ccc2c13fb5bcd167326becb8213eed',
  'Royal Mail (packaging, logistics)': '62866cc6cec742a63b5fe509074c70919fa1c8ed38597a9fc8e2998f735a8c28',
  'Apple (electronics, application)': '5cc31424016f96011cf983e422c126c3f680e63f140dc6df1fe7efc4e2541fdc',
  'MSC (lighting, logistics)': 'a312a412f841f9f87393e850e632df443c1f30d5b45150a35108076571f15c91',
  'STAHL (machinery, logistics)': '21c61d7882c48e1caec481ed685e124d7fa5856e7ef09af6b836fbecaecd36d2',
  'Wacom (furniture, application)': 'b9b3052435a9f1a58e94a1320b8472b14d0991a1832f91809beeb04d8e33c1cc',
  'a number plate (auto parts, logistics)': '9e82dba55c96d47bd405ff7b28b3da61cd6700c52767c531ccdcf29238538c17',
  'a candle (beauty, logistics)': '78046132b812156345d099a64569b767f50f4e92f6e6f9ed1397a085f5a51e5b',
  'a mountain (beauty, application)': '6a92408f52aeea2c77de29392256cfc0a65f91ea8a6ea4ebd917f355fee1bae7',
  'a notebook (packaging, studio)': '7f3d8d7f6e9d2508bbbe63dd138955a2052735fc8f2b672be2a53da6e84e7bd4',
  'a mug (textiles, studio)': '2f043903103aafdf764f9eaf9978ba66277548daa2457d3d9f44e7bea9ff8528',
  'a bicycle cassette (machinery, studio)': 'f0fda05d5349fb14bb4cf8de6595eb721b0b24fc00915171aaf5c74a4353d32d',
  'a forest bridge (building materials, logistics)': '08e963c1a78106833b0d8b97a947718ed1cbfd133e79956767a39edff2af38b4',
}
// what the descriptions said before: the name of the industry, as a title, and the kind of scene
const INDUSTRY_TITLES =
  /^(?:Architectural & Industrial Lighting|Kitchen & Home Appliances|CNC & Industrial Machinery|Commercial & Contract Furniture|Apparel & Technical Textiles|Automotive Components & Parts|Electronic Hardware & PCBA|Architectural & Building Materials|Custom Industrial Packaging|Cosmetic Packaging & Personal Care|建筑与工业照明|建築與工業照明|厨房与小家电|廚房與小家電|数控与工业机械|數控與工業機械|商用与工程家具|商用與工程家具|服装与功能面料|服裝與功能面料|汽车零部件|汽車零部件|电子硬件与电路模块|電子硬體與電路模組|建筑幕墙与工程建材|建築幕牆與工程建材|工业与定制包装|工業與客製包裝|美妆包材与个护用品|美妝包材與個護用品)\s*(?:[—–·:：(（-]|$)/i
const SCENE_TITLES =
  /Studio Overview|Project Environment|Export & Dispatch Scene|展厅与场景概览|展廳與場景概覽|应用空间场景|應用空間場景|出口交付场景|出口交付場景/i
const LOCALES = ['en', 'zh-CN', 'zh-TW'] as const

beforeEach(() => {
  disk.fail = undefined
})

describe('the starter photos and their record', () => {
  it('there is a photo of each kind for each industry, and at least one for every industry that has a template', () => {
    const industries = [...new Set(STARTER_CC0_MEDIA.map((item) => item.industry))]
    const kinds = [...new Set(STARTER_CC0_MEDIA.map((item) => item.role))]
    expect([...kinds].sort()).toEqual(['application', 'logistics', 'studio'])
    expect(industries).toEqual(expect.arrayContaining([...new Set(FULL_BUILTIN_SITE_TEMPLATES.map((template) => template.industry))]))
    expect(STARTER_CC0_MEDIA.length).toBeGreaterThanOrEqual(industries.length * kinds.length)
    const missing = industries.flatMap((industry) =>
      kinds.filter((role) => !STARTER_CC0_MEDIA.some((item) => item.industry === industry && item.role === role)).map((role) => `${industry} ${role}`),
    )
    expect(missing).toEqual([])
  })

  it('the list the editor uses, the record and the folder name the same photos', () => {
    const files = STARTER_CC0_MEDIA.map((item) => item.file)
    expect(new Set(files).size).toBe(files.length)
    expect(new Set(STARTER_CC0_MEDIA.map((item) => item.assetId)).size).toBe(files.length)
    expect(RECORD.assets.map((entry) => entry.file).sort()).toEqual([...files].sort())
    expect(
      readdirSync(DIR)
        .filter((name) => name !== 'LICENSE-MEDIA.json')
        .sort(),
    ).toEqual([...files].sort())
    expect(RECORD.count).toBe(files.length)
    expect(RECORD.totalBytes).toBe(RECORD.assets.reduce((sum, entry) => sum + entry.bytes, 0))
  })

  it.each(STARTER_CC0_MEDIA)('$file is the file its record describes, with source, author and licence', (item) => {
    const entry = RECORD.assets.find((one) => one.file === item.file) as Entry
    expect(entry, 'no record').toBeTruthy()
    const bytes = readFileSync(path.join(DIR, item.file))
    expect(sha256(bytes)).toBe(entry.sha256)
    expect(bytes.length).toBe(entry.bytes)
    expect(webpSize(bytes)).toEqual({ width: item.width, height: item.height })
    expect(entry).toMatchObject({
      assetId: item.assetId,
      publicPath: item.publicPath,
      industry: item.industry,
      role: item.role,
      width: item.width,
      height: item.height,
      label: { en: item.labelEn, 'zh-CN': item.labelZh, 'zh-TW': item.labelZhTw },
    })
    expect(item.publicPath).toBe(`/starter-media/cc0/${item.file}`)
    expect(entry.license).toBe('CC0-1.0')
    expect(new URL(entry.sourceUrl).protocol).toBe('https:')
    expect(entry.sourceTitle.trim()).not.toBe('')
    expect(entry.author.trim()).not.toBe('')
    expect(entry.author).not.toMatch(/^(unknown|n\/?a|tbd|none|-)$/i)
  })

  it('no two photos are the same picture', () => {
    const sums = STARTER_CC0_MEDIA.map((item) => sha256(readFileSync(path.join(DIR, item.file))))
    expect(new Set(sums).size).toBe(sums.length)
  })

  it.each(Object.entries(UNSUITABLE))('the photo with %s is gone, whatever its name', (_what, sum) => {
    const still = readdirSync(DIR).filter((name) => sha256(readFileSync(path.join(DIR, name))) === sum)
    expect(still).toEqual([])
    expect(RECORD.assets.filter((entry) => entry.sha256 === sum).map((entry) => entry.file)).toEqual([])
  })
})

describe('what the photos say they show', () => {
  it.each(STARTER_CC0_MEDIA)('$file is described in three languages, without its licence or the name of an industry', (item) => {
    for (const locale of LOCALES) {
      const words = starterCc0Label(item, locale)
      expect(words.trim().length, locale).toBeGreaterThanOrEqual(locale === 'en' ? 8 : 4)
      expect(words.length, locale).toBeLessThanOrEqual(200)
      expect(words, locale).not.toMatch(/cc[\s-]?0|[(（]\s*cc|public domain|公有领域|公有領域/i)
      expect(words, locale).not.toMatch(INDUSTRY_TITLES)
      expect(words, locale).not.toMatch(SCENE_TITLES)
      if (locale === 'en') expect(words).not.toMatch(/[\u3400-\u9fff]/)
      else expect(words).toMatch(/[\u3400-\u9fff]/)
    }
  })

  it('no two photos have the same description', () => {
    for (const locale of LOCALES) {
      const words = STARTER_CC0_MEDIA.map((item) => starterCc0Label(item, locale))
      expect(new Set(words).size, locale).toBe(words.length)
    }
  })
})

describe('reading a starter photo on the server', () => {
  it.each(STARTER_CC0_MEDIA)('$file loads the way a publish and the editor load it', async (item) => {
    const wanted = RECORD.assets.find((entry) => entry.file === item.file)?.sha256
    const read = await readStarterCc0Bytes(item.assetId)
    expect(read?.item.file).toBe(item.file)
    expect(sha256(read?.bytes as Uint8Array)).toBe(wanted)
    const served = await readMerchantAsset({} as never, { tenantId: 't', userId: 'u' } as never, item.assetId.replaceAll('-', ''))
    expect(served?.mimeType).toBe('image/webp')
    expect(sha256(served?.body as Uint8Array)).toBe(wanted)
  })

  it('does not depend on the folder the server was started in', async () => {
    const cwd = vi.spyOn(process, 'cwd').mockReturnValue('/')
    try {
      expect((await readStarterCc0Bytes(STARTER_CC0_MEDIA[0]?.assetId as string))?.bytes.byteLength).toBeGreaterThan(0)
    } finally {
      cwd.mockRestore()
    }
  })

  it.each(['ENOENT', 'EACCES', 'empty'] as const)('a file that cannot be read (%s) is an error that names the file, not "no such photo"', async (fail) => {
    disk.fail = fail
    const item = STARTER_CC0_MEDIA[0]
    if (!item) throw new Error('no starter photo')
    await expect(readStarterCc0Bytes(item.assetId)).rejects.toThrow(item.file)
  })

  it('a picture that is not a starter photo is still simply not one', async () => {
    disk.fail = 'ENOENT'
    await expect(readStarterCc0Bytes('aaaaaaaa-1111-4111-8111-111111111111')).resolves.toBeNull()
  })
})

it('starterCc0PictureForIndustry is used by the product, or is gone', () => {
  const sources = ['apps', 'packages'].flatMap((group) =>
    readdirSync(path.join(ROOT, group)).flatMap((name) => {
      const src = path.join(ROOT, group, name, 'src')
      try {
        return readdirSync(src, { recursive: true, encoding: 'utf8' })
          .filter((file) => /\.tsx?$/.test(file))
          .map((file) => path.join(src, file))
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []
        throw error
      }
    }),
  )
  expect(sources.length).toBeGreaterThan(200)
  const texts = sources.map((file) => readFileSync(file, 'utf8'))
  if (!texts.some((text) => text.includes('starterCc0PictureForIndustry'))) return
  const calls = texts.flatMap((text) => text.match(/(?<!function\s)\bstarterCc0PictureForIndustry\s*\(/g) ?? [])
  expect(calls.length, 'exported, and called by nothing but tests').toBeGreaterThan(0)
})
