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
import type { OpsWorkbenchCopy } from './workbench/primitives'

function buildLiveOpsWorkbenchCopy(wb: OpsWorkbenchCopy, locale: string): OpsWorkbenchCopy {
  const isEn = locale === 'en'
  return {
    ...wb,
    common: {
      ...wb.common,
      pendingSubmitNotice: isEn
        ? 'This form cannot save yet. Nothing was recorded, and no decision or access grant was issued.'
        : '本表单暂时无法保存：没有记录任何内容，也没有发出任何放行或授权。',
    },
    overview: {
      ...wb.overview,
      kpis: {
        activeTenants: {
          ...wb.overview.kpis.activeTenants,
          hint: isEn ? 'Live active tenant count from PostgreSQL' : '实时统计自 PostgreSQL 活跃租户总数',
        },
        inquiriesToday: {
          ...wb.overview.kpis.inquiriesToday,
          hint: isEn ? 'Live daily inquiry count from PostgreSQL' : '实时统计自 PostgreSQL 今日询盘总数',
        },
        modelCostToday: {
          ...wb.overview.kpis.modelCostToday,
          hint: isEn ? 'Live model usage charges recorded today' : '实时统计自 PostgreSQL 今日模型用量费用',
        },
        siteAvailability: {
          ...wb.overview.kpis.siteAvailability,
          hint: isEn ? 'SLO target ≥ 99.9%; external probe not recorded in DB' : '目标 SLA ≥ 99.9%，外部拨测未在库内记录',
        },
      },
      queueEmptyRow: isEn ? '0 open items in this queue in PostgreSQL.' : '当前数据库实时查询结果：0 条待处理队列记录。',
    },
    tenants: {
      ...wb.tenants,
      emptyRow: isEn ? 'No tenant records match the current filters in PostgreSQL.' : '当前筛选条件下数据库暂无匹配的租户记录。',
    },
    trustSafety: {
      ...wb.trustSafety,
      emptyRow: isEn ? 'No Trust & Safety cases match the current filters in PostgreSQL.' : '当前筛选条件下数据库暂无待处置的信任与安全工单。',
    },
    kyb: {
      ...wb.kyb,
      // 这一列放的是送审时间，不是剩余时限（库里没有 KYB 时限）。
      cols: { ...wb.kyb.cols, sla: isEn ? 'Submitted' : '提交时间' },
      kpis: {
        ...wb.kyb.kpis,
        pendingKyb: {
          ...wb.kyb.kpis.pendingKyb,
          hint: isEn ? 'Live count from kyb_case in PostgreSQL' : '实时统计自 PostgreSQL kyb_case 表',
        },
        highRiskPayout: {
          ...wb.kyb.kpis.highRiskPayout,
          hint: isEn ? 'Live open payment disputes from PostgreSQL' : '实时统计自 PostgreSQL 未结案争议记录',
        },
      },
      emptyRow: isEn
        ? 'No KYB or high-risk payout cases match the current filters in PostgreSQL.'
        : '当前筛选条件下数据库暂无待复核的企业验证或高风险收款记录。',
    },
    audit: {
      ...wb.audit,
      timeOptions: {
        ...wb.audit.timeOptions,
        custom: isEn ? 'Latest 100 entries' : '最近 100 条',
      },
      emptyRow: isEn ? 'No immutable audit log entries match the current filters in PostgreSQL.' : '当前筛选条件下数据库暂无匹配的不可篡改审计记录。',
    },
    modelGateway: {
      ...wb.modelGateway,
      kpis: {
        callsToday: {
          ...wb.modelGateway.kpis.callsToday,
          hint: isEn ? 'Model calls recorded today in PostgreSQL' : '今天记录在 PostgreSQL 中的模型调用次数',
        },
        costToday: {
          ...wb.modelGateway.kpis.costToday,
          hint: isEn ? 'Aggregated from stored model_call rows today' : '按今日 model_call 表实时汇总',
        },
        attackRegression: {
          ...wb.modelGateway.kpis.attackRegression,
          hint: isEn ? 'Latest finished injection regression run in eval_run' : 'eval_run 表最近一次完成的注入回归记录',
        },
      },
      emptyRow: isEn ? 'No model gateway routing policies stored in PostgreSQL.' : '当前数据库暂无已登记的模型网关路由策略。',
      featureCostCaption: isEn ? "Today's model spend by product feature (stored in PostgreSQL)" : '今日模型成本按功能分摊（PostgreSQL 实时汇总）',
    },
    metering: {
      ...wb.metering,
      kpis: {
        varianceRate: {
          ...wb.metering.kpis.varianceRate,
          hint: isEn ? 'No external provider bill imported for variance comparison' : '尚未导入外部供应商账单，无偏差数值',
        },
        thirdPartyAdvance: {
          ...wb.metering.kpis.thirdPartyAdvance,
          hint: isEn ? 'Monthly third-party per-use cost from usage_charge' : 'usage_charge 表本月第三方按次成本汇总',
        },
        walletRecovered: {
          ...wb.metering.kpis.walletRecovered,
          hint: isEn ? 'Monthly usage charged to tenant wallets from usage_charge' : 'usage_charge 表本月租户钱包扣收汇总',
        },
        dailyAnomaly: {
          ...wb.metering.kpis.dailyAnomaly,
          hint: isEn ? 'Throttle events are not recorded yet' : '暂未记录限流异常事件',
        },
      },
      emptyRow: isEn ? 'No usage charges recorded for this month in PostgreSQL.' : '本月数据库暂无用量扣费与对账明细记录。',
    },
    compliance: {
      ...wb.compliance,
      kpis: {
        activeBreaches: {
          ...wb.compliance.kpis.activeBreaches,
          hint: isEn ? 'Open non-drill incidents in breach_incident' : 'breach_incident 表中未结案的非演练事件',
        },
        lastDrill: {
          ...wb.compliance.kpis.lastDrill,
          hint: isEn ? 'Latest BREACH_RESPONSE drill in drill_record' : 'drill_record 表最近一条泄露演练记录',
        },
        openDsar: {
          ...wb.compliance.kpis.openDsar,
          hint: isEn ? 'Live uncapped count from data_subject_request' : '实时统计自 data_subject_request 表未结案总数',
        },
      },
      emptyRow: isEn ? '0 open DSAR requests match the current filters in PostgreSQL.' : '当前筛选条件下数据库暂无待处理的 DSAR 请求。',
    },
    knowledge: {
      ...wb.knowledge,
      emptyRow: isEn
        ? 'No regulatory or platform rule entries match the current filters in PostgreSQL.'
        : '当前筛选条件下数据库暂无已登记的平台知识库规则条目。',
    },
    observability: {
      ...wb.observability,
      kpis: {
        probeSuccess: {
          ...wb.observability.kpis.probeSuccess,
          hint: isEn ? 'External synthetic probe source is not configured' : '尚未配置外部买家站点拨测来源',
        },
        pitrStatus: {
          ...wb.observability.kpis.pitrStatus,
          hint: isEn ? 'Target > 7 days. No WAL retention measurement source configured' : '目标保留超过 7 天，尚未配置测量来源',
        },
        lastRecovery: {
          ...wb.observability.kpis.lastRecovery,
          hint: isEn ? 'Latest BACKUP_RESTORE drill in drill_record' : 'drill_record 表最近一条备份恢复演练记录',
        },
        activeP0: {
          ...wb.observability.kpis.activeP0,
          hint: isEn ? 'External alert routing source is not configured' : '尚未配置外部告警路由测量来源',
        },
      },
      ossEmptySummary: isEn
        ? 'Health probes for the 9 self-hosted components (Logto / LiteLLM / Lago / Novu / Chatwoot / Umami / Langfuse / Hyperswitch / Trigger.dev) are not configured.'
        : '九大自托管组件（Logto / LiteLLM / Lago / Novu / Chatwoot / Umami / Langfuse / Hyperswitch / Trigger.dev）外部探针未配置。',
      drawer: {
        ...wb.observability.drawer,
        body: isEn
          ? 'Nothing can be switched from this page. Pause and resume automation in the Automation Control workbench.'
          : '本页不能开关任何功能；自动化的暂停与恢复请到「自动化总闸」工作台操作。',
      },
    },
    featureFlags: {
      ...wb.featureFlags,
      tabs: { ...wb.featureFlags.tabs, packs: isEn ? 'Industry Packs' : '行业包' },
      announceButton: isEn ? 'About This Page' : '本页说明',
      packsPolicy: isEn ? 'Industry packs cannot be published from this page.' : '本页不能发布行业包。',
      packsTableCaption: isEn ? 'Industry pack list' : '行业包列表',
      packsEmptyRow: isEn ? 'No industry pack matches the current filters in PostgreSQL.' : '当前筛选条件下数据库暂无匹配的行业包记录。',
      flagsEmptyRow: isEn ? 'No feature flag matches the current filters in PostgreSQL.' : '当前筛选条件下数据库暂无匹配的功能开关记录。',
      drawer: {
        ...wb.featureFlags.drawer,
        title: isEn ? 'About This Page' : '本页说明',
        subtitle: isEn ? 'This page only shows what is stored:' : '本页只展示库里现有的记录：',
        rule1: isEn ? 'Industry packs cannot be uploaded or published from this page.' : '本页不能上传或发布行业包。',
        rule2: isEn ? 'The version shown is the latest published one, which a new merchant gets.' : '列表里的版本是最新的已发布版本，新商户拿到的就是它。',
        rule3: isEn ? 'Publishing announcements to merchants is not configured.' : '向商户发布公告的功能尚未配置。',
      },
    },
    staff: {
      ...wb.staff,
      emptyRow: isEn ? 'No active platform staff members match the current filters.' : '当前筛选条件下没有匹配的平台员工记录。',
      drawer: {
        ...wb.staff.drawer,
        body: isEn
          ? 'Role changes are made by a platform administrator. Each change needs a reason and is written to the audit log.'
          : '角色变更由平台管理员操作；每次变更须填写理由，并写入审计日志。',
      },
    },
  }
}

/**
 * 平台运营台 12 屏真实业务切片（Figma 2:6 · O01–O44）：
 * - 当 URL 未传显式 ?state=loading|empty|error 时渲染对应业务切片；
 * - 已接入 app_platform 真库时展示真实租户、页脚举报、不可篡改审计、平台知识库、KYB 与 O14 员工目录数据；未连接时诚实显示 "—" + "待接入"；
 * - 所有抽屉与确认弹窗使用原生 <dialog>（mwg: dialog），表格使用语义 <table>/<caption>/<th scope="col">。
 */
export function OpsConsoleWorkbench({ section, locale, liveData }: { section: OpsSectionSlug; locale: string; liveData?: OpsLiveSectionData }) {
  const baseWb = locale === 'en' ? en.workbench : zhCN.workbench
  const wb = liveData?.connected ? buildLiveOpsWorkbenchCopy(baseWb, locale) : baseWb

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
