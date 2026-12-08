import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import Netease, { parseCredential, slimCookie } from "./index"
import { b64encode, randomBytes } from "../../core/crypto"
import { vaultFor } from "../../vault"

const MASTER = b64encode(randomBytes(32))
const ADMIN = { "X-Admin-Token": "admin-token", "Content-Type": "application/json" }
const ctx = { waitUntil() {} }
/** 测试用的假 Cookie：结构与真实抓包一致，值全是假的 */
const COOKIE_TEXT = "MUSIC_U=music-u-aaa; __remember_me=true; NMTID=xyz"
const TODAY = "2026-12-08"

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

const envWith = (kv: any) => ({ data: kv, MASTER_KEY: MASTER, ADMIN_TOKEN: "admin-token" })

function res(body: any, status = 200) {
  return new Response(typeof body === "string" ? body : JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  })
}

const get = (path: string) => new Request("http://x" + path, { headers: ADMIN })
const post = (path: string, body: any) =>
  new Request("http://x" + path, { method: "POST", headers: ADMIN, body: JSON.stringify(body) })

const fetchMock = vi.fn()

beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(new Date(`${TODAY}T09:00:00+08:00`))
  fetchMock.mockReset()
  vi.stubGlobal("fetch", fetchMock)
})
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

/** 网易云接口的路由式响应：sign 是签到结果，calendar 是本月日历 */
function mockNetease(sign: any, calendar: any = { code: 200, data: { signStr: "1101" } }) {
  fetchMock.mockImplementation(async (input: any) => {
    const url = String(typeof input === "string" ? input : input.url)
    if (url.includes("sign/calendar")) return res(calendar)
    return res(sign)
  })
}

/** 添加一个账号，返回添加响应的 JSON */
async function addOk(env: any, cookie = COOKIE_TEXT, label?: string, sign: any = { code: 200, data: { sign: true, yunbeiNum: 5 } }) {
  mockNetease(sign)
  const r = await Netease.fetch(post("/api/add", label ? { cookie, label } : { cookie }), env, ctx)
  return { r, j: await r.json() as any }
}

describe("网易云 Cookie 解析", () => {
  it("从整段 Cookie 里只保留 MUSIC_U", () => {
    expect(slimCookie(COOKIE_TEXT)).toBe("MUSIC_U=music-u-aaa")
    expect(parseCredential(COOKIE_TEXT)).toBe("MUSIC_U=music-u-aaa")
  })

  it("兼容多行 Set-Cookie 与带前缀的粘贴", () => {
    const multi = "Set-Cookie: NMTID=xyz\nSet-Cookie: MUSIC_U=music-u-bbb; Path=/"
    expect(parseCredential(multi)).toBe("MUSIC_U=music-u-bbb")
  })

  it("缺 MUSIC_U 时拒绝", () => {
    expect(parseCredential("NMTID=xyz; __remember_me=true")).toBeNull()
    expect(parseCredential("")).toBeNull()
  })
})

describe("网易云账号管理", () => {
  it("添加账号：保存即签到，Cookie 精简后加密存储不回显", async () => {
    const env = envWith(fakeKV())
    const { j } = await addOk(env)
    expect(j.ok).toBe(true)
    expect(j.state).toBe("checked")
    expect(j.msg).toContain("签到成功（+5 云贝）")
    expect(j.text).toBe("+5 云贝")
    expect(j.msg).toContain("本月已签 3 天")

    const raw = [...(env.data as any).store.keys()].find((k) => k.startsWith("netease:acct:"))!
    const stored = (env.data as any).store.get(raw)!
    expect(stored).not.toContain("music-u-aaa")
  })

  it("缺 MUSIC_U 时添加被拒绝", async () => {
    const env = envWith(fakeKV())
    const r = await Netease.fetch(post("/api/add", { cookie: "NMTID=xyz" }), env, ctx)
    const j = await r.json() as any
    expect(r.status).toBe(400)
    expect(j.error).toContain("MUSIC_U")
  })

  it("列表、改名与删除", async () => {
    const env = envWith(fakeKV())
    const { j: added } = await addOk(env, COOKIE_TEXT, "主号")
    expect((await (await Netease.fetch(get("/api/list"), env, ctx)).json() as any).accounts).toHaveLength(1)

    const list = await (await Netease.fetch(get("/api/list"), env, ctx)).json() as any
    expect(list.accounts[0]).toMatchObject({ label: "主号", signedToday: true, enabled: true })

    const id = added.id
    const rr = await Netease.fetch(post("/api/rename", { id, label: "小号" }), env, ctx)
    expect((await rr.json())).toEqual({ ok: true, id, label: "小号" })

    const rd = await Netease.fetch(post("/api/remove", { id }), env, ctx)
    expect((await rd.json())).toEqual({ ok: true, removed: id })
    expect((await (await Netease.fetch(get("/api/list"), env, ctx)).json() as any).accounts).toHaveLength(0)
  })
})

