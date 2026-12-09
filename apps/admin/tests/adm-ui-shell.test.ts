// ADM-UI 验收（docs/engineering/adm-ui-spec.md A1、B1–B5、C1–C2、D2）：外壳与语言切换的结构、动效约束、i18n 成对、依赖范围。
// node 环境里测不了 Radix 的开合与焦点陷阱，这里对源码做结构性断言：只用正则匹配关键调用，不绑定具体写法。
// “外壳源码”= app-shell.tsx 及其递归引入的本地组件（不含 ui/ 与 magicui/ 的通用组件），方便实现者把客户端部分拆到别的文件。
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { flattenMessages, MESSAGES } from '@platform/i18n'
import { describe, expect, it } from 'vitest'

const here = dirname(fileURLToPath(import.meta.url))
const appRoot = resolve(here, '..')
const src = join(appRoot, 'src')
const repoRoot = resolve(appRoot, '../..')

const read = (p: string): string => readFileSync(p, 'utf8')

/** 把 '@/x'、'./x'、'../x' 解析成 src 下的真实文件 */
function resolveLocal(spec: string, fromFile: string): string | null {
  let base: string
  if (spec.startsWith('@/')) base = join(src, spec.slice(2))
  else if (spec.startsWith('.')) base = resolve(dirname(fromFile), spec)
  else return null
  for (const cand of [base, `${base}.tsx`, `${base}.ts`, join(base, 'index.tsx'), join(base, 'index.ts')]) {
    if (existsSync(cand) && statSync(cand).isFile()) return cand
  }
  return null
}

