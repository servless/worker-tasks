/**
 * 本地代理桥接
 *
 * Cloudflare Workers 的 fetch 不支持 HTTP_PROXY。本地网络不通时，
 * 由本机的小桥接服务（scripts/v2ex-proxy.mjs）经 Clash 转发请求：
 *
 *   Worker → http://127.0.0.1:8788/ → 127.0.0.1:7897 → 目标站点
 *
 * 通过 .dev.vars 里的 PROXY_BRIDGE 开启，线上不配置即直连。
 */

/** 请求超时。直连被墙时连接会一直挂起，不设超时会把签到与域名检测拖死 */
export const FETCH_TIMEOUT_MS = 15000

function timeoutError(): Error {
  return new Error(`请求超时：${FETCH_TIMEOUT_MS / 1000} 秒内没有收到响应`)
}

async function fetchWithTimeout(url: string, init: RequestInit): Promise<Response> {
  try {
    return await fetch(url, { ...init, signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) })
  } catch (e: any) {
    if (e?.name === "TimeoutError" || /aborted due to timeout/i.test(String(e?.message || e))) throw timeoutError()
    throw e
  }
}

export function bridgeUrl(env: any): string {
  return String(env?.PROXY_BRIDGE || "").trim()
}

/** 经桥接服务取页面文本；没配桥接地址就直接 fetch。两条路都有 15 秒超时 */
export async function fetchText(
  url: string,
  headers: Record<string, string>,
  env: any
): Promise<string> {
  const bridge = bridgeUrl(env)
  if (!bridge) {
    const res = await fetchWithTimeout(url, { headers })
    return res.text()
  }
  const res = await fetchWithTimeout(bridge, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ url, headers }),
  })
  const data: any = await res.json().catch(() => ({}))
  if (!res.ok || data.error) throw new Error(data.error || `代理请求失败 HTTP ${res.status}`)
  return String(data.body || "")
}
