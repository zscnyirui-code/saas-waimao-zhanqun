'use client'

// DSN-AUTO 自动化工作台客户端协同容器：
// 将顶部全局一键停止开关（AutomationKillSwitchCard GALL / GKEEP / GALLOFF）与配方库三栏流程画布、询价表单字段设计器联动。
import { useState } from 'react'
import { AutomationKillSwitchCard } from './automation-kill-switch'
import { AutomationRecipeCanvas } from './automation-recipe-canvas'
import { InquiryFormDesigner } from './inquiry-form-designer'
import en from './messages/en.json'
import zhCN from './messages/zh-CN.json'

export interface AutomationKillSwitchCardWorkbenchProps {
  readonly locale: string
}

export function AutomationKillSwitchCardWorkbench({ locale }: AutomationKillSwitchCardWorkbenchProps) {
  const copy = locale === 'en' ? en : zhCN
  const [globalPaused, setGlobalPaused] = useState(false)

  return (
    <div className="space-y-6">
      <AutomationKillSwitchCard locale={locale} onPausedChange={setGlobalPaused} />

      <section className="rounded-[var(--radius-card)] border border-line bg-surface p-4 shadow-[var(--shadow-card)]">
        <span className="inline-flex rounded-[var(--radius-pill)] bg-ok-soft px-2.5 py-0.5 type-caption font-medium text-ok">{copy.guardrailBadge}</span>
        <p className="mt-1.5 type-caption leading-relaxed text-ink-muted">{copy.guardrailNote}</p>
      </section>

      <AutomationRecipeCanvas locale={locale} globalPaused={globalPaused} />

      <InquiryFormDesigner locale={locale} />
    </div>
  )
}
