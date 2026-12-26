// Social platform codes as stored, and the names the merchant reads.
const NAMES: Readonly<Record<string, string>> = {
  FACEBOOK: 'Facebook',
  INSTAGRAM: 'Instagram',
  LINKEDIN: 'LinkedIn',
  PINTEREST: 'Pinterest',
  YOUTUBE: 'YouTube',
  TIKTOK: 'TikTok',
  X: 'X',
  THREADS: 'Threads',
}

export const platformName = (code: string) => NAMES[code] ?? code
