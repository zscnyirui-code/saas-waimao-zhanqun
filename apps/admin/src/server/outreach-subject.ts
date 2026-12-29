// The subject of an outreach mail is the merchant's own line. There is no column for it, so it is kept as the first line
// of the first-message draft, under one approval with the body: changing either asks for approval again.

// Only a line of its own is a subject: drafts written in the old one-line field are all body, whatever they start with.
const SUBJECT_LINE = /^\s*(?:subject|主题|主旨)\s*[:：][ \t]*([^\r\n]*)\r?\n/i

export function splitSubject(draft: string | null | undefined): { readonly subject: string; readonly body: string } {
  const text = draft ?? ''
  const line = SUBJECT_LINE.exec(text)
  return line ? { subject: (line[1] ?? '').trim().slice(0, 180), body: text.slice(line[0].length).trim() } : { subject: '', body: text.trim() }
}

export function joinSubject(subject: string, body: string): string {
  const line = subject
    .replace(/[\r\n\t]+/g, ' ')
    .trim()
    .slice(0, 180)
  return line ? `Subject: ${line}\n\n${body.trim()}` : body.trim()
}
