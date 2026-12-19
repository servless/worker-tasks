import { describe, expect, it, vi } from "vitest"
import {
  BATCH_SIZE,
  buildResult,
  loadState,
  planTasks,
  resumeStalledRun,
  startRun,
  stepRun,
  waitRun,
  type RunTask,
} from "./runner"
import { runAll } from "./shell"

function fakeKV() {
  const store = new Map<string, string>()
  return {
    store,
    async get(k: string) {
      return store.has(k) ? store.get(k)! : null
    },
    async put(k: string, v: string) {
      store.set(k, v)
    },
    async delete(k: string) {
      store.delete(k)
    },
    async list(o: any = {}) {
      const prefix = o.prefix || ""
      return { keys: [...store.keys()].filter((k) => k.startsWith(prefix)).map((name) => ({ name })) }
    },
  }
}

function makeEnv() {
  return { data: fakeKV(), MASTER_KEY: "x", ADMIN_TOKEN: "admin-token", CRON_SECRET: "cron-secret" }
}

/** 往某个平台的账号索引里写几条记录 */
async function seedAccounts(env: any, platform: string, ids: string[]) {
  await env.data.put(
    `${platform}:index:accounts`,
    JSON.stringify(ids.map((id) => ({ id, label: id, createdAt: 1 })))
  )
}

/** 执行单元的桩：按任务返回固定结果 */
function stubExecutor() {
  return vi.fn(async (_env: any, task: RunTask) => {
    if (task.kind === "domains") {
      return { results: task.names.map((name) => ({ name, available: false, preDelete: false })), disabled: 0 }
    }
    return { results: [{ id: task.id, label: task.id, state: "checked" }], disabled: 0 }
  })
}

describe("任务清单", () => {
  it("每个账号一个任务，域名按批", async () => {
    const env = makeEnv()
    await seedAccounts(env, "trae", ["a1", "a2"])
    await seedAccounts(env, "v2ex", ["v1"])
    await env.data.put(
      "domains",
      JSON.stringify(Array.from({ length: 23 }, (_, i) => ({ name: `d${i}.com`, enabled: true })))
    )

    const tasks = await planTasks(env, true)
    expect(tasks.filter((t) => t.kind === "account" && t.platform === "trae")).toEqual([
      { kind: "account", platform: "trae", id: "a1" },
      { kind: "account", platform: "trae", id: "a2" },
    ])
    expect(tasks).toContainEqual({ kind: "account", platform: "v2ex", id: "v1" })
    const domainTasks = tasks.filter((t) => t.kind === "domains") as Extract<RunTask, { kind: "domains" }>[]
    expect(domainTasks.map((t) => t.names.length)).toEqual([10, 10, 3])
  })

  it("不跑域名检测时不生成域名任务", async () => {
    const env = makeEnv()
    await env.data.put("domains", JSON.stringify([{ name: "a.com", enabled: true }]))
    const tasks = await planTasks(env, false)
    expect(tasks.some((t) => t.kind === "domains")).toBe(false)
  })

  it("没有账号的平台也留一个任务：平台整体不可用时汇总里能看出来", async () => {
    const env = makeEnv()
    const tasks = await planTasks(env, false)
    expect(tasks).toContainEqual({ kind: "account", platform: "moss", id: "" })
  })

  it("索引读不出来时按没有账号处理", async () => {
    const env = makeEnv()
    await env.data.put("trae:index:accounts", "{ 不是 JSON")
    const tasks = await planTasks(env, false)
    expect(tasks).toContainEqual({ kind: "account", platform: "trae", id: "" })
  })
})

