// W07 公开状态页静态演练与维护公告数据源（UI-WW-02）：
// 仓库里没有事件来源，也没有这两次演练或维护的记录：下面两条只是通报格式的示例，页面上任何位置都要写明并非真实事件。
// 不展示可用率百分比；接入真实事件来源前不要改回记录口吻。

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
      title: '示例：发布质检拦截与版本回滚如何通报',
      summary: '示例条目，并非真实事件。展示发布被质检拦截、回退到上一版本时的通报格式。',
      categoryLabel: '示例',
      statusLabel: '并非真实事件',
      scopeNotice: '示例条目，并非真实事件。下方时间与步骤仅用于说明通报格式。',
      affectedComponents: ['买家站点构建与静态发布', '商家后台与媒体上传'],
      timeline: [
        {
          phase: 'detected',
          phaseLabel: '发现',
          atIso: '2026-12-10T02:00:00Z',
          title: '发布被质检拦下',
          detail: '此处写发现时间、哪次发布被拦下、商户看到的提示。',
        },
        {
          phase: 'mitigating',
          phaseLabel: '定位与回退',
          atIso: '2026-12-10T02:18:00Z',
          title: '确认原因并回到上一版本',
          detail: '此处写拦截原因、是否回退到上一版本、哪些页面受影响。',
        },
        {
          phase: 'resolved',
          phaseLabel: '恢复',
          atIso: '2026-12-10T02:35:00Z',
          title: '补齐后重新发布',
          detail: '此处写何时恢复、留下哪些记录、还需商户做什么。',
        },
      ],
      followUpNote: '示例条目，并非真实事件，没有后续跟进事项。',
    },
    en: {
      title: 'Example: reporting a blocked release and a rollback',
      summary: 'Example entry, not a real incident. It shows the report format for a blocked release and a rollback to the previous version.',
      categoryLabel: 'Example',
      statusLabel: 'not a real incident',
      scopeNotice: 'Example entry, not a real incident. The times and steps below only illustrate the report format.',
      affectedComponents: ['Buyer site builds & static publishing', 'Merchant console & media uploads'],
      timeline: [
        {
          phase: 'detected',
          phaseLabel: 'Detected',
          atIso: '2026-12-10T02:00:00Z',
          title: 'A release is blocked by quality checks',
          detail: 'This step would say when it was noticed, which release was blocked and what the merchant saw.',
        },
        {
          phase: 'mitigating',
          phaseLabel: 'Isolated',
          atIso: '2026-12-10T02:18:00Z',
          title: 'Find the cause and return to the previous version',
          detail: 'This step would say why it was blocked, whether the previous version was restored and which pages were affected.',
        },
        {
          phase: 'resolved',
          phaseLabel: 'Restored',
          atIso: '2026-12-10T02:35:00Z',
          title: 'Fix and publish again',
          detail: 'This step would say when service was back, what was recorded and whether the merchant has to do anything.',
        },
      ],
      followUpNote: 'Example entry, not a real incident, so there is nothing to follow up.',
    },
  },
  {
    id: 'prelaunch-mail-queue-maintenance-2026-12',
    publishedAtIso: '2026-12-12T06:28:00Z',
    zhCN: {
      title: '示例：发信通道故障与降级如何通报',
      summary: '示例条目，并非真实事件。展示外部邮件通道拒收、改用站内通知时的通报格式。',
      categoryLabel: '示例',
      statusLabel: '并非真实事件',
      scopeNotice: '示例条目，并非真实事件。下方时间与步骤仅用于说明通报格式。',
      affectedComponents: ['买家询盘接收与邮件通知', '商家后台与媒体上传'],
      timeline: [
        {
          phase: 'detected',
          phaseLabel: '发现',
          atIso: '2026-12-12T06:00:00Z',
          title: '外部邮件通道拒收',
          detail: '此处写发现时间、哪些通知受影响、询盘记录是否完整。',
        },
        {
          phase: 'mitigating',
          phaseLabel: '定位与降级',
          atIso: '2026-12-12T06:14:00Z',
          title: '改用站内通知',
          detail: '此处写如何改用站内通知跟进、重发时如何避免重复。',
        },
        {
          phase: 'resolved',
          phaseLabel: '恢复',
          atIso: '2026-12-12T06:28:00Z',
          title: '恢复发信并说明经过',
          detail: '此处写何时恢复、是否有通知需要补发、后续改进。',
        },
      ],
      followUpNote: '示例条目，并非真实事件，没有后续跟进事项。',
    },
    en: {
      title: 'Example: reporting an email delivery fault and the fallback',
      summary: 'Example entry, not a real incident. It shows the report format for rejected outbound email and the in-app fallback.',
      categoryLabel: 'Example',
      statusLabel: 'not a real incident',
      scopeNotice: 'Example entry, not a real incident. The times and steps below only illustrate the report format.',
      affectedComponents: ['Buyer inquiry intake & email notifications', 'Merchant console & media uploads'],
      timeline: [
        {
          phase: 'detected',
          phaseLabel: 'Detected',
          atIso: '2026-12-12T06:00:00Z',
          title: 'The email provider rejects messages',
          detail: 'This step would say when it was noticed, which notices were affected and whether inquiry records are complete.',
        },
        {
          phase: 'mitigating',
          phaseLabel: 'Fallback',
          atIso: '2026-12-12T06:14:00Z',
          title: 'Switch to in-app notices',
          detail: 'This step would say how to follow up from in-app notices and how repeat sends are avoided.',
        },
        {
          phase: 'resolved',
          phaseLabel: 'Restored',
          atIso: '2026-12-12T06:28:00Z',
          title: 'Email resumes and the event is written up',
          detail: 'This step would say when sending resumed, whether any notice must be resent and what changes follow.',
        },
      ],
      followUpNote: 'Example entry, not a real incident, so there is nothing to follow up.',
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
    heading: '事件通报示例',
    subtitle: '本页尚未记录过任何真实事件。以下条目仅为示例，用来说明发生事件时我们如何通报。',
    viewDetail: '查看时间线详情',
    publishedPrefix: '示例时间（UTC）',
    detailEyebrow: '服务状态 · 事件与维护详情',
    backToStatus: '返回公开状态页',
    affectedHeading: '涉及服务组件',
    timelineHeading: '阶段时间线',
    followUpHeading: '后续跟进说明',
    notFoundTitle: '未找到对应状态公告',
  },
  en: {
    heading: 'Example of how we report an incident',
    subtitle: 'No real incident has been recorded on this page. The entries below are examples that show how we would report one.',
    viewDetail: 'View timeline details',
    publishedPrefix: 'Example date (UTC)',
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
