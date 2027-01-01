// One line drawing for each trade, so a template can be found without reading. 24 grid, stroked like components/icons.tsx.
import type { SignupIndustry } from '@platform/core/industries'
import type { ReactNode } from 'react'

const DRAWINGS: Readonly<Record<SignupIndustry, ReactNode>> = {
  lighting: (
    <>
      <path d="M12 2v4" />
      <path d="M5 14a7 7 0 0 1 14 0z" />
      <path d="M10 14a2 2 0 0 0 4 0" />
      <path d="M7 19l-1 2M12 19v3M17 19l1 2" />
    </>
  ),
  small_appliance: (
    <>
      <path d="M7 6h8l2 12a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2z" />
      <path d="M16 9h2a3 3 0 0 1 0 6h-1" />
      <path d="M9 6a2 2 0 0 1 4 0M6 16h11" />
    </>
  ),
  machinery: (
    <>
      <circle cx="12" cy="12" r="3" />
      <circle cx="12" cy="12" r="7" />
      <path d="M12 2v3M12 19v3M2 12h3M19 12h3M5 5l2 2M17 17l2 2M19 5l-2 2M7 17l-2 2" />
    </>
  ),
  building_materials: (
    <>
      <path d="M3 5h18v14H3z" />
      <path d="M3 9.7h18M3 14.3h18M9 5v4.7M15 5v4.7M12 9.7v4.6M6 9.7v4.6M18 9.7v4.6M9 14.3V19M15 14.3V19" />
    </>
  ),
  auto_parts: (
    <>
      <path d="M3 16v-4l2-1 2-5h10l2 5 2 1v4z" />
      <path d="M5 11h14" />
      <circle cx="7.5" cy="17" r="2" />
      <circle cx="16.5" cy="17" r="2" />
    </>
  ),
  electronics: (
    <>
      <rect x="6" y="6" width="12" height="12" rx="1" />
      <path d="M10 10h4v4h-4zM9 3v3M15 3v3M9 18v3M15 18v3M3 9h3M3 15h3M18 9h3M18 15h3" />
    </>
  ),
  packaging: (
    <>
      <path d="M3 8l9-5 9 5v8l-9 5-9-5z" />
      <path d="M3 8l9 5 9-5M12 13v8M7.5 5.5l9 5" />
    </>
  ),
  furniture: (
    <>
      <path d="M5 11V8a3 3 0 0 1 3-3h8a3 3 0 0 1 3 3v3" />
      <path d="M3 11a2 2 0 0 1 4 0v3h10v-3a2 2 0 0 1 4 0v7H3zM5 18v2M19 18v2" />
    </>
  ),
  beauty_personal_care: (
    <>
      <path d="M8 11h8v10H8zM9.5 11V7h5v4" />
      <path d="M9.5 7V5l5-2v4" />
    </>
  ),
  textiles: <path d="M8 3 3 6l2 5 2-1v11h10V10l2 1 2-5-5-3a4 4 0 0 1-8 0z" />,
}

export function IndustryIcon({ industry }: { industry: string }) {
  return (
    <svg
      aria-hidden="true"
      focusable="false"
      viewBox="0 0 24 24"
      width={22}
      height={22}
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
      className="shrink-0"
    >
      {DRAWINGS[industry as SignupIndustry]}
    </svg>
  )
}
