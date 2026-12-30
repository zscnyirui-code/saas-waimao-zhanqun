// C1-04 / C1-05: the self-hosted files of the fonts a merchant chose. Buyer sites load nothing from a third party.
//
// The files are the pinned @fontsource packages (OFL-1.1), published exactly as they come: no subsetting and no
// editing here. Only what the site's languages need is copied; Chinese, Japanese and Korean stay system fonts, and so
// does any script a family does not have (the theme's font stack ends in system fonts).
import { createHash } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { AppError } from '@platform/core'

export interface SiteFontFile {
  readonly content: string
  readonly contentType: string
}

export interface SiteFonts {
  /** the @font-face rules, written for a stylesheet that sits in assets/ */
  readonly css: string
  /** the licence texts */
  readonly files: Readonly<Record<string, SiteFontFile>>
  /** the woff2 files */
  readonly binaryFiles: Readonly<Record<string, { readonly content: Uint8Array; readonly contentType: string }>>
  /** at most two files of the page's own script, body first; a font only some block uses is not fetched early */
  readonly preload: (locale: string) => readonly string[]
}

type Script = 'latin' | 'cyrillic' | 'arabic' | 'vietnamese'

interface Source {
  readonly pkg: string
  readonly subsets: readonly string[]
  /** one stylesheet per weight; a variable font has one for all of them */
  readonly perWeight?: boolean
}

/** one file per step of a static companion, and the CSS weights it answers for */
const WEIGHT_STEPS = [
  [400, '100 500'],
  [600, '501 600'],
  [700, '601 900'],
] as const

const WIDE = ['latin', 'latin-ext', 'cyrillic', 'cyrillic-ext', 'vietnamese'] as const

/** family (as themes name it) -> the name the font stacks use, and where its files come from */
const FAMILIES: Readonly<Record<string, { readonly css: string; readonly sources: readonly Source[] }>> = {
  inter: { css: 'Inter', sources: [{ pkg: '@fontsource-variable/inter', subsets: WIDE }] },
  'noto-sans': {
    css: 'Noto Sans',
    sources: [
      { pkg: '@fontsource-variable/noto-sans', subsets: WIDE },
      { pkg: '@fontsource-variable/noto-sans-arabic', subsets: ['arabic'] },
    ],
  },
  'noto-serif': { css: 'Noto Serif', sources: [{ pkg: '@fontsource-variable/noto-serif', subsets: WIDE }] },
  'source-sans': { css: 'Source Sans 3', sources: [{ pkg: '@fontsource-variable/source-sans-3', subsets: WIDE }] },
  'ibm-plex-sans': {
    css: 'IBM Plex Sans',
    sources: [
      { pkg: '@fontsource-variable/ibm-plex-sans', subsets: WIDE },
      { pkg: '@fontsource/ibm-plex-sans-arabic', subsets: ['arabic'], perWeight: true },
    ],
  },
  manrope: { css: 'Manrope', sources: [{ pkg: '@fontsource-variable/manrope', subsets: WIDE }] },
}

const scriptOf = (locale: string): Script => {
  const language = locale.split('-')[0] ?? ''
  if (language === 'ru' || language === 'uk') return 'cyrillic'
  if (language === 'ar' || language === 'fa' || language === 'ur') return 'arabic'
  return language === 'vi' ? 'vietnamese' : 'latin'
}

/** Where an installed font package is: publishing runs from the admin app, scheduled jobs and the renderer itself. */
function packageDir(pkg: string): string {
  const here = path.dirname(fileURLToPath(import.meta.url))
  const roots = [
    path.join(here, '..'),
    ...['.', 'apps/renderer', '../renderer', '../../apps/renderer'].map((d) => path.join(/* turbopackIgnore: true */ process.cwd(), d)),
  ]
  const found = roots.map((root) => path.join(/* turbopackIgnore: true */ root, 'node_modules', pkg)).find((dir) => existsSync(dir))
  if (!found) throw new AppError('external_unavailable', `font package ${pkg} is not installed`)
  return found
}

const hashed = (bytes: string | Uint8Array): string => createHash('sha256').update(bytes).digest('hex').slice(0, 12)

interface Face {
  readonly subset: string
  readonly weight: string
  readonly file: string
  readonly range: string
}

/** The @font-face blocks of a package stylesheet that belong to the wanted subsets. */
function faces(dir: string, stylesheet: string, subsets: ReadonlySet<string>): Face[] {
  const css = readFileSync(path.join(/* turbopackIgnore: true */ dir, stylesheet), 'utf8')
  const out: Face[] = []
  for (const block of css.matchAll(/\/\* ([a-z0-9-]+) \*\/\s*@font-face \{([^}]*)\}/g)) {
    const [, label = '', body = ''] = block
    const file = /url\(\.\/files\/([a-z0-9-]+\.woff2)\)/.exec(body)?.[1]
    const weight = /font-weight:\s*([0-9 ]+);/.exec(body)?.[1]
    const range = /unicode-range:\s*([^;]+);/.exec(body)?.[1]
    const subset = /-(latin-ext|latin|cyrillic-ext|cyrillic|vietnamese|arabic)-(?:wght|[0-9]{3})-normal$/.exec(label)?.[1]
    if (file && weight && range && subset && subsets.has(subset)) out.push({ subset, weight, file, range })
  }
  return out
}

