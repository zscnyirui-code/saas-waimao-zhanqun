'use client'

// Magic UI NumberTicker（源码拷入，MIT），基于 motion。
// 首次渲染（含服务端渲染）直接输出终值，所以无脚本、减少动效、读屏都看到真实数字；
// 客户端水合后仅在“允许动效”且支持 IntersectionObserver 时，元素进入视口才从 0 滚到终值，只改文本，不动布局。
import { animate, MotionConfigContext, useInView, useReducedMotion } from 'motion/react'
import { useContext, useEffect, useRef } from 'react'
import { cn } from '@/lib/utils'

function AnimatedNumberTicker({ value, locale, className }: { value: number; locale: string; className?: string }) {
  const ref = useRef<HTMLSpanElement>(null)
  const inView = useInView(ref, { once: true, margin: '0px' })
  const { reducedMotion } = useContext(MotionConfigContext)
  const osReduced = useReducedMotion()
  const reduced = reducedMotion === 'always' || (reducedMotion === 'user' && osReduced)

  useEffect(() => {
    const el = ref.current
    if (!el || !inView || reduced) return
    const fmt = new Intl.NumberFormat(locale)
    const controls = animate(0, value, {
      duration: 0.9,
      ease: 'easeOut',
      onUpdate: (v) => {
        el.textContent = fmt.format(Math.round(v))
      },
      onComplete: () => {
        el.textContent = fmt.format(value)
      },
    })
    return () => {
      controls.stop()
      el.textContent = fmt.format(value)
    }
  }, [inView, reduced, value, locale])

  return (
    <span ref={ref} className={cn('tabular-nums', className)}>
      {new Intl.NumberFormat(locale).format(value)}
    </span>
  )
}

export function NumberTicker({ value, locale = 'en-US', className }: { value: number; locale?: string; className?: string }) {
  if (typeof IntersectionObserver === 'undefined') {
    return <span className={cn('tabular-nums', className)}>{new Intl.NumberFormat(locale).format(value)}</span>
  }
  return <AnimatedNumberTicker value={value} locale={locale} className={className} />
}
