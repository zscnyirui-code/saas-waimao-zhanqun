/** The kill-switch page posts {scope} to /pause or /resume; the pause route takes {paused, scope} on PUT. */
export async function asPausePut(request: Request, paused: boolean): Promise<Request> {
  const body = (await request.json().catch(() => null)) as Record<string, unknown> | null
  const headers = new Headers(request.headers)
  headers.delete('content-length')
  return new Request(request.url, { method: 'PUT', headers, body: JSON.stringify(body ? { ...body, paused } : null) })
}