describe("批次推进", () => {
  it("没有 dispatcher 时在当前调用里跑完全部任务并发通知", async () => {
    const env = makeEnv()
    await seedAccounts(env, "trae", ["a1", "a2"])
    const { runId } = await startRun(env, { force: false, withDomain: false })
    const execute = stubExecutor()

    const state = await stepRun(env, runId, execute)

    expect(state.done).toBe(true)
    expect(execute).toHaveBeenCalledTimes((await loadState(env, runId))!.tasks.length)
    expect(state.result?.trae).toMatchObject({ accounts: 2, checked: 2, already: 0, failed: 0 })
  })

  it("有 dispatcher 时只跑一批，剩下交给下一次调用", async () => {
    const env = makeEnv()
    await seedAccounts(env, "trae", Array.from({ length: BATCH_SIZE + 3 }, (_, i) => `a${i}`))
    const { runId } = await startRun(env, { force: false, withDomain: false })
    const execute = stubExecutor()
    const dispatch = vi.fn(async () => ({ dispatched: true }))

    const state = await stepRun(env, runId, execute, dispatch)

    expect(state.done).toBe(false)
    expect(state.next).toBe(BATCH_SIZE)
    expect(dispatch).toHaveBeenCalledTimes(1)
    expect(execute).toHaveBeenCalledTimes(BATCH_SIZE)
  })

  it("任务失败后继续推进，进度逐个落盘", async () => {
    const env = makeEnv()
    await seedAccounts(env, "trae", ["a1", "a2", "a3"])
    const { runId } = await startRun(env, { force: false, withDomain: false })
    const execute = vi.fn(async (_e: any, task: RunTask) => {
      if (task.kind === "account" && task.id === "a2") throw new Error("中断")
      return { results: [{ id: (task as any).id, label: "x", state: "checked" }], disabled: 0 }
    })

    await stepRun(env, runId, execute)

    const saved = await loadState(env, runId)
    expect(saved?.next).toBe(saved?.tasks.length)
    expect(saved?.out.trae.results).toHaveLength(2)
  })

  it("单个任务失败只记一笔，其余照常", async () => {
    const env = makeEnv()
    await seedAccounts(env, "trae", ["a1", "a2"])
    const { runId } = await startRun(env, { force: false, withDomain: false })
    const execute = vi.fn(async (_e: any, task: RunTask) => {
      if (task.kind === "account" && task.id === "a1") throw new Error("trae down")
      return { results: [{ id: "a2", label: "a2", state: "checked" }], disabled: 0 }
    })

    const state = await stepRun(env, runId, execute)

    expect(state.done).toBe(true)
    expect(state.errors.trae).toBe("trae down")
    expect(state.result?.trae).toEqual({ error: "trae down" })
  })

  it("已经跑完的运行再推进一次直接返回", async () => {
    const env = makeEnv()
    const { runId } = await startRun(env, { force: false, withDomain: false })
    const execute = stubExecutor()
    await stepRun(env, runId, execute)
    const again = await stepRun(env, runId, execute)
    expect(again.done).toBe(true)
    expect(execute).toHaveBeenCalledTimes((await loadState(env, runId))!.tasks.length)
  })

  it("状态不存在时报错", async () => {
    await expect(stepRun(makeEnv(), "nope", stubExecutor())).rejects.toThrow(/运行状态/)
  })

  it("触发下一批失败时降级为本地推进，剩余任务在同一调用内跑完", async () => {
    const env = makeEnv()
    await seedAccounts(env, "trae", Array.from({ length: BATCH_SIZE + 2 }, (_, i) => `a${i}`))
    const { runId } = await startRun(env, { force: false, withDomain: false })
    const execute = stubExecutor()
    const dispatch = vi.fn(async () => ({ dispatched: false }))

    const state = await stepRun(env, runId, execute, dispatch)

    expect(state.done).toBe(true)
    expect(state.next).toBe(state.tasks.length)
    expect(execute).toHaveBeenCalledTimes(state.tasks.length)
  })
})

