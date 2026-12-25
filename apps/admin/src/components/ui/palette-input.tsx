'use client'

import { Command, useCommandState } from 'cmdk'
import { type ComponentPropsWithRef, useLayoutEffect, useRef, useState } from 'react'

/**
 * cmdk 的输入框，修正两处：结果整批替换时 cmdk 会漏更新 aria-activedescendant，这里按实际选中项读取；
 * 去掉 cmdk-input 标记，换选项时 cmdk 就不再按它自己的 id 找输入框（找不到会把焦点挪到列表上），调用方也能给固定 id。
 */
export function PaletteInput({
  value,
  onValueChange,
  ...props
}: Omit<ComponentPropsWithRef<'input'>, 'value' | 'onChange' | 'ref'> & {
  value: string
  onValueChange: (value: string) => void
  ref: React.RefObject<HTMLInputElement | null>
}) {
  const { ref, ...inputProps } = props
  const rootRef = useRef<HTMLElement | null>(null)
  const [activeId, setActiveId] = useState<string>()
  useCommandState((state) => state.value)

  useLayoutEffect(() => {
    rootRef.current ??= ref.current?.closest<HTMLElement>('[cmdk-root]') ?? null
    setActiveId(rootRef.current?.querySelector('[role="option"][aria-selected="true"]')?.id)
  })

  return (
    <Command.Input asChild value={value} onValueChange={onValueChange}>
      <input {...inputProps} ref={ref} aria-activedescendant={activeId} {...{ 'cmdk-input': undefined }} />
    </Command.Input>
  )
}
