import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import Codearts, { parseCredential } from "./index"
import { claim, classifyClaim, creditsOf, digest } from "./client"
import { EP } from "./constants"
import { b64encode, randomBytes } from "../../core/crypto"
import { vaultFor } from "../../vault"
import { outcomeLine } from "../../core/outcome"

const MASTER = b64encode(randomBytes(32))
const ADMIN = { "X-Admin-Token": "admin-token", "Content-Type": "application/json" }
const ctx = { waitUntil() {} }
/** 测试用的假 Cookie：结构与真实抓包一致，值全是假的 */
const COOKIE_TEXT = "cbc-sid=cbc-aaa; SessionID=sess-111; devclouddevuibjtcftk=cftk-999; locale=zh-cn"
const TODAY = "2026-12-06"
const TODAY_KEY = "claim_34_20261206"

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

/** 添加一个账号，返回添加响应的 JSON；platform 是领取接口的响应，overviewResp 是余额接口的响应 */
async function addOk(env: any, cookie = COOKIE_TEXT, label?: string, platform: any = res({ success: true }), overviewResp: any = res({ all_credit_package: { package_credit_remain: 100 } })) {
  fetchMock.mockImplementation(async (input: any) => {
    const url = String(typeof input === "string" ? input : input.url)
    return url.includes("package/overview") ? overviewResp : platform
  })
  const r = await Codearts.fetch(post("/api/add", label ? { cookie, label } : { cookie }), env, ctx)
  return { r, j: await r.json() as any }
}

describe("Cookie 解析", () => {
  it("从整段 Cookie 里解析出会话字段与 cftk", () => {
    const c = parseCredential(COOKIE_TEXT)!
    expect(c.cftk).toBe("cftk-999")
    expect(c.cookie).toContain("cbc-sid=cbc-aaa")
    expect(c.cookie).toContain("SessionID=sess-111")
    expect(c.cookie).toContain("devclouddevuibjtcftk=cftk-999")
  })

  it("支持多行 Set-Cookie 与 Cookie: 前缀", () => {
    const text = "Cookie: _frid=frid-1\nSet-Cookie: cbc-sid=cbc-2; path=/\nSet-Cookie: devclouddevuibjtcftk=cftk-2"
    const c = parseCredential(text)!
    expect(c.cftk).toBe("cftk-2")
    expect(c.cookie).toContain("cbc-sid=cbc-2")
    expect(c.cookie).toContain("_frid=frid-1")
  })

  it("文本里单独提供 cftk 时以单独的为准", () => {
    const c = parseCredential("cbc-sid=cbc-3\ncftk=standalone-3")!
    expect(c.cftk).toBe("standalone-3")
  })

  it("缺少会话字段或 cftk 时拒绝", () => {
    expect(parseCredential("locale=zh-cn; devclouddevuibjtcftk=cftk-x")).toBeNull()
    expect(parseCredential("cbc-sid=cbc-x; SessionID=s-x")).toBeNull()
    expect(parseCredential("  ")).toBeNull()
    expect(parseCredential("not-a-cookie")).toBeNull()
  })
})