/** Null when neither the site nor a block of it was given a font that needs a file: the site then stays exactly as it was. */
export function siteFonts(
  chosen: { readonly heading?: string | undefined; readonly body?: string | undefined; readonly blocks?: readonly string[] },
  locales: readonly string[],
): SiteFonts | null {
  // body first: it is what most of the page is set in
  const families = [...new Set([chosen.body, chosen.heading, ...(chosen.blocks ?? [])])].flatMap((name) => {
    const family = name ? FAMILIES[name] : undefined
    return family && name ? [{ name, ...family }] : []
  })
  if (families.length === 0) return null

  const scripts = new Set(locales.map(scriptOf))
  // names and figures are Latin on every page, whatever its language
  const subsets = new Set<string>(['latin', 'latin-ext'])
  if (scripts.has('cyrillic')) subsets.add('cyrillic').add('cyrillic-ext')
  if (scripts.has('arabic')) subsets.add('arabic')
  if (scripts.has('vietnamese')) subsets.add('vietnamese')

  const files: Record<string, SiteFontFile> = {}
  const binaryFiles: Record<string, { content: Uint8Array; contentType: string }> = {}
  const rules: string[] = []
  const primary: { family: string; subset: string; href: string }[] = []
  for (const family of families) {
    // A browser chooses a face by weight before it looks at characters. Where a family's Arabic comes as one file per
    // weight, its variable files are declared under the same weight steps, or the Arabic would never be picked.
    const steps = family.sources.some((s) => s.perWeight && s.subsets.some((x) => subsets.has(x))) ? WEIGHT_STEPS : null
    for (const source of family.sources) {
      const wanted = new Set(source.subsets.filter((s) => subsets.has(s)))
      if (wanted.size === 0) continue
      const dir = packageDir(source.pkg)
      const sheets = source.perWeight ? WEIGHT_STEPS.map(([file]) => `${file}.css`) : ['wght.css']
      for (const face of sheets.flatMap((sheet) => faces(dir, sheet, wanted))) {
        const bytes = readFileSync(path.join(/* turbopackIgnore: true */ dir, 'files', face.file))
        const name = `${face.file.replace(/\.woff2$/, '')}.${hashed(bytes)}.woff2`
        binaryFiles[`assets/fonts/${name}`] = { content: new Uint8Array(bytes), contentType: 'font/woff2' }
        const own = source.perWeight ? steps?.filter(([file]) => String(file) === face.weight) : steps
        for (const weight of own ? own.map(([, range]) => range) : [face.weight])
          rules.push(
            `@font-face{font-family:'${family.css}';font-style:normal;font-display:swap;font-weight:${weight};src:url(fonts/${name}) format('woff2');unicode-range:${face.range}}`,
          )
        // a static family has several files per script; the regular one is the one to fetch early
        if (!source.perWeight || face.weight === '400') primary.push({ family: family.name, subset: face.subset, href: `assets/fonts/${name}` })
      }
    }
    const licence = readFileSync(path.join(/* turbopackIgnore: true */ packageDir(family.sources[0]?.pkg ?? ''), 'LICENSE'), 'utf8')
    const extra = family.sources.slice(1).filter((s) => s.subsets.some((x) => subsets.has(x)))
    const texts = [licence, ...extra.map((s) => readFileSync(path.join(/* turbopackIgnore: true */ packageDir(s.pkg), 'LICENSE'), 'utf8'))]
    files[`assets/fonts/LICENSE-${family.name}.txt`] = { content: texts.join('\n\n'), contentType: 'text/plain; charset=utf-8' }
  }

  // naming the licence texts here says where they are, and whatever copies this stylesheet's files takes them too
  const licences = Object.keys(files).map((file) => `/${file}`)
  const css = `/* SIL Open Font License 1.1: ${licences.join(' ')} */\n${rules.join('\n')}\n`
  const preload = (locale: string) => {
    const script = scriptOf(locale)
    return families
      .filter((family) => family.name === chosen.body || family.name === chosen.heading)
      .flatMap((family) => {
        const own = primary.filter((f) => f.family === family.name)
        const file = own.find((f) => f.subset === script) ?? own.find((f) => f.subset === 'latin')
        return file ? [file.href] : []
      })
      .slice(0, 2)
  }
  return { css, files, binaryFiles, preload }
}
