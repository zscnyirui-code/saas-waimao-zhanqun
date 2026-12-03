// FRZ-09 验收：渲染器能在本机跑起来——把内置演示 SiteSpec 编译成静态文件写到指定目录，结果确定。
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, relative, sep } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { renderDemoSite } from '../src/cli.ts'

const dirs: string[] = []

function tempDir(): string {
  const d = mkdtempSync(join(tmpdir(), 'frz09-renderer-'))
  dirs.push(d)
  return d
}

/** 递归列出目录里的全部文件（相对路径、正斜杠、排序） */
function listFiles(root: string): string[] {
  const out: string[] = []
  const walk = (dir: string) => {
    for (const name of readdirSync(dir)) {
      const full = join(dir, name)
      if (statSync(full).isDirectory()) walk(full)
      else out.push(relative(root, full).split(sep).join('/'))
    }
  }
  walk(root)
  return out.sort()
}

afterEach(() => {
  while (dirs.length) {
    const d = dirs.pop()
    if (d) rmSync(d, { recursive: true, force: true })
  }
})

describe('FRZ-09 渲染器演示站点', () => {
  it('FRZ-09 返回的 outDir 就是传入目录，files 为相对路径且与磁盘上实际写出的文件一致', async () => {
    const out = tempDir()
    const res = await renderDemoSite(out)
    expect(res.outDir).toBe(out)
    expect(res.files.length).toBeGreaterThan(0)
    for (const f of res.files) {
      expect(f.startsWith('/'), f).toBe(false)
      expect(f.includes('..'), f).toBe(false)
      expect(/^[a-zA-Z]:/.test(f), f).toBe(false)
    }
    const normalized = [...res.files].map((f) => f.split('\\').join('/')).sort()
    expect(normalized).toEqual(listFiles(out))
  })

  it('FRZ-09 至少写出一个 index.html，HTML 文件非空、是完整页面且带 lang 属性', async () => {
    const out = tempDir()
    const res = await renderDemoSite(out)
    const indexes = res.files.filter((f) => /(^|[/\\])index\.html$/.test(f))
    expect(indexes.length).toBeGreaterThan(0)
    const htmlFiles = res.files.filter((f) => f.endsWith('.html'))
    for (const f of htmlFiles) {
      const html = readFileSync(join(out, f), 'utf8')
      expect(html.length, f).toBeGreaterThan(0)
      expect(html, f).toMatch(/<html[\s>]/i)
    }
    const firstIndex = readFileSync(join(out, indexes[0] ?? ''), 'utf8')
    expect(firstIndex).toMatch(/<html[^>]*\slang="[^"]+"/i)
  })

  it('FRZ-09 确定性：同一输入跑两次，文件清单与每个文件的内容逐字节一致', async () => {
    const a = tempDir()
    const b = tempDir()
    const ra = await renderDemoSite(a)
    const rb = await renderDemoSite(b)
    expect([...rb.files].sort()).toEqual([...ra.files].sort())
    for (const f of ra.files) {
      expect(readFileSync(join(b, f)).equals(readFileSync(join(a, f))), f).toBe(true)
    }
  })

  it('FRZ-09 目标目录不存在时自动创建', async () => {
    const parent = tempDir()
    const out = join(parent, 'nested', 'site')
    expect(existsSync(out)).toBe(false)
    const res = await renderDemoSite(out)
    expect(existsSync(out)).toBe(true)
    expect(res.files.some((f) => f.endsWith('index.html'))).toBe(true)
  })

  it('FRZ-09 对同一目录再跑一次结果不变（可重复执行，不叠加、不留重复文件）', async () => {
    const out = tempDir()
    const first = await renderDemoSite(out)
    const snapshot = new Map(first.files.map((f) => [f, readFileSync(join(out, f))]))
    const second = await renderDemoSite(out)
    expect([...second.files].sort()).toEqual([...first.files].sort())
    expect(listFiles(out)).toEqual([...first.files].map((f) => f.split('\\').join('/')).sort())
    for (const [f, buf] of snapshot) expect(readFileSync(join(out, f)).equals(buf), f).toBe(true)
  })

  it('FRZ-09 不把文件写到 outDir 之外', async () => {
    const parent = tempDir()
    const out = join(parent, 'site')
    await renderDemoSite(out)
    expect(readdirSync(parent)).toEqual(['site'])
  })
})
