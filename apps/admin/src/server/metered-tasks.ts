// The AI tasks of this product that are charged to the wallet, under the task key stored with each charge. Only tasks
// that exist are listed: a page must not show a price for something no feature charges. `route` is the merchant's model
// choice that answers the task and `dataLevel` what it sends, so a new task is one more line here.
import type { DataLevel } from '@platform/core'
import type { RoutingTaskKey } from '@/app/settings/model/routing/task-routing-matrix-model'

export interface MeteredTask {
  readonly key: string
  readonly route: RoutingTaskKey
  readonly dataLevel: DataLevel
  readonly href: string
  readonly en: string
  readonly zh: string
}

export const EDITOR_AI_TASK: MeteredTask = {
  key: 'site.patch',
  route: 'assistant',
  dataLevel: 'INTERNAL',
  href: '/editor',
  en: 'Editor AI edit',
  zh: '编辑器 AI 修改',
}

export const REPLY_DRAFT_METERED: MeteredTask = {
  key: 'reply.draft',
  route: 'reply',
  dataLevel: 'PERSONAL',
  href: '/inquiries',
  en: 'AI reply draft',
  zh: 'AI 回复起草',
}

export const PRODUCT_COPY_METERED: MeteredTask = {
  key: 'product.copy',
  route: 'site',
  dataLevel: 'INTERNAL',
  href: '/products',
  en: 'Product text draft',
  zh: '产品文案起草',
}

export const PRODUCT_TRANSLATE_METERED: MeteredTask = {
  key: 'product.translate',
  route: 'site',
  dataLevel: 'INTERNAL',
  href: '/products',
  en: 'Product text translation',
  zh: '产品文案翻译',
}

export const METERED_TASKS: readonly MeteredTask[] = [EDITOR_AI_TASK, REPLY_DRAFT_METERED, PRODUCT_COPY_METERED, PRODUCT_TRANSLATE_METERED]
