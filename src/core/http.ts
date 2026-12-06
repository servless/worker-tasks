export function json(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data, null, 2), {
    status,
    headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" },
  })
}

export function htmlResponse(body: string, status = 200): Response {
  return new Response(body, {
    status,
    headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" },
  })
}

export function textResponse(body: string, contentType = "text/plain; charset=utf-8"): Response {
  return new Response(body, {
    headers: { "Content-Type": contentType, "Cache-Control": "no-store" },
  })
}

export async function readBody(request: Request): Promise<any> {
  try {
    return await request.json()
  } catch {
    return {}
  }
}

export interface FetchOptions {
  method?: string
  headers?: Record<string, string>
  body?: unknown
  timeout?: number
}

/** 带超时的 JSON 请求；非 JSON 响应也返回原文，便于调用方诊断。response 是已读完正文的原始响应，可用来读响应头 */
export async function fetchJson(url: string, opts: FetchOptions = {}) {
  const { method = "POST", headers = {}, body, timeout = 20000 } = opts
  // 有请求体才声明类型：浏览器对 GET 本就不带 Content-Type
  const hasBody = !/^(GET|HEAD)$/i.test(method) && body !== undefined
  const ctrl = new AbortController()
  const timer = setTimeout(() => ctrl.abort(), timeout)
  try {
    const res = await fetch(url, {
      method,
      headers: hasBody ? { "Content-Type": "application/json", ...headers } : { ...headers },
      body: !hasBody ? undefined : typeof body === "string" ? body : JSON.stringify(body),
      signal: ctrl.signal,
    })
    const text = await res.text()
    let parsed: any = null
    try {
      parsed = text ? JSON.parse(text) : null
    } catch {
      parsed = null
    }
    return { status: res.status, json: parsed, text, response: res }
  } finally {
    clearTimeout(timer)
  }
}