/** 从入口文件出发，递归收集本地引入的组件源码（跳过 ui/、magicui/ 通用组件与 server/ 后端代码） */
function collect(entry: string, maxDepth = 3): Map<string, string> {
  const out = new Map<string, string>()
  const walk = (file: string, depth: number) => {
    if (out.has(file)) return
    const text = read(file)
    out.set(file, text)
    if (depth >= maxDepth) return
    for (const m of text.matchAll(/(?:import|export)\s[^'"]*?from\s+['"]([^'"]+)['"]/g)) {
      const target = resolveLocal(m[1] as string, file)
      if (!target) continue
      if (/[\\/](ui|magicui|server)[\\/]/.test(target)) continue
      walk(target, depth + 1)
    }
  }
  walk(entry, 0)
  return out
}

const joined = (files: Map<string, string>): string => [...files.values()].join('\n')

const shellFiles = () => collect(join(src, 'components/app-shell.tsx'))
const switcherFiles = () => collect(join(src, 'components/language-switcher.tsx'))

const zh = flattenMessages(MESSAGES['zh-CN'])
const en = flattenMessages(MESSAGES.en)

/** 源码里写死的 t('a.b') 键；若文件用了 getTranslations('ns') / useTranslations('ns')，同时给出带命名空间的候选 */
function literalKeys(files: Map<string, string>): { file: string; key: string; candidates: string[] }[] {
  const out: { file: string; key: string; candidates: string[] }[] = []
  for (const [file, text] of files) {
    const namespaces = [...text.matchAll(/(?:getTranslations|useTranslations)\(\s*['"]([^'"]+)['"]/g)].map((m) => m[1] as string)
    for (const m of text.matchAll(/\bt\(\s*['"]([^'"]+)['"]/g)) {
      const key = m[1] as string
      out.push({ file, key, candidates: [key, ...namespaces.map((ns) => `${ns}.${key}`)] })
    }
  }
  return out
}

function walkSrc(dir: string): string[] {
  const out: string[] = []
  for (const name of readdirSync(dir)) {
    const p = join(dir, name)
    if (statSync(p).isDirectory()) out.push(...walkSrc(p))
    else if (/\.(tsx?|jsx?)$/.test(name)) out.push(p)
  }
  return out
}

describe('ADM-UI B4 外壳保留现有无障碍结构', () => {
  it('ADM-UI 外壳保留跳到正文链接 href="#main"、文字来自 common.skipToContent，以及 <main id="main">', () => {
    const s = joined(shellFiles())
    expect(s).toMatch(/href=["']#main["']/)
    expect(s).toMatch(/t\(\s*['"]common\.skipToContent['"]\s*\)/)
    expect(s).toMatch(/<main[^>]*\bid=["']main["']/)
  })

  it('ADM-UI 外壳保留主导航与手机导航的 aria-label（nav.primary、nav.mobile）', () => {
    const s = joined(shellFiles())
    expect(s).toMatch(/<nav[^>]*aria-label=\{\s*t\(\s*['"]nav\.primary['"]\s*\)\s*\}/)
    expect(s).toMatch(/aria-label=\{\s*t\(\s*['"]nav\.mobile['"]\s*\)\s*\}/)
  })

  it('ADM-UI 桌面导航保留 aria-current="page" 语义，手机底部仍渲染 MOBILE_NAV', () => {
    const s = joined(shellFiles())
    expect(s).toMatch(/aria-current=\{[^}]*['"]page['"]/)
    expect(s).toMatch(/MOBILE_NAV\s*\.map\(/)
  })
})

describe('ADM-UI B2 手机端“更多”Sheet', () => {
  it('ADM-UI 外壳使用 ui/sheet 的 Sheet、SheetTrigger、SheetContent 与 SheetTitle（面板有标题）', () => {
    const s = joined(shellFiles())
    expect(s).toMatch(/from\s+['"](?:@\/components\/ui\/sheet|\.\.?\/(?:components\/)?ui\/sheet)['"]/)
    for (const name of ['Sheet', 'SheetTrigger', 'SheetContent', 'SheetTitle']) {
      expect(s, name).toMatch(new RegExp(`<${name}[\\s>]`))
    }
  })

  it('ADM-UI “更多”入口的可读名称来自 i18n 的 nav.more（中文“更多”，英文 More）', () => {
    expect(zh['nav.more']).toBe('更多')
    expect(en['nav.more']).toMatch(/^more$/i)
    expect(joined(shellFiles())).toMatch(/t\(\s*['"]nav\.more['"]\s*\)/)
  })

  it('ADM-UI Sheet 里渲染完整的 DESKTOP_NAV（桌面侧栏一次 + “更多”面板一次，至少两处使用）', () => {
    const files = shellFiles()
    const s = joined(files)
    const uses = s
      .split('\n')
      .filter((line) => !/^\s*import\b/.test(line))
      .join('\n')
      .match(/\bDESKTOP_NAV\b/g)
    expect((uses ?? []).length).toBeGreaterThanOrEqual(2)
    // 用到 Sheet 的那个文件，要么直接用 DESKTOP_NAV，要么由外壳把 DESKTOP_NAV 作为属性传入
    const sheetFile = [...files.entries()].find(([, text]) => /<SheetContent[\s>]/.test(text))
    expect(sheetFile, '找不到渲染 SheetContent 的文件').toBeTruthy()
    const [, sheetText] = sheetFile as [string, string]
    const direct = /\bDESKTOP_NAV\b/.test(sheetText)
    const viaProp = /=\{\s*DESKTOP_NAV\s*\}/.test(s)
    expect(direct || viaProp).toBe(true)
  })
})

describe('ADM-UI B1 语言切换用 DropdownMenu', () => {
  it('ADM-UI 语言切换使用 ui/dropdown-menu 的 DropdownMenu、Trigger、Content 与菜单项', () => {
    const s = joined(switcherFiles())
    expect(s).toMatch(/from\s+['"](?:@\/components\/ui\/dropdown-menu|\.\.?\/(?:components\/)?ui\/dropdown-menu)['"]/)
    expect(s).toMatch(/<DropdownMenu[\s>]/)
    expect(s).toMatch(/<DropdownMenuTrigger[\s>]/)
    expect(s).toMatch(/<DropdownMenuContent[\s>]/)
    expect(s).toMatch(/<DropdownMenu(?:Radio|Checkbox)?Item[\s>]/)
  })

  it('ADM-UI 触发按钮的 aria-label 来自 i18n，且该键中英文都有非空文案', () => {
    const s = joined(switcherFiles())
    const m = /aria-label=\{\s*t\(\s*['"]([^'"]+)['"]\s*\)\s*\}/.exec(s)
    expect(m, "触发按钮应有 aria-label={t('…')}").toBeTruthy()
    const key = (m as RegExpExecArray)[1] as string
    const candidates = [key, `common.${key}`]
    expect(candidates.some((k) => (zh[k] ?? '').trim() && (en[k] ?? '').trim())).toBe(true)
  })

  it('ADM-UI 菜单项覆盖两种语言（遍历 ENABLED_ADMIN_LOCALES 或分别列出 zh-CN 与 en），文案“中文 / English”来自 locale.*', () => {
    const s = joined(switcherFiles())
    expect(/ENABLED_ADMIN_LOCALES/.test(s) || (/['"]zh-CN['"]/.test(s) && /['"]en['"]/.test(s))).toBe(true)
    expect(s).toMatch(/t\(\s*[`'"]locale\./)
    expect(zh['locale.zh-CN']).toMatch(/中文/)
    expect(zh['locale.en']).toBe('English')
    expect(en['locale.zh-CN']).toMatch(/中文/)
    expect(en['locale.en']).toBe('English')
  })

  it('ADM-UI 当前语言项带 aria-current 或选中态（RadioItem / CheckboxItem / checked）', () => {
    const s = joined(switcherFiles())
    expect(s).toMatch(/aria-current|DropdownMenuRadio(?:Group|Item)|DropdownMenuCheckboxItem|\bchecked=/)
  })

  it('ADM-UI 切换动作沿用 setLocale server action，不新增客户端存储', () => {
    const s = joined(switcherFiles())
    expect(s).toMatch(/\bsetLocale\b/)
    expect(s).not.toMatch(/localStorage|sessionStorage|document\.cookie|indexedDB/)
  })
})

describe('ADM-UI B3 / C1 / C2 按钮与动效', () => {
  it('ADM-UI 退出登录按钮改用 ui/button 的 Button，仍提交 signOut', () => {
    const s = joined(shellFiles())
    expect(s).toMatch(/from\s+['"](?:@\/components\/ui\/button|\.\.?\/(?:components\/)?ui\/button)['"]/)
    expect(s).toMatch(/<Button[\s>]/)
    expect(s).toMatch(/\bsignOut\b/)
  })

  it('ADM-UI 当前导航项高亮用 motion 共享布局指示（layoutId）', () => {
    expect(joined(shellFiles())).toMatch(/\blayoutId=/)
  })

  it('ADM-UI 根部 MotionConfig reducedMotion="user"（layout.tsx 或其引入的 provider）', () => {
    const layout = join(src, 'app/layout.tsx')
    const s = joined(collect(layout))
    expect(s).toMatch(/<MotionConfig[^>]*reducedMotion=(?:["']user["']|\{\s*['"]user['"]\s*\})/)
  })

  it('ADM-UI motion 动画只动 opacity / transform：initial / animate / exit / while* 里不出现布局属性', () => {
    const forbidden = /\b(width|height|top|left|right|bottom|inset|margin\w*|padding\w*|maxWidth|maxHeight|minWidth|minHeight|fontSize|gap|flexBasis)\s*:/
    const offenders: string[] = []
    let sawMotionProp = false
    for (const file of walkSrc(src)) {
      const text = read(file)
      for (const m of text.matchAll(/\b(initial|animate|exit|whileHover|whileTap|whileFocus|whileInView|whileDrag)\s*=\s*\{\{([\s\S]*?)\}\}/g)) {
        sawMotionProp = true
        if (forbidden.test(m[2] as string)) offenders.push(`${file.slice(appRoot.length)}: ${m[1]}={{${(m[2] as string).trim()}}}`)
      }
      // variants 对象里的关键帧同样只许动合成器属性
      for (const m of text.matchAll(/\b(?:hidden|visible|show|enter|exit|initial|animate)\s*:\s*\{([^{}]*)\}/g)) {
        if (/motion/.test(text) && forbidden.test(m[1] as string)) offenders.push(`${file.slice(appRoot.length)}: {${(m[1] as string).trim()}}`)
      }
    }
    expect(offenders).toEqual([])
    // 至少要真的接入了 motion（layoutId 或动画属性之一）
    const all = walkSrc(src).map(read).join('\n')
    expect(sawMotionProp || /\blayoutId=/.test(all)).toBe(true)
    expect(all).toMatch(/from\s+['"]motion\/react(?:-client)?['"]/)
  })
})

describe('ADM-UI B5 首页待办数字', () => {
  it('ADM-UI 未接入的待办仍显示“待接入”（home.countPending），不放写死的假数字', () => {
    const page = read(join(src, 'app/page.tsx'))
    expect(page).toMatch(/t\(\s*['"]home\.countPending['"]\s*\)/)
    // NumberTicker 的 value 不能是字面数字
    expect(page).not.toMatch(/<NumberTicker[^>]*value=\{\s*-?\d/)
    expect(page).not.toMatch(/<NumberTicker[^>]*value=["']\d/)
  })
})

describe('ADM-UI D2 i18n 中英文成对', () => {
  it('ADM-UI zh-CN 与 en 的键集合完全一致，文案都非空', () => {
    const zhKeys = Object.keys(zh).sort()
    const enKeys = Object.keys(en).sort()
    expect(zhKeys.filter((k) => !(k in en))).toEqual([])
    expect(enKeys.filter((k) => !(k in zh))).toEqual([])
    expect(zhKeys.filter((k) => !(zh[k] ?? '').trim() || !(en[k] ?? '').trim())).toEqual([])
  })

  it("ADM-UI 外壳与语言切换源码里写死的 t('…') 键在两种语言里都存在", () => {
    const missing: string[] = []
    for (const { file, key, candidates } of literalKeys(new Map([...shellFiles(), ...switcherFiles()]))) {
      if (!candidates.some((k) => k in zh && k in en)) missing.push(`${file.slice(appRoot.length)}: ${key}`)
    }
    expect(missing).toEqual([])
  })
})

describe('ADM-UI A1 依赖范围', () => {
  const NEW_DEPS = ['radix-ui', 'class-variance-authority', 'clsx', 'tailwind-merge', 'motion']

  it('ADM-UI apps/admin/package.json 的 dependencies 含 radix-ui、class-variance-authority、clsx、tailwind-merge、motion', () => {
    const pkg = JSON.parse(read(join(appRoot, 'package.json'))) as { dependencies?: Record<string, string> }
    const deps = pkg.dependencies ?? {}
    for (const name of NEW_DEPS) {
      expect(deps[name], name).toBeTruthy()
      // 版本锁定到具体版本（不是 * / latest）
      expect(deps[name], name).not.toMatch(/^(\*|latest|)$/)
    }
  })

  it('ADM-UI 不引入 shadcn CLI 运行时依赖', () => {
    const pkg = JSON.parse(read(join(appRoot, 'package.json'))) as Record<string, Record<string, string> | undefined>
    const all = { ...(pkg.dependencies ?? {}), ...(pkg.devDependencies ?? {}) }
    expect(Object.keys(all).filter((n) => n === 'shadcn' || n === 'shadcn-ui')).toEqual([])
  })

  it('ADM-UI 根 package.json 没有加入这些依赖', () => {
    const root = JSON.parse(read(join(repoRoot, 'package.json'))) as Record<string, Record<string, string> | undefined>
    const all = { ...(root.dependencies ?? {}), ...(root.devDependencies ?? {}), ...(root.peerDependencies ?? {}) }
    expect(NEW_DEPS.filter((n) => n in all)).toEqual([])
  })
})
