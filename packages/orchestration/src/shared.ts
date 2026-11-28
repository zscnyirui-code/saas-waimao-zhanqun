// 编排层共享内部状态追踪器、上下文校验与脱敏辅助函数（仅限 @platform/orchestration 内部使用）。

import { redactPiiText } from '@platform/ai-gateway'
import type { MediaAssetRecord, ProductCatalogItem } from '@platform/catalog-facts'
import type { TenantContext } from '@platform/core'
import { AppError, can } from '@platform/core'
import type { ConnectedSocialAccount } from '@platform/growth-ops'
import type { BoundDomainRecord } from '@platform/site-engine'
import type { TenancyService } from '@platform/tenancy'
import type { LockedPayoutAccount } from '@platform/trade-payments'

export interface RuntimeTrackers {
  lastActiveTenantId: string
  readonly productsByTenant: Map<string, Map<string, ProductCatalogItem>>
  readonly assetsByTenant: Map<string, Map<string, MediaAssetRecord>>
  readonly customDomainsByTenant: Map<string, Map<string, BoundDomainRecord>>
  readonly subdomainsByTenant: Map<string, Set<string>>
  readonly socialAccountsByTenant: Map<string, Map<string, ConnectedSocialAccount>>
  readonly payoutAccountsByTenant: Map<string, Map<string, LockedPayoutAccount>>
  readonly publishedReleaseByTenant: Map<string, string>
}

export function createRuntimeTrackers(): RuntimeTrackers {
  return {
    lastActiveTenantId: '',
    productsByTenant: new Map(),
    assetsByTenant: new Map(),
    customDomainsByTenant: new Map(),
    subdomainsByTenant: new Map(),
    socialAccountsByTenant: new Map(),
    payoutAccountsByTenant: new Map(),
    publishedReleaseByTenant: new Map(),
  }
}

export function requireNonEmptyText(value: unknown, fieldName: string): string {
  if (typeof value !== 'string' || value.trim().length === 0) {
    throw new AppError('invalid_input', `${fieldName} must be a non-empty string`)
  }
  return value.trim()
}

/** 校验当前租户上下文对只读功能（诊断、问答、统计）有效 */
export function assertMemberReadAccess(tenancy: TenancyService, ctx: TenantContext): void {
  const member = { role: ctx.role, grants: ctx.grants }
  if (can(member, 'inquiry.view', 'read')) {
    tenancy.assertAccess(ctx, 'inquiry.view', 'read')
    return
  }
  if (can(member, 'page.edit', 'read')) {
    tenancy.assertAccess(ctx, 'page.edit', 'read')
    return
  }
  tenancy.assertAccess(ctx, 'inquiry.view', 'read')
}

const UNLABELED_WECHAT_LABEL_RE = /((?:wechat|vx|weixin|微信(?:号|账号)?)(?:\s*id)?(?:\s*[:：]\s*|\s+))([A-Za-z0-9_-][A-Za-z0-9._-]{3,})/gi
const STANDALONE_WX_ID_RE = /\b(?:wx|wxid)_[A-Za-z0-9_-]{3,}\b/gi

/** 在 H1 脱敏基础上补充无冒号微信账号与 wx_/wxid_ 标识符脱敏 */
export function sanitizePiiTextExtended(rawText: string): string {
  const base = redactPiiText(rawText).text
  return base
    .replace(UNLABELED_WECHAT_LABEL_RE, (_full, prefix: string, value: string) => {
      if (value.startsWith('[[PII_')) return `${prefix}${value}`
      return `${prefix}[[PII_WECHAT_SANITIZED]]`
    })
    .replace(STANDALONE_WX_ID_RE, '[[PII_WECHAT_SANITIZED]]')
}
