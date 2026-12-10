// /marketing 直接进帖子页（最常用：待确认的帖子）
import { redirect } from 'next/navigation'

export default function MarketingIndex() {
  redirect('/marketing/posts')
}
