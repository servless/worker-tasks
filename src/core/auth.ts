import { json } from "./http"
import { safeEqual } from "./crypto"

export interface AuthResult {
  ok: boolean
  res?: Response
}

/** 控制台接口鉴权：X-Admin-Token / Authorization: Bearer / ?token= */
export function requireAdmin(request: Request, env: any): AuthResult {
  const url = new URL(request.url)
  const given =
    request.headers.get("X-Admin-Token") ||
    (request.headers.get("Authorization") || "").replace(/^Bearer\s+/i, "") ||
    url.searchParams.get("token")

  if (!env?.ADMIN_TOKEN) return { ok: false, res: json({ error: "未配置 ADMIN_TOKEN" }, 500) }
  if (!safeEqual(given, env.ADMIN_TOKEN)) return { ok: false, res: json({ error: "登录密码不正确" }, 401) }
  return { ok: true }
}

/** 执行口令：跑签到时用，ADMIN_TOKEN 或 CRON_SECRET 任一即可（定时任务用后者也行） */
export function requireRun(request: Request, env: any): AuthResult {
  const url = new URL(request.url)
  const given =
    request.headers.get("X-Admin-Token") ||
    request.headers.get("X-Cron-Secret") ||
    (request.headers.get("Authorization") || "").replace(/^Bearer\s+/i, "") ||
    url.searchParams.get("token")

  if (!env?.ADMIN_TOKEN && !env?.CRON_SECRET) {
    return { ok: false, res: json({ error: "未配置 ADMIN_TOKEN / CRON_SECRET" }, 500) }
  }
  const allowed =
    (!!env.ADMIN_TOKEN && safeEqual(given, env.ADMIN_TOKEN)) ||
    (!!env.CRON_SECRET && safeEqual(given, env.CRON_SECRET))
  if (!allowed) return { ok: false, res: json({ error: "口令不对" }, 401) }
  return { ok: true }
}

/** 外部调度鉴权：优先 CRON_SECRET，未配置时回落到 ADMIN_TOKEN */
export function requireCron(request: Request, env: any): AuthResult {
  const secret = env?.CRON_SECRET || env?.ADMIN_TOKEN
  const url = new URL(request.url)
  const given = request.headers.get("X-Cron-Secret") || url.searchParams.get("key")

  if (!secret) return { ok: false, res: json({ error: "未配置 CRON_SECRET / ADMIN_TOKEN" }, 500) }
  if (!safeEqual(given, secret)) return { ok: false, res: json({ error: "口令不对" }, 401) }
  return { ok: true }
}