describe("领取响应判定", () => {
  const ok = (json: any, status = 200) => ({
    status,
    json,
    text: JSON.stringify(json),
    response: new Response(null, { status }),
  })

  it("HTTP 401/403 归为 Cookie 失效", () => {
    expect(classifyClaim(ok({ message: "unauthorized" }, 401))).toBe("unauthorized")
    expect(classifyClaim(ok({}, 403))).toBe("unauthorized")
  })

  it("2xx 里认识的成功信号归为领取成功", () => {
    expect(classifyClaim(ok({ success: true }))).toBe("claimed")
    expect(classifyClaim(ok({ result: true }))).toBe("claimed")
    expect(classifyClaim(ok({ code: "0", message: "ok" }))).toBe("claimed")
    expect(classifyClaim(ok(true))).toBe("claimed")
  })

  it("2xx 里的已领取提示归为当日已领取，不算失败", () => {
    expect(classifyClaim(ok({ message: "今日已领取" }))).toBe("already")
    expect(classifyClaim(ok({ error_message: "重复领取" }))).toBe("already")
  })

  it("无法识别的结构、非 2xx、非 JSON 一律失败并保留原文摘要", () => {
    expect(classifyClaim(ok({ code: "E999", message: "活动不存在" }))).toBe("failed")
    expect(classifyClaim(ok("not-json", 200))).toBe("failed")
    expect(classifyClaim(ok({}, 500))).toBe("failed")
    expect(classifyClaim(ok(null, 200))).toBe("failed")
  })

  it("真实响应：业务码 40001（尚未到达权益刷新时间）说明当天已签，按已领取处理", () => {
    const r = ok({ code: 40001, message: "尚未到达权益刷新时间，暂时无法领取", data: null })
    expect(classifyClaim(r)).toBe("already")
  })

  it("余额取权益包概览的总剩余积分，形状不对时为 null", () => {
    expect(creditsOf(ok({ all_credit_package: { package_credit_remain: 100.0 } }))).toBe(100)
    expect(creditsOf(ok({ all_credit_package: {} }))).toBeNull()
    expect(creditsOf(ok({}))).toBeNull()
    expect(creditsOf(ok("not-json"))).toBeNull()
  })

  it("失败说明里的原文摘要压缩空白并截断", () => {
    expect(digest({ status: 500, json: null, text: "  活动  不存在  " } as any)).toBe("活动 不存在")
    expect(digest({ status: 500, json: null, text: "x".repeat(300) } as any)).toHaveLength(120)
  })

  it("领取请求带整段 Cookie、cftk 头与按天固定的幂等键", async () => {
    fetchMock.mockResolvedValue(res({ success: true }))
    await claim({ cookie: COOKIE_TEXT, cftk: "cftk-999" }, "20261206")
    const [url, init] = fetchMock.mock.calls[0]
    expect(url).toContain(EP.claim)
    expect(init.headers.cookie).toContain("SessionID=sess-111")
    expect(init.headers.cftk).toBe("cftk-999")
    expect(JSON.parse(init.body)).toEqual({
      campaignId: "34",
      idempotentKey: TODAY_KEY,
      channel: "WEB",
    })
  })
})

describe("添加账号", () => {
  it("粘贴 Cookie 保存并当场领取成功，列表里能看到结果", async () => {
    const kv = fakeKV()
    const env = envWith(kv)
    const { r, j } = await addOk(env)
    expect(r.status).toBe(200)
    expect(j.ok).toBe(true)
    expect(j.state).toBe("checked")
    expect(j.msg).toBe("已领取今日奖励")

    const list = await (await Codearts.fetch(get("/api/list"), env, ctx)).json() as any
    expect(list.count).toBe(1)
    expect(list.accounts[0].signedToday).toBe(true)
    expect(list.accounts[0].lastState).toBe("checked")
    // 余额来自权益包概览接口的总剩余积分
    expect(list.accounts[0].credits).toBe(100)
    // 凭据不下发
    expect(JSON.stringify(list)).not.toContain("sess-111")
    expect(JSON.stringify(list)).not.toContain("cftk-999")
  })

  it("备注留空时用 CodeArts 加 id 后四位，填写时用填写的", async () => {
    const a = await addOk(envWith(fakeKV()))
    expect(a.j.label).toMatch(/^CodeArts-/)
    const b = await addOk(envWith(fakeKV()), COOKIE_TEXT, "我的号")
    expect(b.j.label).toBe("我的号")
  })

  it("保存的记录是密文，不含 Cookie 与 cftk 原文", async () => {
    const kv = fakeKV()
    await addOk(envWith(kv))
    const raw = [...kv.store.values()].filter((v) => v.startsWith("{")).join("")
    expect(raw).not.toContain("sess-111")
    expect(raw).not.toContain("cftk-999")
  })

  it("缺少会话字段或 cftk 时拒绝添加", async () => {
    const env = envWith(fakeKV())
    const r = await Codearts.fetch(post("/api/add", { cookie: "locale=zh-cn" }), env, ctx)
    expect(r.status).toBe(400)
    expect(((await r.json()) as any).error).toContain("会话字段")
    expect(await Codearts.fetch(post("/api/add", { cookie: "" }), env, ctx)).toBeTruthy()
  })

  it("添加后领取失败时账号仍然添加成功，状态与原因带回去", async () => {
    const env = envWith(fakeKV())
    const { j } = await addOk(env, COOKIE_TEXT, undefined, res("平台开小差了", 500))
    expect(j.ok).toBe(true)
    expect(j.state).toBe("error")
    expect(j.msg).toContain("领取失败")
    expect(j.msg).toContain("平台开小差了")
  })

  it("添加后 Cookie 失效时标记为 Cookie 失效并提示重新粘贴", async () => {
    const env = envWith(fakeKV())
    const { j } = await addOk(env, COOKIE_TEXT, undefined, res({ message: "login required" }, 401))
    expect(j.ok).toBe(true)
    expect(j.state).toBe("token_dead")
    expect(j.msg).toContain("Cookie 已失效")
  })
})