describe("网易云每日签到", () => {
  it("签到成功：记录云贝、累计签到与本月天数", async () => {
    const env = envWith(fakeKV())
    await addOk(env)
    mockNetease({ code: 200, data: { sign: true, yunbeiNum: 7 } }, { code: 200, data: { signStr: "1110000" } })

    // 添加那一轮已把今天签成，这里强制重跑以驱动真实的提交
    const r = await Netease.fetch(post("/api/run?force=1", {}), env, ctx)
    const j = await r.json() as any
    expect(j.checked).toBe(1)
    expect(j.results[0]).toMatchObject({ state: "checked", credit: 7, credits: 7, text: "+7 云贝" })
    expect(j.results[0].msg).toContain("签到成功（+7 云贝）")
    expect(j.results[0].msg).toContain("本月已签 3 天")

    // 累计签到按自然日去重：同一天的强制重跑不再加计
    const acct = (await (await Netease.fetch(get("/api/list"), env, ctx)).json() as any).accounts[0]
    expect(acct.totalSigned).toBe(1)
    // 云贝余额来自签到接口的 yunbeiNum
    expect(acct.yunbei).toBe(7)
  })

  it("今日已签：sign=false 按跳过处理，且不虚计累计签到", async () => {
    const env = envWith(fakeKV())
    // 添加时上游就返回「今日已签」：比如用户在系统之外自己签过了
    await addOk(env, COOKIE_TEXT, undefined, { code: 200, data: { sign: false, yunbeiNum: 0 } })
    mockNetease({ code: 200, data: { sign: false, yunbeiNum: 0 } })

    const r = await Netease.fetch(post("/api/run?force=1", {}), env, ctx)
    const j = await r.json() as any
    expect(j.results[0]).toMatchObject({ state: "skipped" })
    expect(j.results[0].msg).toContain("今日已签到")
    // 上游说「今日已签」时系统没有实际签到动作，累计签到不增加
    const acct = (await (await Netease.fetch(get("/api/list"), env, ctx)).json() as any).accounts[0]
    expect(acct.totalSigned).toBe(0)
  })

  it("登录态失效：code 301 按 Cookie 失效处理", async () => {
    const env = envWith(fakeKV())
    await addOk(env)
    mockNetease({ code: 301, message: "需要登录" })

    const r = await Netease.fetch(post("/api/run?force=1", {}), env, ctx)
    const j = await r.json() as any
    expect(j.results[0]).toMatchObject({ state: "token_dead" })
    expect(j.results[0].msg).toContain("登录状态已失效")
  })

  it("平台返回其它 code 时按失败处理并保留 code", async () => {
    const env = envWith(fakeKV())
    await addOk(env)
    mockNetease({ code: 80000000, message: "活动未开始" })

    const r = await Netease.fetch(post("/api/run?force=1", {}), env, ctx)
    const j = await r.json() as any
    expect(j.results[0]).toMatchObject({ state: "error" })
    expect(j.results[0].msg).toContain("80000000")
  })

  it("当天已签的账号重复运行直接跳过；强制模式会重新提交", async () => {
    const env = envWith(fakeKV())
    await addOk(env)
    mockNetease({ code: 200, data: { sign: true, yunbeiNum: 5 } })

    await Netease.fetch(post("/api/run", {}), env, ctx)
    const r = await Netease.fetch(post("/api/run", {}), env, ctx)
    let j = await r.json() as any
    expect(j.results[0]).toMatchObject({ state: "skipped", msg: "今日已完成" })

    const rf = await Netease.fetch(post("/api/run?force=1", {}), env, ctx)
    j = await rf.json() as any
    expect(j.results[0]).toMatchObject({ state: "checked" })
  })

  it("停用的账号不跑、不请求平台、不出现在结果里", async () => {
    const env = envWith(fakeKV())
    const { j: a } = await addOk(env, COOKIE_TEXT, "启用中")
    const { j: b } = await addOk(env, "MUSIC_U=music-u-bbb", "已停用")
    await vaultFor(env, "netease").setEnabled(b.id, false)
    fetchMock.mockClear()
    mockNetease({ code: 200, data: { sign: true, yunbeiNum: 5 } })

    // 强制模式：启用中的账号会真实提交，停用的账号仍被跳过
    const r = await Netease.fetch(post("/api/run?force=1", {}), env, ctx)
    const j = await r.json() as any
    expect(j.results.map((x: any) => x.label)).toEqual(["启用中"])
    expect(j.disabled).toBe(1)
    // 只有一个账号的一轮：签到 + 日历，共两次上游请求
    expect(fetchMock).toHaveBeenCalledTimes(2)
    expect(a).toBeTruthy()
  })

  it("cron 入口跑完全部账号并返回汇总", async () => {
    const env = envWith(fakeKV())
    await addOk(env)
    mockNetease({ code: 200, data: { sign: true, yunbeiNum: 5 } })

    const r = await Netease.fetch(post("/api/run?force=1", {}), env, ctx)
    const j = await r.json() as any
    expect(j).toMatchObject({ accounts: 1, checked: 1, failed: 0, disabled: 0 })
  })
})