describe("断链自愈", () => {
  it("resumeStalledRun 只续跑停滞的轮次，恢复推进后清除停滞标记", async () => {
    const env = makeEnv()
    await seedAccounts(env, "trae", ["a1"])
    const stale = await startRun(env, { force: false, withDomain: false })
    const fresh = await startRun(env, { force: false, withDomain: false })
    // 把 stale 的 beat 改成很久以前，模拟链路断开后的停滞状态
    const s = (await loadState(env, stale.runId))!
    s.beat = new Date(Date.now() - 10 * 60_000).toISOString()
    await env.data.put(`run:${stale.runId}`, JSON.stringify(s))

    const dispatch = vi.fn(async () => ({ dispatched: true }))
    const resumed = await resumeStalledRun(env, dispatch)

    expect(resumed).toEqual([stale.runId])
    expect(dispatch).toHaveBeenCalledTimes(1)
    expect((await loadState(env, stale.runId))?.stalled).toBe(true)
    expect((await loadState(env, fresh.runId))?.stalled).toBeUndefined()
    // 续跑重新推进后，停滞标记清除
    await stepRun(env, stale.runId, stubExecutor())
    expect((await loadState(env, stale.runId))?.stalled).toBe(false)
  })
})

describe("runAll 超时路径", () => {
  function selfEnv(handler: () => Response) {
    const env = makeEnv()
    ;(env as any).self = { fetch: async () => handler() }
    return env
  }

  it("链路仍在推进时返回 pending", async () => {
    // 自绑定请求只回 200，不真正执行任务：状态不推进，等 0ms 直接超时
    const env = selfEnv(() => new Response(JSON.stringify({ ok: true, next: 0 }), { status: 200 }))

    const result = await runAll(env, "https://internal.invalid", false, false, {}, 0)

    expect(result.pending).toBe(true)
    expect(result.stalled).toBeUndefined()
  })

  it(
    "触发失败时标记停滞并返回 stalled",
    async () => {
      const env = selfEnv(() => new Response("no", { status: 500 }))
      // 首尾两次触发各重试 3 次、退避共约 3 秒，给足测试超时
      const result = await runAll(env, "https://internal.invalid", false, false, {}, 0)

      expect(result.stalled).toBe(true)
    },
    15_000
  )
})

describe("汇总", () => {
  it("按各平台的口径重算统计，停用数并入", () => {
    const result = buildResult({
      at: "2026-12-11T00:00:00 +08:00",
      force: false,
      withDomain: true,
      tasks: [],
      next: 0,
      done: true,
      errors: {},
      out: {
        trae: {
          results: [
            { state: "checked" },
            { state: "skipped" },
            { state: "error" },
            { state: "token_dead" },
            { state: "rate" },
          ],
          disabled: 2,
        },
        v2ex: { results: [{ state: "already", ok: true }], disabled: 1 },
        domain: { results: [{ name: "a.com", available: true }], disabled: 0 },
      },
    })

    expect(result.trae).toMatchObject({ accounts: 5, checked: 1, already: 1, failed: 2, cooling: 1, disabled: 2 })
    expect(result.v2ex).toEqual({ results: [{ state: "already", ok: true }], disabled: 1 })
    expect(result.domain).toEqual({ results: [{ name: "a.com", available: true }], disabled: 0 })
    // 没有账号的平台仍然出现，计数为零
    expect(result.moss).toMatchObject({ accounts: 0, results: [], disabled: 0 })
  })

  it("不跑域名检测时汇总里没有域名", () => {
    const result = buildResult({
      at: "x",
      force: false,
      withDomain: false,
      tasks: [],
      next: 0,
      done: true,
      errors: {},
      out: {},
    })
    expect(result.domain).toBeUndefined()
  })
})

describe("等待", () => {
  it("跑完立即返回", async () => {
    const env = makeEnv()
    const { runId } = await startRun(env, { force: false, withDomain: false })
    await stepRun(env, runId, stubExecutor())
    const state = await waitRun(env, runId, 1000)
    expect(state.done).toBe(true)
  })

  it("超时返回未完成的状态", async () => {
    const env = makeEnv()
    const { runId } = await startRun(env, { force: false, withDomain: false })
    const state = await waitRun(env, runId, 0)
    expect(state.done).toBe(false)
  })
})
