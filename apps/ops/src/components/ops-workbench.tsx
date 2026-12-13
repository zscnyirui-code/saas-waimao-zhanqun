'use client'

import en from './messages/en.json'
import zhCN from './messages/zh-CN.json'
import type { OpsSectionSlug } from './ops-nav'
import { AuditWorkbench, KybWorkbench, TrustSafetyWorkbench } from './workbench/moderation-audit'
import { OverviewWorkbench, TenantsWorkbench } from './workbench/overview-tenants'
import {
  ComplianceWorkbench,
  FeatureFlagsWorkbench,
  KnowledgeWorkbench,
  MeteringWorkbench,
  ModelGatewayWorkbench,
  ObservabilityWorkbench,
  StaffWorkbench,
} from './workbench/platform-ops'

/**
 * 平台运营台 12 屏真实业务切片（Figma 2:6 · O01–O44）：
 * - 当 URL 未传显式 ?state=loading|empty|error 时渲染对应业务切片；
 * - 全部指标未接实时源一律显示 "—" + "待接入"（Pending connection），绝不伪造运营数字；
 * - 所有抽屉使用原生 <dialog>（mwg: dialog），表格使用语义 <table>/<caption>/<th scope="col">。
 */
export function OpsConsoleWorkbench({ section, locale }: { section: OpsSectionSlug; locale: string }) {
  const wb = locale === 'en' ? en.workbench : zhCN.workbench

  return (
    <div data-ops-workbench={section} className="min-w-0">
      {section === 'overview' ? <OverviewWorkbench wb={wb} /> : null}
      {section === 'tenants' ? <TenantsWorkbench wb={wb} /> : null}
      {section === 'trust-safety' ? <TrustSafetyWorkbench wb={wb} /> : null}
      {section === 'kyb' ? <KybWorkbench wb={wb} /> : null}
      {section === 'audit' ? <AuditWorkbench wb={wb} /> : null}
      {section === 'model-gateway' ? <ModelGatewayWorkbench wb={wb} /> : null}
      {section === 'metering' ? <MeteringWorkbench wb={wb} /> : null}
      {section === 'compliance' ? <ComplianceWorkbench wb={wb} /> : null}
      {section === 'knowledge' ? <KnowledgeWorkbench wb={wb} /> : null}
      {section === 'observability' ? <ObservabilityWorkbench wb={wb} /> : null}
      {section === 'feature-flags' ? <FeatureFlagsWorkbench wb={wb} /> : null}
      {section === 'staff' ? <StaffWorkbench wb={wb} /> : null}
    </div>
  )
}
