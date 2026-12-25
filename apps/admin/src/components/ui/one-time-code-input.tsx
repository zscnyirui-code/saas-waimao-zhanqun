'use client'

// 6 位一次性验证码输入框（input-otp，MIT）。仍是单个真实 <input>（MWG sms-otp-form）：
// label / name / autocomplete="one-time-code" / 系统自动填充照旧；下方六个格子只是显示。
import { OTPInput } from 'input-otp'
import * as React from 'react'
import { cn } from '@/lib/utils'

const LENGTH = 6

export type OneTimeCodeInputProps = Omit<
  React.ComponentProps<'input'>,
  'children' | 'value' | 'defaultValue' | 'onChange' | 'maxLength' | 'pattern' | 'type'
> & {
  value?: string
  onChange?: (value: string) => void
}

export function OneTimeCodeInput({ value, onChange, className, ref, ...props }: OneTimeCodeInputProps) {
  const [ownValue, setOwnValue] = React.useState('')
  const inputRef = React.useRef<HTMLInputElement>(null)
  React.useImperativeHandle(ref, () => inputRef.current as HTMLInputElement, [])

  // 非受控用法跟原生输入框一样随表单重置清空（React 表单 action 结束后会重置表单）。
  React.useEffect(() => {
    const form = inputRef.current?.form
    if (!form) return
    const clear = () => setOwnValue('')
    form.addEventListener('reset', clear)
    return () => form.removeEventListener('reset', clear)
  }, [])

  const invalid = props['aria-invalid'] === true || props['aria-invalid'] === 'true'

  return (
    <OTPInput
      {...props}
      ref={inputRef}
      type="text"
      inputMode="numeric"
      autoComplete="one-time-code"
      autoCorrect="off"
      autoCapitalize="none"
      spellCheck={false}
      // 真正的输入框铺满整行，触控高度 >=44px
      className="min-h-11"
      maxLength={LENGTH}
      // 邮件、短信里复制出来的 "123 456" / "123-456" 去掉分隔符后整段填入
      pasteTransformer={(text) => text.replace(/\D/g, '')}
      pushPasswordManagerStrategy="none"
      value={value ?? ownValue}
      // 库在聚焦时只选中最后一格：已填满的框（输错之后）再输入、自动填充或脚本整段填入时只会改掉最后一位，改为全选
      onFocus={(event) => {
        if (event.currentTarget.value.length === LENGTH) event.currentTarget.setSelectionRange(0, LENGTH)
        props.onFocus?.(event)
      }}
      onChange={(next) => {
        setOwnValue(next)
        onChange?.(next)
      }}
      containerClassName={cn('flex w-full max-w-72 min-w-0 gap-1.5 has-disabled:opacity-60', className)}
      render={({ slots }) =>
        slots.map((slot, index) => (
          <span
            // biome-ignore lint/suspicious/noArrayIndexKey: 固定 6 格，顺序不变
            key={index}
            aria-hidden="true"
            data-slot="one-time-code-cell"
            className={cn(
              'flex h-11 min-w-0 flex-1 items-center justify-center rounded-[var(--radius-control)] border bg-surface font-mono text-base text-ink transition-colors motion-reduce:transition-none',
              invalid ? 'border-danger' : slot.isActive ? 'border-brand' : 'border-line-strong',
              slot.isActive && 'ring-2 ring-brand',
            )}
          >
            {slot.char}
            {slot.hasFakeCaret ? <span className="h-5 w-px animate-pulse bg-ink motion-reduce:animate-none" /> : null}
          </span>
        ))
      }
    />
  )
}
