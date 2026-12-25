// 服务与设置现状（纯服务端渲染）。只有成功的健康检查才用绿色。
import type { ServiceState, SettingState } from '@/server/ops-dev-status'
import { formatOpsMalaysiaDateTime } from '@/server/staff-session'

const COPY = {
  en: {
    servicesTitle: 'Services (checked just now)',
    settingsTitle: 'Platform settings stored in the database',
    processTitle: 'Keys of this operations process',
    processNote: 'Only whether a key is present; values are never shown. Keys held by other services are not visible from here.',
    checkedAt: 'Checked at',
    database: 'Database',
    services: { www: 'Website', admin: 'Merchant admin', ops: 'Operations console', storefront: 'Buyer sites' },
    states: {
      ok: 'Responding',
      error: 'Responding with an error',
      unreachable: 'Not reachable',
      not_configured: 'Not configured',
      unreadable: 'Could not be read',
      configured: 'Configured',
      localDefault: 'Not configured: built-in local test key in use',
      connected: 'Connected',
      notConnected: 'Not connected',
    },
    settings: {
      commission: 'Platform commission',
      referral: 'Referral share rate',
      priceList: 'Published price list',
      models: 'Model endpoints',
      flags: 'Feature flags',
      automation: 'Automation pause',
      accessGate: 'Access password page',
      sessionKey: 'Staff session signing key',
      totpKey: 'Staff two-factor encryption key',
    },
    off: 'Off',
    on: 'On',
    version: 'Version',
    enabledOf: (enabled: number, total: number) => `${enabled} of ${total} enabled`,
    pausedAll: 'All automation is paused',
    pausedSome: (n: number) => `${n} partial pause(s) active`,
    noPause: 'No pause active',
  },
  'zh-CN': {
    servicesTitle: '服务（刚刚检查）',
    settingsTitle: '数据库里的平台设置',
    processTitle: '本运营台进程的密钥',
    processNote: '只显示有没有配置，绝不显示值。其他服务持有的密钥在这里看不到。',
    checkedAt: '检查时间',
    database: '数据库',
    services: { www: '平台官网', admin: '商户后台', ops: '运营台', storefront: '买家站点' },
    states: {
      ok: '有响应',
      error: '返回错误',
      unreachable: '连不上',
      not_configured: '未配置',
      unreadable: '读取失败',
      configured: '已配置',
      localDefault: '未配置：使用内置的本机测试密钥',
      connected: '已连接',
      notConnected: '未连接',
    },
    settings: {
      commission: '平台佣金',
      referral: '推荐返利比例',
      priceList: '已发布价目表',
      models: '模型端点',
      flags: '功能开关',
      automation: '自动化暂停',
      accessGate: '访问密码网页',
      sessionKey: '员工会话签名密钥',
      totpKey: '员工两步验证加密密钥',
    },
    off: '关闭',
    on: '开启',
    version: '版本',
    enabledOf: (enabled: number, total: number) => `共 ${total} 个，启用 ${enabled} 个`,
    pausedAll: '全部自动化已暂停',
    pausedSome: (n: number) => `有 ${n} 项局部暂停`,
    noPause: '当前没有暂停',
  },
}

type Copy = (typeof COPY)['en']

function describe(s: SettingState, copy: Copy): string {
  if (s.state === 'off' || s.state === 'on') return `${s.state === 'on' ? copy.on : copy.off} · ${(s.bps / 100).toFixed(2)}%`
  if (s.state === 'set') return s.id === 'referral' ? `${(s.bps / 100).toFixed(2)}%` : `${copy.version} ${s.version}`
  if (s.state === 'count') return copy.enabledOf(s.enabled, s.total)
  if (s.state === 'pausedAll') return copy.pausedAll
  if (s.state === 'pausedSome') return copy.pausedSome(s.count)
  if (s.state === 'noPause') return copy.noPause
  return copy.states[s.state]
}

function Card({ id, title, rows }: { id: string; title: string; rows: readonly { key: string; label: string; value: string; tone?: string }[] }) {
  return (
    <section aria-labelledby={id} className="min-w-0 rounded-[var(--radius-card)] border border-line bg-surface p-4 shadow-[var(--shadow-card)]">
      <h2 id={id} className="text-sm font-semibold text-ink">
        {title}
      </h2>
      <dl className="mt-2 divide-y divide-line">
        {rows.map((row) => (
          <div key={row.key} data-state-row={row.key} className="flex flex-wrap justify-between gap-2 py-2 text-sm">
            <dt className="text-ink-muted">{row.label}</dt>
            <dd className={`font-medium [overflow-wrap:anywhere] ${row.tone ?? 'text-ink'}`}>{row.value}</dd>
          </div>
        ))}
      </dl>
    </section>
  )
}

export function LiveState({
  locale,
  checkedAtIso,
  databaseOk,
  services,
  settings,
  secrets,
}: {
  readonly locale: string
  readonly checkedAtIso: string
  readonly databaseOk: boolean
  readonly services: readonly ServiceState[]
  readonly settings: readonly SettingState[]
  readonly secrets: readonly SettingState[]
}) {
  const copy: Copy = locale === 'en' ? COPY.en : COPY['zh-CN']
  return (
    <div className="space-y-3">
      <p className="text-xs text-ink-muted">
        {copy.checkedAt} {formatOpsMalaysiaDateTime(checkedAtIso)}
      </p>
      <div className="grid gap-3 lg:grid-cols-3">
        <Card
          id="state-services"
          title={copy.servicesTitle}
          rows={[
            {
              key: 'database',
              label: copy.database,
              value: databaseOk ? copy.states.connected : copy.states.notConnected,
              tone: databaseOk ? 'text-ok' : 'text-danger',
            },
            ...services.map((s) => ({
              key: s.id,
              label: copy.services[s.id],
              value: s.httpStatus ? `${copy.states[s.state]} (HTTP ${s.httpStatus})` : copy.states[s.state],
              tone: s.state === 'ok' ? 'text-ok' : s.state === 'not_configured' ? 'text-ink' : 'text-danger',
            })),
          ]}
        />
        <Card
          id="state-settings"
          title={copy.settingsTitle}
          rows={settings.map((s) => ({ key: s.id, label: copy.settings[s.id], value: describe(s, copy) }))}
        />
        <div className="space-y-2">
          <Card id="state-process" title={copy.processTitle} rows={secrets.map((s) => ({ key: s.id, label: copy.settings[s.id], value: describe(s, copy) }))} />
          <p className="text-xs text-ink-muted">{copy.processNote}</p>
        </div>
      </div>
    </div>
  )
}
