'use client'

import { MotionConfig } from 'motion/react'
import type { ReactNode } from 'react'

/** 全站动效设置：跟随系统“减少动态效果”（C2）。motion 的动画只动 opacity / transform。 */
export function MotionProvider({ children }: { children: ReactNode }) {
  return <MotionConfig reducedMotion="user">{children}</MotionConfig>
}
