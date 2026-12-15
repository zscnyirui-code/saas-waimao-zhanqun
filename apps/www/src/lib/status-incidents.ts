// W07 公开状态页静态演练与维护公告数据源（UI-WW-02）：
// 严守诚实数据红线：零假可用性百分比（无 99.x% / 100% uptime）、零虚构线上事故数，
// 仅记录发布前基线演练与维护公告口径，实时巡检数据源接入前继续在 /status 标明「状态源待接入 / 静态说明」。

export type StatusIncidentPhase = 'detected' | 'mitigating' | 'resolved'

export interface StatusIncidentTimelineStep {
  readonly phase: StatusIncidentPhase
  readonly phaseLabel: string
  readonly atIso: string
  readonly title: string
  readonly detail: string
}

export interface StatusIncidentView {
  readonly id: string
  readonly title: string
  readonly summary: string
  readonly categoryLabel: string
  readonly statusLabel: string
  readonly scopeNotice: string
  readonly publishedAtIso: string
  readonly affectedComponents: readonly string[]
  readonly timeline: readonly StatusIncidentTimelineStep[]
  readonly followUpNote: string
}

interface RawIncidentRecord {
  readonly id: string
  readonly publishedAtIso: string
  readonly zhCN: Omit<StatusIncidentView, 'id' | 'publishedAtIso'>
  readonly en: Omit<StatusIncidentView, 'id' | 'publishedAtIso'>
}

const STATIC_INCIDENTS: readonly RawIncidentRecord[] = [
  {
    id: 'prelaunch-publish-drill-2026-12',
    publishedAtIso: '2026-12-10T02:35:00Z',
    zhCN: {
      title: '发布管线回滚与质检闸门演练记录（发布前基线）',
      summary: '在上线前预备环境完成一次静态发布质检阻断与版本回滚演练，验证商家站点发布中断时可回退至上一已核验版本。',
      categoryLabel: '发布前基线演练',
      statusLabel: '演练已归档',
      scopeNotice: '本条目为发布前内部演练与基线公告记录，不代表公开生产故障统计；实时巡检数据源待接入。',
      affectedComponents: ['买家站点构建与静态发布', '商家后台与媒体上传'],
      timeline: [
        {
          phase: 'detected',
          phaseLabel: '演练启动',
          atIso: '2026-12-10T02:00:00Z',
          title: '注入待核验事实阻断样本并触发发布质检闸门',
          detail: '在隔离预备环境发起一次包含未确认事实条目的发布请求，验证发布闸门按预期拦截上线并返回定位链接。',
        },
        {
          phase: 'mitigating',
          phaseLabel: '定位与回滚验证',
          atIso: '2026-12-10T02:18:00Z',
          title: '核对质检报告阻断明细并执行上一版本回滚校验',
          detail: '在发布记录台核对阻断项详情后，对前序已上线版本执行回滚回归验证，确认既有公开页面与历史报价快照保持完整。',
        },
        {
          phase: 'resolved',
          phaseLabel: '恢复与复盘归档',
          atIso: '2026-12-10T02:35:00Z',
          title: '演练闭环并留存操作审计轨迹',
          detail: '补齐确认记录后重新发布通过，操作人、时间戳与版本清单完整写入审计记录；本次演练未影响任何外部域名。',
        },
      ],
      followUpNote: '实时自动化监控接入前，平台将在本页持续以静态公告方式同步维护窗口与上线前演练复盘。',
    },
    en: {
      title: 'Release pipeline rollback and QA gate drill record (Pre-launch baseline)',
      summary: 'Completed a pre-launch staging drill validating release QA blocking and rollback to the previous verified snapshot.',
      categoryLabel: 'Pre-launch drill',
      statusLabel: 'Archived',
      scopeNotice:
        'This entry records a pre-launch operational drill and baseline notice rather than live production outage metrics. Live telemetry awaits integration.',
      affectedComponents: ['Buyer site builds & static publishing', 'Merchant console & media uploads'],
      timeline: [
        {
          phase: 'detected',
          phaseLabel: 'Initiated',
          atIso: '2026-12-10T02:00:00Z',
          title: 'Triggered release QA gate with an unconfirmed fact fixture',
          detail:
            'Submitted a release candidate containing an unconfirmed fact entry in an isolated staging workspace and verified that publishing was blocked with a direct fix link.',
        },
        {
          phase: 'mitigating',
          phaseLabel: 'Isolation & rollback check',
          atIso: '2026-12-10T02:18:00Z',
          title: 'Reviewed blocking QA findings and verified snapshot rollback',
          detail:
            'Inspected the blocking findings in the release log and verified rolling back to the prior verified release without altering historical quote snapshots.',
        },
        {
          phase: 'resolved',
          phaseLabel: 'Restored & archived',
          atIso: '2026-12-10T02:35:00Z',
          title: 'Completed verification and archived audit trail',
          detail:
            'Re-published cleanly after confirming the required fact entry. Actor, timestamp, and release records were preserved with zero impact on external domains.',
        },
      ],
      followUpNote: 'Until live automated telemetry is connected, maintenance windows and pre-launch operational drills are published here as static notices.',
    },
  },
  {
    id: 'prelaunch-mail-queue-maintenance-2026-12',
    publishedAtIso: '2026-12-12T06:28:00Z',
    zhCN: {
      title: '询盘发信队列切换与退信降级维护公告（发布前基线）',
      summary: '核验外部邮件通道退信或暂不可用时的站内通知保底队列与同号恢复流程，确保买家询盘原记录不丢失。',
      categoryLabel: '维护公告',
      statusLabel: '已完成',
      scopeNotice: '本条目为发布前维护与降级演练公告，不包含任何历史可用率百分比；实时邮件投递监控待接入。',
      affectedComponents: ['买家询盘接收与邮件通知', '商家后台与媒体上传'],
      timeline: [
        {
          phase: 'detected',
          phaseLabel: '维护启动',
          atIso: '2026-12-12T06:00:00Z',
          title: '开启预备环境询盘发信队列切换窗口',
          detail: '验证邮件通道返回临时拒收时，原询盘编号保持不变且收件箱完整保留买家原文与附件记录。',
        },
        {
          phase: 'mitigating',
          phaseLabel: '保底队列验证',
          atIso: '2026-12-12T06:14:00Z',
          title: '切换站内通知队列并核对同号重试边界',
          detail: '核验团队可改用站内通知跟进，并在重发前阻止重复提交；已读状态与买家是否获回复严格分开展示。',
        },
        {
          phase: 'resolved',
          phaseLabel: '维护结束',
          atIso: '2026-12-12T06:28:00Z',
          title: '维护窗口关闭并完成降级路径归档',
          detail: '确认降级与同号恢复状态机行为一致，维护公告归档备查；企业既有邮箱 MX 记录不受任何平台维护影响。',
        },
      ],
      followUpNote: '外部邮件传输服务正式接入后，投递回执与通道告警将接入实时状态巡检面板。',
    },
    en: {
      title: 'Inquiry outbound queue cutover and bounce fallback maintenance (Pre-launch baseline)',
      summary: 'Verified the in-app fallback queue and same-ID retry boundaries when outbound email delivery temporarily rejects a notification.',
      categoryLabel: 'Maintenance notice',
      statusLabel: 'Completed',
      scopeNotice:
        'This entry records a pre-launch maintenance and fallback drill without reporting availability percentages. Live mail delivery telemetry awaits integration.',
      affectedComponents: ['Buyer inquiry intake & email notifications', 'Merchant console & media uploads'],
      timeline: [
        {
          phase: 'detected',
          phaseLabel: 'Window opened',
          atIso: '2026-12-12T06:00:00Z',
          title: 'Opened staging maintenance window for outbound queue cutover',
          detail: 'Confirmed that temporary outbound rejections preserve the original inquiry ID, buyer message, and attachment metadata intact.',
        },
        {
          phase: 'mitigating',
          phaseLabel: 'Fallback verification',
          atIso: '2026-12-12T06:14:00Z',
          title: 'Validated in-app fallback queue and duplicate-retry guard',
          detail:
            'Verified that teams can switch to in-app notifications without recreating the inquiry, while tracking teammate read status separately from buyer replies.',
        },
        {
          phase: 'resolved',
          phaseLabel: 'Completed',
          atIso: '2026-12-12T06:28:00Z',
          title: 'Closed maintenance window and archived verification notes',
          detail: 'Confirmed consistent fallback and recovery transitions. Existing merchant email MX records remain untouched during platform maintenance.',
        },
      ],
      followUpNote: 'Once live outbound mail transport is connected, channel alerts will feed directly into the live status summary.',
    },
  },
] as const

