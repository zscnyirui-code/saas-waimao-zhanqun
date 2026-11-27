// @platform/crm-inquiries 领域服务装配入口（A6/D1/D2/D3/D4/D5）

import { createInboxAndReplyHandlers } from './inbox-and-reply.ts'
import { createSpamAndIntakeHandlers } from './spam-and-intake.ts'
import { createCrmInquiriesStore } from './store.ts'
import { createStorefrontChatHandlers } from './storefront-chat.ts'
import type { CrmInquiriesDeps, CrmInquiriesService } from './types.ts'

export * from './types.ts'

/** 创建 A6/D1/D2/D3/D4/D5 纯后端领域服务实例 */
export function createCrmInquiriesService(deps: CrmInquiriesDeps): CrmInquiriesService {
  const store = createCrmInquiriesStore(deps)
  return {
    ...createSpamAndIntakeHandlers(store),
    ...createInboxAndReplyHandlers(store),
    ...createStorefrontChatHandlers(store),
  }
}
