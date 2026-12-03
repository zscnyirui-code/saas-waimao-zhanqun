// 重新生成区块 × 主题视觉回归基线（FIX-M-J3）。只在有意改动主题或区块样式后运行，并把生成的文件随改动一起提交、在 PR 里说明。
import { writeFileSync } from 'node:fs'
import { createQualityGateMatrixService, VISUAL_BASELINE_PATH } from '../src/quality-gate-matrix.ts'

const res = createQualityGateMatrixService().verifyVisualBlockThemeMatrix({ baseline: {} })
if (!res.deterministicMatch) throw new Error('同一份代码两次渲染结果不同，不能生成基线')
const digests = Object.fromEntries(Object.entries(res.snapshotDigests).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)))
writeFileSync(VISUAL_BASELINE_PATH, `${JSON.stringify({ schema: 1, kind: 'markup-css-sha256', digests }, null, 2)}\n`, 'utf8')
console.log(`已写入 ${Object.keys(digests).length} 条视觉基线：${VISUAL_BASELINE_PATH}`)
