// FRZ-09 渲染器的命令行入口：把内置演示站点编译成静态文件写到目录里。
//
//   node apps/renderer/src/cli.ts [输出目录]     默认 .data/renderer-demo
//
// 只写演示数据，不读任何商户资料；同一输入两次的输出完全一样。

import { mkdir, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { compileStaticSiteRelease } from './compiler.ts'
import { buildDemoCompileInput } from './demo-site.ts'
import { FULL_BLOCK_REGISTRY } from './extended-blocks.ts'

export async function renderDemoSite(outDir: string): Promise<{ outDir: string; files: string[] }> {
  const root = path.resolve(outDir)
  const artifact = compileStaticSiteRelease(buildDemoCompileInput(), FULL_BLOCK_REGISTRY)
  const files = Object.keys(artifact.files).sort()
  for (const rel of files) {
    const target = path.resolve(root, rel)
    // 编译器给的都是相对路径；写到输出目录之外的一律拒绝
    if (target !== root && !target.startsWith(`${root}${path.sep}`)) throw new Error(`拒绝写到输出目录之外：${rel}`)
  }
  for (const rel of files) {
    const target = path.resolve(root, rel)
    await mkdir(path.dirname(target), { recursive: true })
    await writeFile(target, artifact.files[rel]?.content ?? '', 'utf8')
  }
  return { outDir: root, files }
}

const invokedDirectly = process.argv[1] !== undefined && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href
if (invokedDirectly) {
  const out = process.argv[2] ?? path.resolve(path.dirname(new URL(import.meta.url).pathname), '../../../.data/renderer-demo')
  const res = await renderDemoSite(out)
  console.log(`演示站点已渲染：${res.files.length} 个文件 → ${res.outDir}`)
}
