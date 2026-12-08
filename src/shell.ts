import Trae from "./platforms/trae"
import WorkBuddy from "./platforms/workbuddy"
import Qoder from "./platforms/qoder"
import Moss from "./platforms/moss"
import Atomgit from "./platforms/atomgit"
import Codearts from "./platforms/codearts"
import Netease from "./platforms/netease"
import { kvFor, rawKV } from "./core/kv"
import { json } from "./core/http"
import { bjIso } from "./core/time"
import { notifyRun } from "./notify/report"
import { runV2exAll } from "./platforms/v2ex/index"
import { runDomainCheck } from "./find/domain"

export { Trae, WorkBuddy, Qoder, Moss, Atomgit, Codearts, Netease }

export function traeEnv(env: any) {
  return {
    TRAE_KV: kvFor(env, "trae:"),
    TRAE_MASTER_KEY: env?.MASTER_KEY,
    ADMIN_TOKEN: env?.ADMIN_TOKEN,
    CRON_SECRET: env?.CRON_SECRET,
  }
}

export function wbEnv(env: any) {
  return {
    WB_KV: kvFor(env, "wb:"),
    WB_MASTER_KEY: env?.MASTER_KEY,
    ADMIN_TOKEN: env?.ADMIN_TOKEN,
    CRON_SECRET: env?.CRON_SECRET,
  }
}

export function qoderEnv(env: any) {
  return {
    QODER_KV: kvFor(env, "qoder:"),
    QODER_MASTER_KEY: env?.MASTER_KEY,
    ADMIN_TOKEN: env?.ADMIN_TOKEN,
    CRON_SECRET: env?.CRON_SECRET,
    QODER_MACHINE_TOKEN: env?.QODER_MACHINE_TOKEN,
    QODER_MACHINE_CODE: env?.QODER_MACHINE_CODE,
    QODER_MACHINE_TYPE: env?.QODER_MACHINE_TYPE,
  }
}

/**
 * MoSS 模块直接用共享 vault，由它自己加 moss: 前缀，所以这里必须传未加前缀的原始 KV：
 * 照 traeEnv 那样先套一层视图，键会变成 moss:moss:…
 */
export function mossEnv(env: any) {
  return {
    data: rawKV(env),
    MASTER_KEY: env?.MASTER_KEY,
    ADMIN_TOKEN: env?.ADMIN_TOKEN,
    CRON_SECRET: env?.CRON_SECRET,
  }
}

/** AtomGit 模块与 MoSS 同理：自己加 atomgit: 前缀，这里传未加前缀的原始 KV；OAuth 应用参数一并透传 */
export function atomgitEnv(env: any) {
  return {
    data: rawKV(env),
    MASTER_KEY: env?.MASTER_KEY,
    ADMIN_TOKEN: env?.ADMIN_TOKEN,
    CRON_SECRET: env?.CRON_SECRET,
    ATOMGIT_OAUTH_CLIENT_ID: env?.ATOMGIT_OAUTH_CLIENT_ID,
    ATOMGIT_OAUTH_CLIENT_SECRET: env?.ATOMGIT_OAUTH_CLIENT_SECRET,
    ATOMGIT_OAUTH_REDIRECT_URI: env?.ATOMGIT_OAUTH_REDIRECT_URI,
    ATOMGIT_OAUTH_SCOPE: env?.ATOMGIT_OAUTH_SCOPE,
  }
}

/** CodeArts 模块与 MoSS 同理：自己加 codearts: 前缀，这里传未加前缀的原始 KV */
export function codeartsEnv(env: any) {
  return {
    data: rawKV(env),
    MASTER_KEY: env?.MASTER_KEY,
    ADMIN_TOKEN: env?.ADMIN_TOKEN,
    CRON_SECRET: env?.CRON_SECRET,
  }
}

/** 网易云音乐模块与 MoSS 同理：自己加 netease: 前缀，这里传未加前缀的原始 KV */
export function neteaseEnv(env: any) {
  return {
    data: rawKV(env),
    MASTER_KEY: env?.MASTER_KEY,
    ADMIN_TOKEN: env?.ADMIN_TOKEN,
    CRON_SECRET: env?.CRON_SECRET,
  }
}

/** 子模块只认 request.url 上的 path，这里按前缀改写后转发 */
export function repath(request: Request, path: string): Request {
  const u = new URL(request.url)
  u.pathname = path || "/"
  return new Request(u.toString(), request)
}

type PlatformModule = { fetch: (request: Request, env: any, ctx: any) => Promise<Response> }

/** 以内部请求驱动某个平台的 /api/run，拿到它的汇总 */
export async function runPlatform(mod: PlatformModule, env: any, origin: string, force: boolean) {
  const target = new URL("/api/run" + (force ? "?force=1" : ""), origin)
  // 执行口令：定时任务与外部调度用 ADMIN_TOKEN 或 CRON_SECRET 都行
  const token = String(env?.ADMIN_TOKEN || env?.CRON_SECRET || "")
  const req = new Request(target.toString(), {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Admin-Token": token },
    body: "{}",
  })
  const res = await mod.fetch(req, env, { waitUntil() {} })
  return res.json().catch(() => ({ error: "HTTP " + res.status }))
}

/**
 * 跑一轮全部任务并发出汇总通知。
 * withDomain=true 时连域名检测一起跑（cron / 外部调度用；界面上的「全部签到」
 * 不跑域名检测，因为那一步要走外网、比较慢，界面上有独立的「立即检测」按钮）。
 */
export async function runAll(env: any, origin: string, force: boolean, withDomain = false) {
  const out: Record<string, any> = {}
  for (const [key, mod, e] of [
    ["trae", Trae, traeEnv(env)],
    ["wb", WorkBuddy, wbEnv(env)],
    ["qoder", Qoder, qoderEnv(env)],
    ["moss", Moss, mossEnv(env)],
    ["atomgit", Atomgit, atomgitEnv(env)],
    ["codearts", Codearts, codeartsEnv(env)],
    ["netease", Netease, neteaseEnv(env)],
  ] as const) {
    try {
      out[key] = await runPlatform(mod as PlatformModule, e, origin, force)
    } catch (err: any) {
      out[key] = { error: err?.message || String(err) }
    }
  }

  // v2ex 签到
  try {
    out.v2ex = await runV2exAll(env, force)
  } catch (err: any) {
    out.v2ex = { error: err?.message || String(err) }
  }

  // 域名可注册状态
  if (withDomain) {
    try {
      out.domain = await runDomainCheck(env)
    } catch (err: any) {
      out.domain = { error: err?.message || String(err) }
    }
  }

  const result: Record<string, any> = { at: bjIso(), ...out }

  // 通知放在最后：失败只记一笔，不能影响签到结果
  try {
    const n: any = await notifyRun(env, result)
    if (n && n.errors) result.notifyError = n.errors
  } catch (err: any) {
    result.notifyError = [String(err?.message || err)]
  }
  return result
}

/** 内部错误统一转 JSON，避免 Worker 直接抛 500 空白响应 */
export function errorResponse(e: any): Response {
  return json({ error: e?.message || String(e) }, 500)
}
