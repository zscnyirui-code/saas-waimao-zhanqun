'use client'

// NumberTicker（Wave 1 PR-03 升级为 @number-flow/react）：
// 首次渲染（含服务端渲染）与减少动效模式下直接输出终值，保证无脚本、减少动效、读屏都看到真实数字；
// 客户端进入视口且允许动效时委托 @number-flow/react NumberFlow 执行平滑滚轮数字过渡。
import NumberFlow from '@number-flow/react'
import { MotionConfigContext, useInView, useReducedMotion } from 'motion/react'
import { useContext, useEffect, useRef, useState } from 'react'
import { cn } from '@/lib/utils'

function AnimatedNumberTicker({ value, locale, className }: { value: number; locale: string; className?: string }) {
  const ref = useRef<HTMLSpanElement>(null)
  const inView = useInView(ref, { once: true, margin: '0px' })
  const { reducedMotion } = useContext(MotionConfigContext)
  const osReduced = useReducedMotion()
  const reduced = reducedMotion === 'always' || (reducedMotion === 'user' && osReduced)
  const [hydrated, setHydrated] = useState(false)
  const [shown, setShown] = useState(value)

  useEffect(() => {
    if (reduced) return
    setHydrated(true)
    setShown(0)
  }, [reduced])

  useEffect(() => {
    if (!hydrated || !inView || reduced) return
    const frame = requestAnimationFrame(() => setShown(value))
    return () => cancelAnimationFrame(frame)
  }, [hydrated, inView, reduced, value])

  if (!hydrated || reduced) {
    return (
      <span ref={ref} className={cn('tabular-nums', className)}>
        {new Intl.NumberFormat(locale).format(value)}
      </span>
    )
  }

  return (
    <span ref={ref} data-number-flow="" className={cn('inline-flex tabular-nums', className)}>
      <NumberFlow value={shown} locales={locale} respectMotionPreference />
    </span>
  )
}

export function NumberTicker({ value, locale = 'en-US', className }: { value: number; locale?: string; className?: string }) {
  if (typeof IntersectionObserver === 'undefined') {
    return <span className={cn('tabular-nums', className)}>{new Intl.NumberFormat(locale).format(value)}</span>
  }
  return <AnimatedNumberTicker value={value} locale={locale} className={className} />
}
