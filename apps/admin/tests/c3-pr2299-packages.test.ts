// PR #2299, what the editor may bring with it: every package it adds is really used by the editor page, none of them reaches
// screens outside the editor, and its style sheet touches nothing but the editor. The page is bundled with unused code taken
// away, so a package that is only imported, or only named in a comment, does not count as used.
import { readdirSync, readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { beforeAll, describe, expect, it } from 'vitest'

const ADMIN = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const SRC = path.join(ADMIN, 'src')
const manifest = JSON.parse(readFileSync(path.join(ADMIN, 'package.json'), 'utf8')) as {
  dependencies: Record<string, string>
  devDependencies: Record<string, string>
}
/** The families of packages this change brings in, whichever members of them end up being used */
const EDITOR_PACKAGE = /^(@tiptap\/|@floating-ui\/|@?number-flow|embla-carousel|lucide-react$|react-colorful$|vaul$)/
const added = Object.keys({ ...manifest.dependencies, ...manifest.devDependencies }).filter((name) => EDITOR_PACKAGE.test(name))

interface Bundle {
  output: { type: string; imports?: string[]; dynamicImports?: string[]; moduleIds?: string[] }[]
}
interface Rolldown {
  build: (options: object) => Promise<Bundle>
}

/** The packages that are left once `entries` are bundled and what nobody uses is dropped */
async function packagesOf(...entries: string[]): Promise<Set<string>> {
  // the bundler that vitest itself runs on
  const viteFrom = createRequire(createRequire(import.meta.url).resolve('vitest/package.json')).resolve('vite')
  const { build } = (await import(pathToFileURL(createRequire(viteFrom).resolve('rolldown')).href)) as Rolldown
  const { output } = await build({
    input: entries.map((entry) => path.join(SRC, entry)),
    write: false,
    logLevel: 'silent',
    platform: 'browser',
    resolve: { alias: { '@': SRC } },
    external: (id: string) => !id.startsWith('.') && !id.startsWith('/') && !id.startsWith('@/') && !id.startsWith('\0'),
    treeshake: { moduleSideEffects: false },
    moduleTypes: { '.css': 'empty' },
    plugins: [
      {
        name: 'server-actions-stay-on-the-server',
        transform(code: string) {
          if (!/^\s*(\/\/[^\n]*\n\s*)*['"]use server['"]/.test(code)) return null
          const names = [...code.matchAll(/^export (?:async )?(?:function|const) (\w+)/gm)].map((found) => found[1])
          return { code: names.map((name) => `export const ${name} = () => {}`).join('\n'), moduleSideEffects: false }
        },
      },
    ],
  })
  const names = output.flatMap((chunk) => [...(chunk.imports ?? []), ...(chunk.dynamicImports ?? [])])
  return new Set(
    names
      .filter((id) => !/^[./]|\.js$/.test(id))
      .map((id) =>
        id
          .split('/')
          .slice(0, id.startsWith('@') ? 2 : 1)
          .join('/'),
      ),
  )
}

describe('the packages of the editor', () => {
  let used: Set<string>
  beforeAll(async () => {
    used = await packagesOf('app/editor/page.tsx')
  }, 60_000)

  it('sees through the page to the libraries behind it', () => {
    // a walk that found nothing would let every check below pass
    for (const known of ['react', '@puckeditor/core', 'next-intl', 'sonner']) expect(used).toContain(known)
  })

  it('has no package that the editor page does not use', () => {
    expect(added.length).toBeGreaterThan(0)
    expect(added.filter((name) => !used.has(name))).toEqual([])
  })

  it('declares every one of those packages that the page uses', () => {
    expect([...used].filter((name) => EDITOR_PACKAGE.test(name) && !added.includes(name))).toEqual([])
  })

  it('does without a second sheet and a second popover beside the ones in components/ui', () => {
    expect(added).not.toContain('vaul')
    expect(added).not.toContain('@floating-ui/react')
    expect(used).not.toContain('vaul')
    expect(used).not.toContain('@floating-ui/react')
  })

  it('names one exact version of each', () => {
    const all: Record<string, string> = { ...manifest.dependencies, ...manifest.devDependencies }
    expect(added.filter((name) => !/^\d+\.\d+\.\d+$/.test(all[name] ?? ''))).toEqual([])
  })

  it('has the same packages and versions in the lockfile, and nothing of the ones taken out', () => {
    const lock = readFileSync(path.resolve(ADMIN, '../../pnpm-lock.yaml'), 'utf8')
    const own = /\n {2}apps\/admin:\n([\s\S]*?)\n {2}\S/.exec(lock)?.[1] ?? ''
    const locked = Object.fromEntries([...own.matchAll(/\n {6}'?([^\s':]+)'?:\n {8}specifier: (\S+)\n/g)].map(([, name, version]) => [name, version]))
    expect(locked).toMatchObject({ react: manifest.dependencies.react })
    const ours = Object.fromEntries(Object.entries(locked).filter(([name]) => EDITOR_PACKAGE.test(String(name))))
    expect(ours).toEqual(Object.fromEntries(added.map((name) => [name, manifest.dependencies[name] ?? manifest.devDependencies[name]])))
    expect(lock.includes('\n  vaul@'), 'vaul is still in the lockfile').toBe(false)
  })

  it('leaves the parts that other screens share as they were: none of these packages is in them', async () => {
    // both are used by screens that have nothing to do with the editor
    for (const shared of ['components/ui/upload-dropzone.tsx', 'components/magicui/number-ticker.tsx']) {
      const inIt = [...(await packagesOf(shared))]
      expect(inIt, shared).toContain('react')
      expect(
        inIt.filter((name) => EDITOR_PACKAGE.test(name) || name === 'react-dropzone'),
        shared,
      ).toEqual([])
    }
  })
})

// ---------------------------------------------------------------- style sheets

interface Rule {
  file: string
  selector: string
  body: string
}

/** The style rules of a sheet, also those inside @media and @supports. Steps of @keyframes are no rules. */
function rulesOf(file: string): Rule[] {
  const rules: Rule[] = []
  const read = (css: string): void => {
    let from = 0
    while (from < css.length) {
      const open = css.indexOf('{', from)
      if (open < 0) return
      let depth = 1
      let end = open + 1
      for (; end < css.length && depth > 0; end++) depth += css[end] === '{' ? 1 : css[end] === '}' ? -1 : 0
      const head = (css.slice(from, open).split(';').at(-1) ?? '').trim()
      const body = css.slice(open + 1, end - 1)
      if (/^@(media|supports|layer|container)/.test(head)) read(body)
      else if (!head.startsWith('@')) rules.push(...head.split(/,(?![^(]*\))/).map((selector) => ({ file, selector: selector.trim(), body })))
      from = end
    }
  }
  read(readFileSync(file, 'utf8').replace(/\/\*[\s\S]*?\*\//g, ''))
  return rules
}

const rules = ['app/editor', 'editor']
  .flatMap((dir) => readdirSync(path.join(SRC, dir), { recursive: true, encoding: 'utf8' }).map((name) => path.join(SRC, dir, name)))
  .filter((file) => file.endsWith('.css'))
  .flatMap(rulesOf)

describe('the style sheets of the editor', () => {
  it('style nothing outside the editor and the popovers and sheets it opens', () => {
    expect(rules.length).toBeGreaterThan(0)
    const inEditor = /^(\[data-editor-[\w-]+(=[^\]]*)?\]|\.editor-window)(?![\w-])/
    expect(rules.filter(({ selector }) => !inEditor.test(selector)).map(({ selector }) => selector)).toEqual([])
  })

  it('have no preview of the motion: the page is in a frame of its own that no style sheet of the window reaches', () => {
    const ofTheCanvas = /data-motion-preset|data-block-type|motion-preview/
    expect(rules.filter(({ selector, body }) => ofTheCanvas.test(selector) || ofTheCanvas.test(body)).map(({ selector }) => selector)).toEqual([])
  })

  it('change no colour of the other screens', () => {
    const everywhere = rulesOf(path.join(SRC, 'app/globals.css'))
    expect(everywhere.length).toBeGreaterThan(0)
    expect(everywhere.filter(({ body }) => /--color-[\w-]+\s*:/.test(body)).map(({ selector }) => selector)).toEqual([])
    expect(everywhere.filter(({ selector }) => /editor-window|data-editor|tiptap|ProseMirror/.test(selector))).toEqual([])
  })
})
