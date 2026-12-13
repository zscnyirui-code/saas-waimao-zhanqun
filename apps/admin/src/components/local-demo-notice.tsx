import Link from 'next/link'
import { Button } from '@/components/ui/button'

const COPY = {
  'zh-CN': {
    badge: '本地体验模式',
    title: '当前为本地体验会话，尚未关联正式企业账号',
    body: '当前为本地体验会话，尚未关联正式企业账号，暂不拉取租户实时权限清单。完成企业自助开通后，将自动恢复实时数据读取。',
    action: '前往自助开通向导',
  },
  en: {
    badge: 'Local Preview Session',
    title: 'Local preview session without a provisioned company account',
    body: 'You are signed in with a local preview session without a provisioned company workspace yet. Live tenant-scoped lists are paused until onboarding is completed.',
    action: 'Open Onboarding Wizard',
  },
} as const

/** 本地体验会话的温和中性提示（不使用 role="alert" 或红色错误样式）。 */
export function LocalDemoNotice({ locale }: { locale: string }) {
  const copy = locale === 'en' ? COPY.en : COPY['zh-CN']

  return (
    <div
      data-local-demo-notice=""
      className="mt-3 flex flex-col gap-3 rounded-[var(--radius-control)] border border-line bg-canvas p-4 sm:flex-row sm:items-center sm:justify-between"
    >
      <div className="min-w-0 space-y-1">
        <span className="inline-flex rounded-full bg-surface-muted px-2.5 py-0.5 text-xs font-medium text-ink-muted">{copy.badge}</span>
        <p className="text-sm font-medium text-ink">{copy.title}</p>
        <p className="text-xs leading-relaxed text-ink-muted">{copy.body}</p>
      </div>
      <Button asChild variant="outline" className="min-h-11 shrink-0">
        <Link href="/onboarding">{copy.action}</Link>
      </Button>
    </div>
  )
}
