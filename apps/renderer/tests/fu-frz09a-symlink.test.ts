// FU-FRZ-09-A 独立验收测试（J2-03，由非实现方的测试作者编写，实现者不得修改）。
// 规格：docs/engineering/fu-frz-09-a-spec.md 第 D 节——renderDemoSite(out) 写出任何文件前，
// 目标路径或其在输出目录之内的任一已存在上级目录是符号链接时拒绝写入并抛错（错误信息含该路径）；
// 输出目录本身是符号链接也拒绝；无论如何不得写到输出目录之外；正常目录照常写出。
// 全部在 os.tmpdir() 下的临时目录里进行，用例结束后清理。
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, relative, sep } from 'node:path'
import { afterEach, beforeAll, describe, expect, it } from 'vitest'
import { renderDemoSite } from '../src/cli.ts'

const dirs: string[] = []

function tempDir(): string {
  // realpath：部分系统的 tmpdir 本身就是符号链接，这里取真实路径，避免与“输出目录之外的上级是链接”混在一起
  const d = realpathSync(mkdtempSync(join(tmpdir(), 'fu-frz09a-symlink-')))
  dirs.push(d)
  return d
}

/** 递归列出目录里的全部条目（不跟随符号链接），相对路径、正斜杠、排序 */
function listAll(root: string): string[] {
  const out: string[] = []
  const walk = (dir: string) => {
    for (const name of readdirSync(dir)) {
      const full = join(dir, name)
      out.push(relative(root, full).split(sep).join('/'))
      const st = lstatSync(full)
      if (st.isDirectory()) walk(full)
    }
  }
  walk(root)
  return out.sort()
}

/** 外部“受害”目录：放一个哨兵文件，用例结束后它必须原样存在、目录里不得多出任何东西 */
function makeOutside(parent: string): { dir: string; sentinel: string } {
  const dir = join(parent, 'outside')
  mkdirSync(dir)
  const sentinel = join(dir, 'sentinel.txt')
  writeFileSync(sentinel, 'untouched', 'utf8')
  return { dir, sentinel }
}

function expectOutsideUntouched(outside: { dir: string; sentinel: string }): void {
  expect(listAll(outside.dir)).toEqual(['sentinel.txt'])
  expect(readFileSync(outside.sentinel, 'utf8')).toBe('untouched')
}

async function expectRejectMentioning(action: Promise<unknown>, mentions: string[]): Promise<void> {
  let caught: unknown
  try {
    await action
  } catch (err) {
    caught = err
  }
  expect(caught, '应当抛错拒绝写入').toBeInstanceOf(Error)
  const message = (caught as Error).message
  expect(
    mentions.some((m) => message.includes(m)),
    `错误信息应含路径之一 ${JSON.stringify(mentions)}，实际：${message}`,
  ).toBe(true)
}

/** 演示站点会写出的文件清单（正常目录跑一次得到），用来挑选要被换成链接的目录与文件 */
let demoFiles: string[] = []
let topDir = ''
let nestedDir = ''
let topFile = ''

beforeAll(async () => {
  const probe = realpathSync(mkdtempSync(join(tmpdir(), 'fu-frz09a-probe-')))
  try {
    demoFiles = (await renderDemoSite(probe)).files.map((f) => f.split('\\').join('/'))
  } finally {
    rmSync(probe, { recursive: true, force: true })
  }
  topDir = demoFiles.find((f) => f.split('/').length >= 2)?.split('/')[0] ?? ''
  const deep = demoFiles.find((f) => f.split('/').length >= 3)
  nestedDir = deep ? deep.split('/').slice(0, 2).join('/') : ''
  topFile = demoFiles.find((f) => !f.includes('/')) ?? ''
})

afterEach(() => {
  while (dirs.length) {
    const d = dirs.pop()
    if (d) rmSync(d, { recursive: true, force: true })
  }
})

