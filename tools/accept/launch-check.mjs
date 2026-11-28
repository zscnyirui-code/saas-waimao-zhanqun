#!/usr/bin/env node
// 开发方案 V4.4 §8.4 上线前九项检查一键实测脚本（供 pnpm launch:check 调用）。
// 输出所有九项检查的本机实测状态与受外部凭据/容器阻塞项明细，并写报告至 .eng/runtime/accept/launch-readiness.md。

import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { createLaunchReadinessRunner } from '../../packages/launch-readiness/src/index.ts'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
const jsonMode = process.argv.includes('--json')

async function main() {
  const runner = createLaunchReadinessRunner()
  const report = await runner.runAllNineLaunchChecks()

  const outDir = path.join(ROOT, '.eng', 'runtime', 'accept')
  fs.mkdirSync(outDir, { recursive: true })
  fs.writeFileSync(path.join(outDir, 'launch-readiness.json'), `${JSON.stringify(report, null, 2)}\n`, 'utf8')
  fs.writeFileSync(path.join(outDir, 'launch-readiness.md'), `${report.markdownSummary}\n`, 'utf8')

  if (jsonMode) {
    process.stdout.write(`${JSON.stringify(report, null, 2)}\n`)
  } else {
    process.stdout.write(`${report.markdownSummary}\n`)
  }

  if (!report.allLocalMechanismsGreen) {
    process.exitCode = 1
  }
}

main().catch((err) => {
  process.stderr.write(`上线前检查执行失败: ${err instanceof Error ? err.message : String(err)}\n`)
  process.exitCode = 1
})
