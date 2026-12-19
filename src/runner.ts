import { rawKV, kvFor } from "./core/kv"
import { bjIso } from "./core/time"
import { getDomainRecords } from "./find/domain"
import { notifyRun } from "./notify/report"
import { INDEX_KEY, PLATFORMS } from "./vault"

/*
 * 一轮运行的调度。
 *
 * Cloudflare 按单次调用限制子请求数（免费版 50、付费版 1000），不能通过配置调高。
 * 整轮运行因此拆成多次调用：这里只做 KV 读写与任务分发，
 * 带账号凭据去请求平台的那一步交给独立的执行单元（一次调用一个账号或一小批域名）。
 */

export type RunTask =
  | { kind: "account"; platform: string; id: string }
  | { kind: "domains"; names: string[] }

export interface UnitResult {
  results: any[]
  disabled: number
}

export interface RunState {
  at: string
  force: boolean
  withDomain: boolean
  tasks: RunTask[]
  /** 已经跑完的任务数 */
  next: number
  /** 各平台（含 v2ex 与 domain）累计的结果 */
  out: Record<string, UnitResult>
  /** 执行单元整体失败（平台模块不可用）时的原因 */
  errors: Record<string, string>
  done: boolean
  result?: Record<string, any>
  /** 最后一次推进的时刻；用于判定轮次是否停滞 */
  beat?: string
  /** 超过停滞时限仍未推进；续跑恢复推进后清除 */
  stalled?: boolean
}

/** 一次批次调用里最多跑几个执行单元：加上触发下一批的那一个子请求，远低于免费版 50 的上限 */
export const BATCH_SIZE = 8
/** 一个执行单元里最多检测几个域名 */
export const DOMAIN_BATCH = 10
/** 入口等整轮跑完的上限；超时返回已完成的部分，剩余任务在后台继续 */
export const WAIT_MS = 80_000
/** 运行状态在 KV 里保留多久 */
const STATE_TTL = 3600
/** 轮次超过这么久没有推进就视为停滞，可被后续调度续跑 */
export const STALL_MS = 5 * 60_000
const POLL_MS = 2000

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

function kv(env: any) {
  const k = rawKV(env)
  if (!k) throw new Error("未绑定 KV：请给 Worker 添加一个 KV 命名空间，变量名填 data")
  return k
}

const stateKey = (runId: string) => `run:${runId}`

export async function loadState(env: any, runId: string): Promise<RunState | null> {
  const raw = await kv(env).get(stateKey(runId))
  if (!raw) return null
  try {
    return JSON.parse(raw) as RunState
  } catch {
    return null
  }
}

async function saveState(env: any, runId: string, state: RunState) {
  // 用可被 Date.parse 解析的 UTC ISO 串；bjIso 的「 +08:00」后缀解析不出来
  state.beat = new Date().toISOString()
  await kv(env).put(stateKey(runId), JSON.stringify(state), { expirationTtl: STATE_TTL })
}

/** 任务清单：每个账号一个任务，域名按批 */
export async function planTasks(env: any, withDomain: boolean): Promise<RunTask[]> {
  const tasks: RunTask[] = []
  for (const platform of PLATFORMS) {
    const raw = await kvFor(env, `${platform}:`).get(INDEX_KEY)
    let metas: any[] = []
    try {
      const parsed = raw ? JSON.parse(raw) : []
      metas = Array.isArray(parsed) ? parsed : []
    } catch {
      metas = []
    }
    let count = 0
    for (const meta of metas) {
      const id = String(meta?.id ?? "").trim()
      if (!id) continue
      tasks.push({ kind: "account", platform, id })
      count++
    }
    // 没有账号的平台也过一遍：平台模块整体不可用时，汇总里照样能看出来
    if (!count) tasks.push({ kind: "account", platform, id: "" })
  }
  if (withDomain) {
    const names = (await getDomainRecords(env)).map((r) => r.name)
    for (let i = 0; i < names.length; i += DOMAIN_BATCH) {
      tasks.push({ kind: "domains", names: names.slice(i, i + DOMAIN_BATCH) })
    }
  }
  return tasks
}

export async function startRun(
  env: any,
  opts: { force: boolean; withDomain: boolean }
): Promise<{ runId: string; state: RunState }> {
  const tasks = await planTasks(env, opts.withDomain)
  const runId = Date.now().toString(36) + Math.random().toString(36).slice(2, 8)
  const state: RunState = {
    at: bjIso(),
    force: opts.force,
    withDomain: opts.withDomain,
    tasks,
    next: 0,
    out: {},
    errors: {},
    done: false,
  }
  await saveState(env, runId, state)
  return { runId, state }
}

export type UnitExecutor = (
  env: any,
  task: RunTask,
  force: boolean,
  index: number,
  runId: string
) => Promise<UnitResult>

/** 触发下一批：交给下一次调用执行，当前调用不等它跑完；触发失败时返回 dispatched=false，由调用方降级本地推进 */
export type StepDispatcher = (env: any, runId: string, ctx: any) => Promise<{ dispatched: boolean }>

/**
 * 跑一批任务并推进状态；还有任务时触发下一批，全部跑完后发汇总通知。
 * 没有 dispatcher（未配置自绑定）时在当前调用里把剩下的任务全部跑完。
 */