describe("每日领取的时序", () => {
  it("当天已领取的账号在非强制运行时跳过，不重复请求", async () => {
    const env = envWith(fakeKV())
    await addOk(env)
    fetchMock.mockClear()

    fetchMock.mockResolvedValue(res({ success: true }))
    const r = await Codearts.fetch(post("/api/run", {}), env, ctx)
    const j = await r.json() as any
    expect(j.checked).toBe(0)
    expect(j.already).toBe(1)
    // 结果里带上已记下的余额：通知里已签的账号也写余额
    expect(j.results[0]).toMatchObject({ msg: "今日已完成", credits: 100 })
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it("通知用的余额字段：领取成功与当天已领取都带上；平台不返回每次领到多少，所以没有到账数", async () => {
    const env = envWith(fakeKV())
    const { j: added } = await addOk(env)
    expect(added).toMatchObject({ ok: true, state: "checked", credits: 100 })
    expect(added.credit).toBeUndefined()
    fetchMock.mockClear()

    // 余额接口这次拿不到合法数字：沿用上次记下的
    fetchMock.mockImplementation(async (input: any) =>
      String(typeof input === "string" ? input : input.url).includes("package/overview") ? res({ all_credit_package: {} }) : res({ message: "今日已领取" })
    )
    const j = await (await Codearts.fetch(post("/api/run?force=1", {}), env, ctx)).json() as any
    expect(j.results[0]).toMatchObject({ state: "skipped", msg: "今日已领取", credits: 100 })
    expect(outcomeLine(j.results[0])).toBe("已签 · 余额 100")
    expect(outcomeLine(added)).toBe("已领取 · 余额 100")
  })

  it("强制运行用同一个按天幂等键再次请求，平台答复为准", async () => {
    const env = envWith(fakeKV())
    await addOk(env)
    fetchMock.mockClear()
    fetchMock.mockResolvedValue(res({ success: true }))

    const j = await (await Codearts.fetch(post("/api/run?force=1", {}), env, ctx)).json() as any
    expect(j.checked).toBe(1)
    const body = JSON.parse(fetchMock.mock.calls[0][1].body)
    expect(body.idempotentKey).toBe(TODAY_KEY)
  })

  it("当天平台提示已领取时记为今日已完成", async () => {
    const env = envWith(fakeKV())
    await addOk(env)
    fetchMock.mockClear()
    fetchMock.mockResolvedValue(res({ message: "今日已领取" }))
    const j = await (await Codearts.fetch(post("/api/run?force=1", {}), env, ctx)).json() as any
    expect(j.results[0].state).toBe("skipped")
    expect(j.results[0].msg).toBe("今日已领取")
  })

  it("北京时间跨过零点后以新一天的幂等键重新领取", async () => {
    const env = envWith(fakeKV())
    await addOk(env)
    fetchMock.mockClear()
    vi.setSystemTime(new Date("2026-12-07T09:00:00+08:00"))
    fetchMock.mockResolvedValue(res({ success: true }))

    const j = await (await Codearts.fetch(post("/api/run", {}), env, ctx)).json() as any
    expect(j.checked).toBe(1)
    const body = JSON.parse(fetchMock.mock.calls[0][1].body)
    expect(body.idempotentKey).toBe("claim_34_20261207")
  })

  it("累计签到：领取成功或已签各计一次，同日不重复", async () => {
    const env = envWith(fakeKV())
    await addOk(env) // 领取成功 → 计 1
    await Codearts.fetch(post("/api/run?force=1", {}), env, ctx) // 同日强制重跑 → 不再加

    fetchMock.mockResolvedValue(res({ message: "今日已领取" }))
    await Codearts.fetch(post("/api/run?force=1", {}), env, ctx) // 平台提示已领取 → 也不再加

    const list = await (await Codearts.fetch(get("/api/list"), env, ctx)).json() as any
    expect(list.accounts[0].totalSigned).toBe(1)
  })

  it("429 与超时记为本轮失败，不影响账号的已保存数据", async () => {
    const env = envWith(fakeKV())
    await addOk(env)
    fetchMock.mockClear()
    fetchMock.mockResolvedValue(res({}, 429))
    const j = await (await Codearts.fetch(post("/api/run?force=1", {}), env, ctx)).json() as any
    expect(j.failed).toBe(1)
    expect(j.results[0].state).toBe("error")

    fetchMock.mockRejectedValue(Object.assign(new Error("aborted due to timeout"), { name: "AbortError" }))
    const j2 = await (await Codearts.fetch(post("/api/run?force=1", {}), env, ctx)).json() as any
    expect(j2.results[0].state).toBe("error")
    expect(j2.results[0].msg).toContain("超时")
  })
})

describe("账号管理", () => {
  it("改名、删除与不存在时的状态码", async () => {
    const env = envWith(fakeKV())
    const { j } = await addOk(env)

    const ren = await (await Codearts.fetch(post("/api/rename", { id: j.id, label: "云端主号" }), env, ctx)).json() as any
    expect(ren.ok).toBe(true)
    const list = await (await Codearts.fetch(get("/api/list"), env, ctx)).json() as any
    expect(list.accounts[0].label).toBe("云端主号")

    const del = await (await Codearts.fetch(post("/api/remove", { id: j.id }), env, ctx)).json() as any
    expect(del.ok).toBe(true)
    expect(((await (await Codearts.fetch(get("/api/list"), env, ctx)).json()) as any).count).toBe(0)
    expect((await Codearts.fetch(post("/api/remove", { id: j.id }), env, ctx)).status).toBe(404)
    expect((await Codearts.fetch(post("/api/rename", { id: j.id, label: "x" }), env, ctx)).status).toBe(404)
  })

  it("停用的账号不参与运行，结果里也不出现", async () => {
    const env = envWith(fakeKV())
    const { j } = await addOk(env)
    await vaultFor(env, "codearts").setEnabled(j.id, false)
    fetchMock.mockClear()

    const out = await (await Codearts.fetch(post("/api/run", {}), env, ctx)).json() as any
    expect(out.accounts).toBe(0)
    expect(out.disabled).toBe(1)
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it("刷新列表时，当天已签的启用账号会重新查余额，一分钟内不重复查，失败保持原值", async () => {
    const env = envWith(fakeKV())
    await addOk(env) // 添加那一轮已经查过余额（creditsAt 刚记下）
    fetchMock.mockClear()

    // 一分钟内再拉列表：不重复查
    await Codearts.fetch(get("/api/list"), env, ctx)
    expect(fetchMock).not.toHaveBeenCalled()

    // 超过一分钟：再查，余额更新为平台最新值
    vi.setSystemTime(new Date(`${TODAY}T09:02:00+08:00`))
    fetchMock.mockResolvedValueOnce(res({ all_credit_package: { package_credit_remain: 77 } }))
    const list = await (await Codearts.fetch(get("/api/list"), env, ctx)).json() as any
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(list.accounts[0].credits).toBe(77)

    // 查询失败：余额保持上一次的值
    vi.setSystemTime(new Date(`${TODAY}T09:04:00+08:00`))
    fetchMock.mockResolvedValueOnce(res("平台开小差了", 500))
    const again = await (await Codearts.fetch(get("/api/list"), env, ctx)).json() as any
    expect(again.accounts[0].credits).toBe(77)
  })

  it("未签与停用的账号拉列表时不查余额", async () => {
    const env = envWith(fakeKV())
    const { j } = await addOk(env)
    const v = vaultFor(env, "codearts")
    const a = await v.get(j.id)
    a!.lastOkDate = "" // 改成今天还没签
    await v.put(a!)
    fetchMock.mockClear()

    await Codearts.fetch(get("/api/list"), env, ctx)
    expect(fetchMock).not.toHaveBeenCalled()

    await v.setEnabled(j.id, false)
    vi.setSystemTime(new Date(`${TODAY}T09:05:00+08:00`))
    await Codearts.fetch(get("/api/list"), env, ctx)
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it("运行汇总按状态计数，未配置管理口令时列表拒绝", async () => {
    const kv = fakeKV()
    const env = envWith(kv)
    await addOk(env)
    fetchMock.mockClear()
    fetchMock.mockResolvedValue(res({ success: true }))

    // 添加那一轮已经领取过，强制运行才会计入 checked；领取后还会查一次余额
    const out = await (await Codearts.fetch(post("/api/run?force=1", {}), env, ctx)).json() as any
    expect(out).toMatchObject({ accounts: 1, checked: 1, already: 0, failed: 0, disabled: 0 })
    expect(fetchMock).toHaveBeenCalledTimes(2)

    const noToken = { data: kv, MASTER_KEY: MASTER }
    const r = await Codearts.fetch(get("/api/list"), noToken, ctx)
    expect(r.status).toBe(500) // 未配置管理口令时返回 500 与明确错误
  })
})
