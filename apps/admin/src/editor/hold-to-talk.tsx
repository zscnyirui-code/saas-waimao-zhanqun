'use client'
// C4-10 语音输入：按住说话，松开结束。识别用浏览器自带的 SpeechRecognition；文字只追加到指令框，绝不自动提交。
import { useEffect, useRef, useState } from 'react'

type Recognition = {
  lang: string
  continuous: boolean
  interimResults: boolean
  onresult: ((e: { resultIndex: number; results: ArrayLike<ArrayLike<{ transcript: string }> & { isFinal: boolean }> }) => void) | null
  onerror: ((e: { error: string }) => void) | null
  onend: (() => void) | null
  start(): void
  stop(): void
  abort(): void
}

const COPY = {
  en: {
    hold: 'Hold to talk',
    listening: 'Listening… release to stop',
    unsupported: 'This browser has no speech recognition. Type the instruction, or use the microphone key on your keyboard.',
    denied: 'Microphone access was refused. Allow the microphone for this site in your browser settings, then hold again.',
    silent: 'No speech was heard. Hold the button, speak, then release.',
    failed: 'Voice input failed. Type the instruction instead.',
  },
  'zh-CN': {
    hold: '按住说话',
    listening: '正在听…松开结束',
    unsupported: '这个浏览器不支持语音识别。请直接打字，或使用键盘上的话筒键。',
    denied: '麦克风权限被拒绝。请在浏览器设置里允许本站使用麦克风，然后再按住。',
    silent: '没有听到声音。按住按钮说话，说完松开。',
    failed: '语音输入失败，请改用打字。',
  },
} as const

export function HoldToTalk({ uiLocale, onText }: { uiLocale: string; onText: (text: string) => void }) {
  const lang = uiLocale === 'zh-CN' ? 'zh-CN' : 'en'
  const copy = COPY[lang]
  const [listening, setListening] = useState(false)
  const [problem, setProblem] = useState<'unsupported' | 'denied' | 'silent' | 'failed' | null>(null)
  const active = useRef<Recognition | null>(null)
  useEffect(() => () => active.current?.abort(), [])

  const start = (): void => {
    if (active.current) return
    const w = window as unknown as { SpeechRecognition?: new () => Recognition; webkitSpeechRecognition?: new () => Recognition }
    const Ctor = w.SpeechRecognition ?? w.webkitSpeechRecognition
    if (!Ctor) {
      setProblem('unsupported')
      return
    }
    const rec = new Ctor()
    rec.lang = lang === 'zh-CN' ? 'zh-CN' : 'en-US'
    rec.continuous = true
    rec.interimResults = false
    rec.onresult = (e) => {
      let heard = ''
      for (let i = e.resultIndex; i < e.results.length; i++) {
        const result = e.results[i]
        if (result?.isFinal) heard += result[0]?.transcript ?? ''
      }
      if (heard.trim()) onText(heard.trim())
    }
    rec.onerror = (e) => {
      if (e.error === 'aborted') return
      setProblem(e.error === 'not-allowed' || e.error === 'service-not-allowed' ? 'denied' : e.error === 'no-speech' ? 'silent' : 'failed')
    }
    rec.onend = () => {
      active.current = null
      setListening(false)
    }
    setProblem(null)
    active.current = rec
    setListening(true)
    rec.start()
  }
  const stop = (): void => active.current?.stop()

  return (
    <>
      <button
        type="button"
        data-hold-to-talk="true"
        aria-pressed={listening}
        className={`ui-interactive inline-flex min-h-11 touch-none select-none items-center justify-center rounded-[var(--radius-control)] border px-4 text-sm font-medium [-webkit-touch-callout:none] ${listening ? 'border-brand bg-brand-soft text-brand' : 'border-line bg-surface hover:bg-surface-hover'}`}
        onPointerDown={(e) => {
          if (e.button !== 0) return
          e.currentTarget.setPointerCapture(e.pointerId)
          start()
        }}
        onPointerUp={stop}
        onPointerCancel={stop}
        onBlur={stop}
        onContextMenu={(e) => e.preventDefault()}
        onKeyDown={(e) => {
          if (e.key !== ' ' && e.key !== 'Enter') return
          e.preventDefault()
          if (!e.repeat) start()
        }}
        onKeyUp={(e) => {
          if (e.key !== ' ' && e.key !== 'Enter') return
          e.preventDefault()
          stop()
        }}
      >
        <span aria-hidden="true" className="me-1.5">
          🎤
        </span>
        {listening ? copy.listening : copy.hold}
      </button>
      {problem ? (
        <p role="alert" className="order-last basis-full text-sm text-danger">
          {copy[problem]}
        </p>
      ) : null}
    </>
  )
}
