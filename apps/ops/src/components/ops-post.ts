// 运营台浏览器端写请求：只有 2xx 算成功（404 / 501 也是失败）。

export interface OpsPostResult {
  readonly ok: boolean
  readonly status: number
  readonly code: string | null
  readonly detailCode: string | null
  /** 批准钱包调账时服务端记下的过账后余额（最小单位）。 */
  readonly balanceAfterMinor: string | null
}

export async function postOpsJson(url: string, body: Readonly<Record<string, unknown>>): Promise<OpsPostResult> {
  try {
    const response = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify(body),
    })
    const payload = (await response.json().catch(() => null)) as { code?: unknown; detailCode?: unknown; balanceAfterMinor?: unknown } | null
    return {
      ok: response.ok,
      status: response.status,
      code: typeof payload?.code === 'string' ? payload.code : null,
      detailCode: typeof payload?.detailCode === 'string' ? payload.detailCode : null,
      balanceAfterMinor: typeof payload?.balanceAfterMinor === 'string' ? payload.balanceAfterMinor : null,
    }
  } catch {
    return { ok: false, status: 0, code: null, detailCode: null, balanceAfterMinor: null }
  }
}
