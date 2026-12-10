import Trae from "./platforms/trae"
import WorkBuddy from "./platforms/workbuddy"
import Qoder from "./platforms/qoder"
import Moss from "./platforms/moss"
import Atomgit from "./platforms/atomgit"
import Codearts from "./platforms/codearts"
import Netease from "./platforms/netease"
import { kvFor, rawKV } from "./core/kv"
import { json } from "./core/http"
import { runV2exAll } from "./platforms/v2ex/index"
import { runDomainCheck } from "./find/domain"
import {
  buildResult,
  startRun,
  stepRun,
  waitRun,
  type RunTask,
  type UnitExecutor,
  type UnitResult,
} from "./runner"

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

type PlatformModule = { fetch: (request: Request, env: any, ctx: any) => Promise<Response | undefined> }

const MODULES: Record<string, [PlatformModule, (env: any) => any]> = {
  trae: [Trae, traeEnv],
  wb: [WorkBuddy, wbEnv],
  qoder: [Qoder, qoderEnv],
  moss: [Moss, mossEnv],
  atomgit: [Atomgit, atomgitEnv],
  codearts: [Codearts, codeartsEnv],
  netease: [Netease, neteaseEnv],
}

/** 执行口令：定时任务与外部调度用 ADMIN_TOKEN 或 CRON_SECRET 都行 */
function runToken(env: any): string {
  return String(env?.ADMIN_TOKEN || env?.CRON_SECRET || "")
}

/** 以内部请求驱动某个平台的 /api/run，拿到它的汇总；带 id 时只跑那一个账号 */
export async function runPlatform(mod: PlatformModule, env: any, origin: string, force: boolean, id = "") {
  const q = new URLSearchParams()
  if (force) q.set("force", "1")
  if (id) q.set("id", id)
  const query = q.toString()
  const target = new URL("/api/run" + (query ? "?" + query : ""), origin)
  const req = new Request(target.toString(), {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Admin-Token": runToken(env) },
    body: "{}",
  })
  const res = await mod.fetch(req, env, { waitUntil() {} })
  if (!res) return { error: "平台没有返回响应" }
  return res.json().catch(() => ({ error: "HTTP " + res.status }))
}

/** 执行一个任务单元：一个账号或一批域名 */
export async function executeUnit(env: any, task: RunTask, force: boolean, origin: string): Promise<UnitResult> {
  if (task.kind === "domains") return await runDomainCheck(env, task.names)
  if (task.platform === "v2ex") return await runV2exAll(env, force, task.id)
  const entry = MODULES[task.platform]
  if (!entry) throw new Error(`未知平台 ${task.platform}`)
  const [mod, envFor] = entry
  const data: any = await runPlatform(mod, envFor(env), origin, force, task.id)
  if (data?.error) throw new Error(String(data.error))
  return {
    results: Array.isArray(data?.results) ? data.results : [],
    disabled: Number(data?.disabled || 0),
  }
}

/** 进程内执行：未配置自绑定时用，行为与拆分前一致 */
export function localExecutor(origin: string): UnitExecutor {
  return (env, task, force) => executeUnit(env, task, force, origin)
}

/** 经自绑定调用执行单元：每次调用是一个独立的 Worker invocation，有独立的子请求配额 */
export function remoteExecutor(origin: string): UnitExecutor {
  return async (env, task, force, index, runId) => {
    const target = new URL(`/internal/run/unit?runId=${encodeURIComponent(runId)}&index=${index}`, origin)
    const res = await env.self.fetch(
      new Request(target.toString(), { method: "POST", headers: { "X-Admin-Token": runToken(env) } })
    )
    const data: any = await res.json().catch(() => ({}))
    if (!res.ok || data?.error) throw new Error(String(data?.error || `HTTP ${res.status}`))
    return data as UnitResult
  }
}

export const hasSelfBinding = (env: any): boolean => !!env?.self?.fetch

/** 触发下一批：交给自绑定后立即返回，不在当前调用里等它跑完 */
export async function dispatchStep(env: any, origin: string, runId: string, ctx: any): Promise<void> {
  const target = new URL(`/internal/run/step?runId=${encodeURIComponent(runId)}`, origin)
  const p = env.self.fetch(
    new Request(target.toString(), { method: "POST", headers: { "X-Admin-Token": runToken(env) } })
  )
  if (ctx?.waitUntil) ctx.waitUntil(p)
  else await p
}

/**
 * 跑一轮全部任务并发出汇总通知。
 * withDomain=true 时连域名检测一起跑（cron / 外部调度用；界面上的「全部签到」
 * 不跑域名检测，因为那一步要走外网、比较慢，界面上有独立的「立即检测」按钮）。
 *
 * 整轮拆成多次调用执行：配置了自绑定时每个账号在自己的调用里跑，
 * 入口只等结果；没配置时在当前调用里跑完（账号多时仍会撞上子请求上限）。
 */
export async function runAll(env: any, origin: string, force: boolean, withDomain = false, ctx: any = {}) {
  const { runId } = await startRun(env, { force, withDomain })
  if (!hasSelfBinding(env)) {
    const state = await stepRun(env, runId, localExecutor(origin))
    return state.result ?? buildResult(state)
  }
  await dispatchStep(env, origin, runId, ctx)
  const state = await waitRun(env, runId)
  if (state.done && state.result) return state.result
  // 等待超时：先返回已完成的部分，剩余任务由后台链跑完并照常发通知
  return { ...buildResult(state), pending: true }
}

/** 内部错误统一转 JSON，避免 Worker 直接抛 500 空白响应 */
export function errorResponse(e: any): Response {
  return json({ error: e?.message || String(e) }, 500)
}
