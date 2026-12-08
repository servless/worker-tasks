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

export interface FetchedPage {
  /** 上游的 HTTP 状态码；调用方据此区分正常页面与被拦截、出错的错误页 */
  status: number
  body: string
  /** 上游下发的 Set-Cookie：两步验证等流程要手动续住会话（fetch 没有 Cookie 罐） */
  setCookies?: string[]
  /** 3xx 跳转目标（仅 redirect: "manual" 时有值） */
  location?: string
}

export interface FetchInit {
  method?: string
  /** 表单等 POST 的请求体，直接透传 */
  body?: string
  /** 重定向处理：两步验证的 302 里带新会话 Cookie，需要 manual 后手动跟随 */
  redirect?: "manual" | "follow"
}

/** 取页面并带回 HTTP 状态码；没配桥接地址就直接 fetch。两条路都有 15 秒超时 */
export async function fetchPage(
  url: string,
  headers: Record<string, string>,
  env: any,
  init: FetchInit = {}
): Promise<FetchedPage> {
  const bridge = bridgeUrl(env)
  if (!bridge) {
    const res = await fetchWithTimeout(url, { headers, method: init.method, body: init.body, redirect: init.redirect })
    const setCookies = (res.headers as any).getSetCookie?.() || []
    const location = res.headers.get("location") || undefined
    return {
      status: res.status,
      body: await res.text(),
      ...(setCookies.length ? { setCookies } : {}),
      ...(location ? { location } : {}),
    }
  }
  const res = await fetchWithTimeout(bridge, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ url, headers, method: init.method, body: init.body, redirect: init.redirect }),
  })
  const data: any = await res.json().catch(() => ({}))
  if (!res.ok || data.error) throw new Error(data.error || `代理请求失败 HTTP ${res.status}`)
  // 早期桥接只回 body 不回 status：缺 status 时按成功处理
  const setCookies: string[] = Array.isArray(data.setCookie) ? data.setCookie : []
  return {
    status: data.status === undefined ? 200 : Number(data.status) || 0,
    body: String(data.body || ""),
    ...(setCookies.length ? { setCookies } : {}),
    ...(data.location ? { location: String(data.location) } : {}),
  }
}

/** 只要页面文本的旧入口 */
export async function fetchText(
  url: string,
  headers: Record<string, string>,
  env: any
): Promise<string> {
  return (await fetchPage(url, headers, env)).body
}