describe('FU-FRZ-09-A D 渲染器 CLI 拒绝经符号链接写到输出目录之外', () => {
  it('FU-FRZ-09-A 前置：演示站点至少有一个顶层文件、一个一级子目录和一个二级子目录可供测试', () => {
    expect(topFile).not.toBe('')
    expect(topDir).not.toBe('')
    expect(nestedDir).not.toBe('')
  })

  it('FU-FRZ-09-A D2 输出目录本身是指向外部目录的符号链接时拒绝，外部目录不被写入', async () => {
    const parent = tempDir()
    const outside = makeOutside(parent)
    const out = join(parent, 'site')
    symlinkSync(outside.dir, out, 'dir')
    await expectRejectMentioning(renderDemoSite(out), [out])
    expectOutsideUntouched(outside)
  })

  it('FU-FRZ-09-A D1 输出目录内的一级子目录是指向外部的符号链接时拒绝，错误信息含该路径，外部目录不被写入', async () => {
    const parent = tempDir()
    const outside = makeOutside(parent)
    const out = join(parent, 'site')
    mkdirSync(out)
    const link = join(out, topDir)
    symlinkSync(outside.dir, link, 'dir')
    await expectRejectMentioning(renderDemoSite(out), [link, topDir])
    expectOutsideUntouched(outside)
    expect(lstatSync(link).isSymbolicLink()).toBe(true)
  })

  it('FU-FRZ-09-A D1 更深一层的上级目录是符号链接时同样拒绝，外部目录不被写入', async () => {
    const parent = tempDir()
    const outside = makeOutside(parent)
    const out = join(parent, 'site')
    const [first, second] = nestedDir.split('/') as [string, string]
    mkdirSync(join(out, first), { recursive: true })
    const link = join(out, first, second)
    symlinkSync(outside.dir, link, 'dir')
    await expectRejectMentioning(renderDemoSite(out), [link, nestedDir, join(first, second)])
    expectOutsideUntouched(outside)
  })

  it('FU-FRZ-09-A D1 目标文件本身是指向外部文件的符号链接时拒绝，外部文件内容不变', async () => {
    const parent = tempDir()
    const outside = makeOutside(parent)
    const out = join(parent, 'site')
    mkdirSync(out)
    const link = join(out, topFile)
    symlinkSync(outside.sentinel, link, 'file')
    await expectRejectMentioning(renderDemoSite(out), [link, topFile])
    expectOutsideUntouched(outside)
  })

  it('FU-FRZ-09-A D1 目标文件是指向外部不存在路径的悬空符号链接时拒绝，外部不得新建文件', async () => {
    const parent = tempDir()
    const outside = makeOutside(parent)
    const out = join(parent, 'site')
    mkdirSync(out)
    const link = join(out, topFile)
    const ghost = join(outside.dir, 'ghost.txt')
    symlinkSync(ghost, link, 'file')
    await expectRejectMentioning(renderDemoSite(out), [link, topFile])
    expect(existsSync(ghost)).toBe(false)
    expectOutsideUntouched(outside)
  })

  it('FU-FRZ-09-A D1 指向输出目录内部的符号链接也拒绝（规则按“是不是链接”判断，不按指向哪里放行）', async () => {
    const parent = tempDir()
    const out = join(parent, 'site')
    mkdirSync(join(out, 'real-inside'), { recursive: true })
    const link = join(out, topDir)
    symlinkSync(join(out, 'real-inside'), link, 'dir')
    await expectRejectMentioning(renderDemoSite(out), [link, topDir])
    expect(readdirSync(join(out, 'real-inside'))).toEqual([])
  })

  it('FU-FRZ-09-A D1/D3 拒绝后不论之前写出了什么，外部目录始终为空：反复执行多次结果一致', async () => {
    const parent = tempDir()
    const outside = makeOutside(parent)
    const out = join(parent, 'site')
    mkdirSync(out)
    symlinkSync(outside.dir, join(out, topDir), 'dir')
    for (let i = 0; i < 3; i += 1) {
      await expect(renderDemoSite(out)).rejects.toThrow()
      expectOutsideUntouched(outside)
    }
  })

  it('FU-FRZ-09-A D3 正常目录（无符号链接）照常写出全部文件', async () => {
    const parent = tempDir()
    const out = join(parent, 'site')
    const res = await renderDemoSite(out)
    expect(res.files.map((f) => f.split('\\').join('/')).sort()).toEqual([...demoFiles].sort())
    for (const f of demoFiles) {
      const st = lstatSync(join(out, f))
      expect(st.isFile(), f).toBe(true)
      expect(st.isSymbolicLink(), f).toBe(false)
    }
    expect(readdirSync(parent)).toEqual(['site'])
  })

  it('FU-FRZ-09-A D3 对已写出的正常目录再跑一次照常成功（已存在的普通目录与文件不被误判）', async () => {
    const parent = tempDir()
    const out = join(parent, 'site')
    await renderDemoSite(out)
    const res = await renderDemoSite(out)
    expect(res.files.length).toBe(demoFiles.length)
    expect(statSync(join(out, topFile)).isFile()).toBe(true)
  })

  it('FU-FRZ-09-A D1 只检查输出目录之内：输出目录的上级（输出目录之外）是符号链接时照常写出', async () => {
    const parent = tempDir()
    const realParent = join(parent, 'real-parent')
    mkdirSync(realParent)
    const linkedParent = join(parent, 'linked-parent')
    symlinkSync(realParent, linkedParent, 'dir')
    const out = join(linkedParent, 'site')
    const res = await renderDemoSite(out)
    expect(res.files.length).toBe(demoFiles.length)
    expect(statSync(join(realParent, 'site', topFile)).isFile()).toBe(true)
  })
})
