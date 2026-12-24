'use client'

import en from './messages/en.json'
import zhCN from './messages/zh-CN.json'
import type { OpsSectionSlug } from './ops-nav'
import { AuditWorkbench, KybWorkbench, TrustSafetyWorkbench } from './workbench/moderation-audit'
import type { OpsLiveSectionData } from './workbench/ops-live-client'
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
 * - 已接入 app_platform 真库时展示真实租户、页脚举报、不可篡改审计与 O14 员工目录数据；未连接时诚实显示 "—" + "待接入"；
 * - 所有抽屉与确认弹窗使用原生 <dialog>（mwg: dialog），表格使用语义 <table>/<caption>/<th scope="col">。
 */
export function OpsConsoleWorkbench({ section, locale, liveData }: { section: OpsSectionSlug; locale: string; liveData?: OpsLiveSectionData }) {
  const wb = locale === 'en' ? en.workbench : zhCN.workbench

  return (
    <div data-ops-workbench={section} data-ops-live-connected={liveData?.connected ? 'true' : undefined} className="min-w-0">
      {section === 'overview' ? <OverviewWorkbench wb={wb} locale={locale} liveData={liveData} /> : null}
      {section === 'tenants' ? <TenantsWorkbench wb={wb} locale={locale} liveData={liveData} /> : null}
      {section === 'trust-safety' ? <TrustSafetyWorkbench wb={wb} locale={locale} liveData={liveData} /> : null}
      {section === 'kyb' ? <KybWorkbench wb={wb} locale={locale} liveData={liveData} /> : null}
      {section === 'audit' ? <AuditWorkbench wb={wb} locale={locale} liveData={liveData} /> : null}
      {section === 'model-gateway' ? <ModelGatewayWorkbench wb={wb} locale={locale} liveData={liveData} /> : null}
      {section === 'metering' ? <MeteringWorkbench wb={wb} locale={locale} liveData={liveData} /> : null}
      {section === 'compliance' ? <ComplianceWorkbench wb={wb} locale={locale} liveData={liveData} /> : null}
      {section === 'knowledge' ? <KnowledgeWorkbench wb={wb} locale={locale} liveData={liveData} /> : null}
      {section === 'observability' ? <ObservabilityWorkbench wb={wb} locale={locale} liveData={liveData} /> : null}
      {section === 'feature-flags' ? <FeatureFlagsWorkbench wb={wb} locale={locale} liveData={liveData} /> : null}
      {section === 'staff' ? <StaffWorkbench wb={wb} locale={locale} liveData={liveData} /> : null}
    </div>
  )
}
