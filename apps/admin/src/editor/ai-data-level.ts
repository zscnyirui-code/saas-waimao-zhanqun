// AI 一句话修改的数据级别判定（FU-C3-PUCK-D-GW 1F）：与网关入模前脱敏用同一套 PII 识别规则，
// 保证“判级”和“脱敏”一致。下限是 INTERNAL（草稿没发布，指令是商户内部的话）；这条路径不会产生 RESTRICTED。
import { redactPiiPayload } from '@platform/ai-gateway'
import { type DataLevel, maxDataLevel } from '@platform/core'
import type { PageData } from '@platform/sitespec'

export function classifyAiEditDataLevel(input: { page: PageData; instruction: string }): 'INTERNAL' | 'PERSONAL' {
  const { map } = redactPiiPayload({ instruction: input.instruction, page: JSON.stringify(input.page) })
  const level: DataLevel = maxDataLevel('INTERNAL', map.count > 0 ? 'PERSONAL' : 'INTERNAL')
  return level === 'PERSONAL' ? 'PERSONAL' : 'INTERNAL'
}
