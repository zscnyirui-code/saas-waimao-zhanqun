'use client'

// Figma 0:1 节点 2287:316 Upload（default / dragover / uploading / error / done）。
// Wave 1 PR-03：接入 react-dropzone (useDropzone) 管理嵌套拖拽深度与投放生命周期，保留原生 <label> + <input type="file"> 键盘与辅助技术可达性及 lucide-react Upload 图标。
import * as React from 'react'
import { useDropzone } from 'react-dropzone'
import { cn } from '@/lib/utils'

export type UploadDropzoneState = 'default' | 'dragover' | 'uploading' | 'error' | 'done'

export interface UploadDropzoneProps {
  state?: UploadDropzoneState
  title: string
  hint?: string
  progress?: number
  accept?: string
  multiple?: boolean
  disabled?: boolean
  inputLabel?: string
  inputRef?: React.Ref<HTMLInputElement>
  onFilesSelected?: (files: FileList) => void
  className?: string
}

const CONTAINER_CLASS: Record<UploadDropzoneState, string> = {
  default: 'border-line bg-surface hover:border-line-strong hover:bg-surface-hover',
  dragover: 'border-brand bg-brand-soft',
  uploading: 'border-line bg-surface',
  error: 'border-danger bg-danger-soft',
  done: 'border-ok bg-ok-soft',
}

const HINT_CLASS: Record<UploadDropzoneState, string> = {
  default: 'text-ink-muted',
  dragover: 'text-brand',
  uploading: 'text-ink-muted',
  error: 'text-danger',
  done: 'text-ok',
}

function setMergedRef<T>(ref: React.Ref<T> | undefined, value: T | null): void {
  if (!ref) return
  if (typeof ref === 'function') {
    ref(value)
  } else {
    ;(ref as React.MutableRefObject<T | null>).current = value
  }
}

export function UploadDropzone({
  state: controlledState,
  title,
  hint,
  progress,
  accept,
  multiple,
  disabled,
  inputLabel,
  inputRef,
  onFilesSelected,
  className,
}: UploadDropzoneProps) {
  const inputId = React.useId()
  const { getRootProps, isDragActive, rootRef } = useDropzone({
    disabled: Boolean(disabled),
    multiple: multiple !== false,
    noClick: true,
    noKeyboard: true,
    noDragEventsBubbling: false,
    getFilesFromEvent: async (event) => {
      const dt = (event as DragEvent).dataTransfer
      if (dt?.files && dt.files.length > 0) {
        return Array.from({ length: dt.files.length }, (_, idx) => dt.files.item?.(idx)).filter((f): f is File => Boolean(f))
      }
      return []
    },
  })

  const effectiveState: UploadDropzoneState = controlledState ?? (isDragActive ? 'dragover' : 'default')
  const clampedProgress = typeof progress === 'number' ? Math.max(0, Math.min(100, Math.round(progress))) : undefined
  const rootProps = getRootProps({
    onDragOver: (e: React.DragEvent<HTMLLabelElement>) => {
      if (!disabled) e.preventDefault()
    },
    onDrop: (e: React.DragEvent<HTMLLabelElement>) => {
      if (disabled) return
      e.preventDefault()
      if (e.dataTransfer?.files && e.dataTransfer.files.length > 0) {
        onFilesSelected?.(e.dataTransfer.files)
      }
    },
  })

  const handleChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    if (e.target.files && e.target.files.length > 0) {
      onFilesSelected?.(e.target.files)
    }
  }

  const feedbackRole = effectiveState === 'error' ? 'alert' : effectiveState === 'done' || effectiveState === 'uploading' ? 'status' : undefined

  return (
    <label
      {...rootProps}
      ref={(node) => setMergedRef(rootRef as React.Ref<HTMLLabelElement>, node)}
      htmlFor={inputId}
      data-slot="upload-dropzone"
      data-state={effectiveState}
      className={cn(
        'ui-interactive relative flex min-h-[118px] w-full cursor-pointer flex-col items-center justify-center gap-1.5 rounded-[var(--radius-card)] border border-dashed px-6 py-5 text-center has-focus-visible:outline-2 has-focus-visible:outline-offset-2 has-focus-visible:outline-brand',
        CONTAINER_CLASS[effectiveState],
        disabled && 'pointer-events-none opacity-45',
        className,
      )}
    >
      <input
        ref={inputRef}
        id={inputId}
        type="file"
        accept={accept}
        multiple={multiple}
        disabled={disabled}
        aria-label={inputLabel ?? title}
        onChange={handleChange}
        className="sr-only"
      />
      <svg
        aria-hidden="true"
        focusable="false"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.75"
        strokeLinecap="round"
        strokeLinejoin="round"
        className={cn(
          'size-5',
          effectiveState === 'dragover' ? 'text-brand' : effectiveState === 'error' ? 'text-danger' : effectiveState === 'done' ? 'text-ok' : 'text-ink-muted',
        )}
      >
        <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
        <polyline points="17 8 12 3 7 8" />
        <line x1="12" x2="12" y1="3" y2="15" />
      </svg>
      <span className="text-sm font-medium leading-[1.375rem] text-ink">{title}</span>
      {hint ? (
        <span role={feedbackRole} className={cn('text-xs leading-[1.125rem]', HINT_CLASS[effectiveState])}>
          {hint}
        </span>
      ) : null}
      {effectiveState === 'uploading' && clampedProgress !== undefined ? (
        <div
          role="progressbar"
          aria-valuenow={clampedProgress}
          aria-valuemin={0}
          aria-valuemax={100}
          className="mt-1.5 h-1.5 w-full max-w-64 overflow-hidden rounded-full bg-surface-muted"
        >
          <div className="h-full rounded-full bg-brand" style={{ width: `${clampedProgress}%` }} />
        </div>
      ) : null}
    </label>
  )
}