export async function stepRun(
  env: any,
  runId: string,
  execute: UnitExecutor,
  dispatch?: StepDispatcher,
  ctx: any = {}
): Promise<RunState> {
  const state = await loadState(env, runId)
  if (!state) throw new Error("运行状态不存在或已过期")
  if (state.done) return state
  // 状态重新开始推进：清除停滞标记（随下一批第一次落盘一起写回）
  state.stalled = false

  while (state.next < state.tasks.length) {
    const end = Math.min(state.next + BATCH_SIZE, state.tasks.length)
    while (state.next < end) {
      const index = state.next
      const task = state.tasks[index]
      const key = task.kind === "account" ? task.platform : "domain"
      try {
        const r = await execute(env, task, state.force, index, runId)
        const cur = state.out[key] ?? { results: [], disabled: 0 }
        cur.results.push(...(Array.isArray(r?.results) ? r.results : []))
        cur.disabled += Number(r?.disabled || 0)
        state.out[key] = cur
      } catch (e: any) {
        // 执行单元整体失败：该平台记一笔，其余任务照常
        state.errors[key] = String(e?.message || e)
      }
      state.next = index + 1
      // 跑完一个单元就落盘：中途被取消时已完成的进度不丢
      await saveState(env, runId, state)
    }
    if (dispatch && state.next < state.tasks.length) {
      const r = await dispatch(env, runId, ctx)
      if (r?.dispatched) return state
      // 触发失败：不提前返回，降级为在当前调用里继续跑剩余任务
    }
  }

  return finishRun(env, runId, state)
}

async function finishRun(env: any, runId: string, state: RunState): Promise<RunState> {
  const result = buildResult(state)
  try {
    const n: any = await notifyRun(env, result)
    if (n && n.errors) result.notifyError = n.errors
  } catch (e: any) {
    result.notifyError = [String(e?.message || e)]
  }
  state.result = result
  state.done = true
  state.stalled = false
  await saveState(env, runId, state)
  return state
}

/** 入口等待超时且触发失败时调用：把轮次标记为停滞，等待后续调度续跑 */
export async function markStalled(env: any, runId: string): Promise<void> {
  const state = await loadState(env, runId)
  if (!state || state.done) return
  state.stalled = true
  await saveState(env, runId, state)
}

/**
 * 断链自愈：找出长时间没有推进的未完成轮次，标记停滞并逐个续跑。
 * 挂在调度入口（cron、/cron、/api/run-all）上 fire-and-forget 调用，不阻塞本轮。
 */
export async function resumeStalledRun(
  env: any,
  dispatch: StepDispatcher,
  ctx: any = {}
): Promise<string[]> {
  const list = await kv(env).list({ prefix: "run:" })
  const resumed: string[] = []
  for (const key of list.keys) {
    const runId = String(key.name).slice("run:".length)
    if (!runId) continue
    const state = await loadState(env, runId)
    if (!state || state.done) continue
    const beat = Date.parse(state.beat || state.at || "")
    if (Number.isFinite(beat) && Date.now() - beat <= STALL_MS) continue
    state.stalled = true
    await saveState(env, runId, state)
    const r = await dispatch(env, runId, ctx)
    if (r?.dispatched) resumed.push(runId)
  }
  return resumed
}

const COOLING = ["rate", "cooldown", "pending"]

/** 各平台 `/api/run` 的统计口径，合并后按同一口径重算 */
function summary(at: string, u: UnitResult) {
  const results = u.results
  return {
    at,
    accounts: results.length,
    checked: results.filter((r) => r.state === "checked").length,
    already: results.filter((r) => r.state === "already" || r.state === "skipped").length,
    failed: results.filter((r) => r.state === "error" || r.state === "token_dead").length,
    cooling: results.filter((r) => COOLING.includes(r.state)).length,
    results,
    disabled: u.disabled,
  }
}

/** 汇总成 `runAll` 一直返回的结构：通知文本与控制台都按它读 */
export function buildResult(state: RunState): Record<string, any> {
  const result: Record<string, any> = { at: state.at }
  for (const platform of PLATFORMS) {
    const err = state.errors[platform]
    const u = state.out[platform] ?? { results: [], disabled: 0 }
    if (err) result[platform] = { error: err }
    else if (platform === "v2ex") result.v2ex = { results: u.results, disabled: u.disabled }
    else result[platform] = summary(state.at, u)
  }
  if (state.withDomain) {
    const err = state.errors.domain
    const u = state.out.domain ?? { results: [], disabled: 0 }
    result.domain = err ? { error: err } : { results: u.results, disabled: u.disabled }
  }
  return result
}

/** 轮询到整轮跑完或超时；返回最后一次读到的状态 */
export async function waitRun(env: any, runId: string, timeoutMs = WAIT_MS): Promise<RunState> {
  const deadline = Date.now() + timeoutMs
  for (;;) {
    const state = await loadState(env, runId)
    if (!state) throw new Error("运行状态不存在或已过期")
    if (state.done || Date.now() >= deadline) return state
    await sleep(POLL_MS)
  }
}
