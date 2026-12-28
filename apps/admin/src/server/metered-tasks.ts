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

export const METERED_TASKS: readonly MeteredTask[] = [EDITOR_AI_TASK]