export const STATIC_STATUS_INCIDENT_IDS: readonly string[] = Object.freeze(STATIC_INCIDENTS.map((record) => record.id))

const KNOWN_STATUS_INCIDENT_ID_SET: ReadonlySet<string> = new Set(STATIC_STATUS_INCIDENT_IDS)
const CANONICAL_INCIDENT_SLUG_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/

export function isKnownStatusIncidentId(id: string): boolean {
  if (typeof id !== 'string' || !CANONICAL_INCIDENT_SLUG_RE.test(id)) return false
  return KNOWN_STATUS_INCIDENT_ID_SET.has(id)
}

const SECTION_COPY = {
  'zh-CN': {
    heading: '历史演练与维护公告',
    subtitle: '以下为发布前基线静态记录，仅用于公开运维与演练透明度，不包含实时可用率百分比或虚假线上故障计数。',
    viewDetail: '查看时间线详情',
    publishedPrefix: '归档时间（UTC）',
    detailEyebrow: '服务状态 · 事件与维护详情',
    backToStatus: '返回公开状态页',
    affectedHeading: '涉及服务组件',
    timelineHeading: '阶段时间线',
    followUpHeading: '后续跟进说明',
    notFoundTitle: '未找到对应状态公告',
  },
  en: {
    heading: 'Historical drills & maintenance notices',
    subtitle:
      'Static pre-launch baseline records published for operational transparency. No availability percentages or fabricated production incident counts are shown.',
    viewDetail: 'View timeline details',
    publishedPrefix: 'Archived (UTC)',
    detailEyebrow: 'Service status · Incident & maintenance detail',
    backToStatus: 'Back to Service Status',
    affectedHeading: 'Affected components',
    timelineHeading: 'Timeline',
    followUpHeading: 'Follow-up note',
    notFoundTitle: 'Status notice not found',
  },
} as const

export function getStatusIncidentsSectionCopy(locale: string) {
  return locale === 'en' ? SECTION_COPY.en : SECTION_COPY['zh-CN']
}

function toView(record: RawIncidentRecord, locale: string): StatusIncidentView {
  const localized = locale === 'en' ? record.en : record.zhCN
  return {
    id: record.id,
    publishedAtIso: record.publishedAtIso,
    ...localized,
  }
}

export function listStatusIncidents(locale: string): readonly StatusIncidentView[] {
  return STATIC_INCIDENTS.map((record) => toView(record, locale))
}

export function getStatusIncidentById(id: string, locale: string): StatusIncidentView | null {
  if (!isKnownStatusIncidentId(id)) return null
  const found = STATIC_INCIDENTS.find((record) => record.id === id)
  return found ? toView(found, locale) : null
}
