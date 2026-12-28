// The names people read for the task keys stored with charges.
const NAMES: Record<string, readonly [en: string, zh: string]> = {
  'site.patch': ['Editor AI edit', '编辑器 AI 修改'],
  'reply.draft': ['AI reply draft', 'AI 回复起草'],
  'product.copy': ['Product text draft', '产品文案起草'],
  'product.translate': ['Product text translation', '产品文案翻译'],
  'inquiry.ai_reply_draft': ['Inquiry AI reply draft', '询盘智能回复草稿'],
  'catalog.multilingual_translate': ['Catalog multilingual translation', '商品多语言目录翻译'],
  'weekly_report.ai_summary': ['Weekly operations summary', '经营周报摘要'],
  'social.aggregator_publish': ['Social aggregator publish', '社媒聚合发布'],
  'sandbox.test_charge': ['Sandbox test charge', '沙盒测试扣费'],
}

/** The stored key itself for a task without a name, so nothing is mislabelled */
export function walletTaskName(taskKey: string, locale: string): string {
  return NAMES[taskKey]?.[locale === 'en' ? 0 : 1] ?? taskKey
}
