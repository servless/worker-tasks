import { afterEach, describe, expect, it, vi } from "vitest"
import Moss, { parseCredential } from "./index"
import { COOKIE, EP } from "./constants"
import { b64encode, randomBytes } from "../../core/crypto"
import { bjDay } from "../../core/time"
import { mossEnv } from "../../shell"
import { vaultFor } from "../../vault"
import { outcomeLine } from "../../core/outcome"
import { formatReport } from "../../notify/report"

const AT = "header.payload.sig-access"
const RT = "acct.rt-secret"
const AT2 = "header.payload.sig-access-2"
const ADMIN = { "X-Admin-Token": "admin-token", "Content-Type": "application/json" }
const ctx = { waitUntil() {} }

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
  return {
    data: fakeKV(),
    MASTER_KEY: b64encode(randomBytes(32)),
    ADMIN_TOKEN: "admin-token",
    CRON_SECRET: "cron-secret",
  }
}

type Route = { status?: number; body?: unknown; headers?: HeadersInit; text?: string; throw?: unknown }

function mockPlatform(handler: (url: URL, init: any) => Route | null) {
  const fn = vi.fn(async (input: any, init: any = {}) => {
    const url = new URL(typeof input === "string" ? input : input.url)
    const r = handler(url, init)
    if (r?.throw) throw r.throw
    if (!r) return new Response("{}", { status: 404, headers: { "Content-Type": "application/json" } })
    if (r.text !== undefined) return new Response(r.text, { status: r.status ?? 200, headers: r.headers })
    const body = typeof r.body === "string" ? r.body : JSON.stringify(r.body ?? {})
    return new Response(body, { status: r.status ?? 200, headers: r.headers ?? { "Content-Type": "application/json" } })
  })
  vi.stubGlobal("fetch", fn)
  return fn
}

const envelope = (data: unknown) => ({ status: 200, body: { code: 0, message: "ok", data } })
const okWallet = (credit = 5000) => envelope({ total_credit: credit, display_total_remaining_credit: (credit / 100).toFixed(2) })
const okProfile = (username = "jetsung.8") => envelope({ user_id: "5593001", username, has_password: true })
/** 钱包里带「每日登录奖励」这个来源：gain 是它当前的剩余积分，也就是当天签到得到的 */
const walletWithDaily = (credit: number, gain = credit) =>
  envelope({
    total_credit: credit,
    display_total_remaining_credit: (credit / 100).toFixed(2),
    credit_type_balances: [
      {
        credit_type: "bonus",
        credit_type_desc: "赠送积分",
        remaining_credit: credit,
        display_remaining_credit: (credit / 100).toFixed(2),
        grant_sources: [
          {
            grant_source: "log_in_daily_0811",
            grant_source_desc: "每日登录奖励",
            remaining_credit: gain,
            display_remaining_credit: (gain / 100).toFixed(2),
          },
        ],
      },
    ],
  })
/** 2026-12-06 实测的钱包响应（照原样） */
const REAL_WALLET = envelope({
  balance_credit: 5000,
  free_credit: 0,
  total_credit: 5000,
  display_total_remaining_credit: "50.00",
  frozen_points: 0,
  display_frozen_credits: "0.00",
  account_remaining_points: 5000,
  display_account_remaining_credits: "50.00",
  credit_type_balances: [
    {
      credit_type: "bonus",
      credit_type_desc: "赠送积分",
      remaining_credit: 5000,
      display_remaining_credit: "50.00",
      grant_sources: [
        {
          grant_source: "log_in_daily_0811",
          grant_source_desc: "每日登录奖励",
          remaining_credit: 5000,
          display_remaining_credit: "50.00",
        },
      ],
    },
  ],
  lots: [
    {
      credit_id: 0,
      credit_type: "bonus",
      credit_type_desc: "赠送积分",
      grant_source: "log_in_daily_0811",
      grant_source_desc: "每日登录奖励",
      remaining_credit: 5000,
      display_remaining_credit: "50.00",
      expire_at: null,
      credit_lot_details: null,
    },
  ],
})
const unauthorized = (): Route => ({
  status: 401,
  body: { code: 900501001, error_code: "login_required", message: "请先登录", data: {} },
})
const aborted = (): Route => ({ throw: new DOMException("This operation was aborted", "AbortError") })
const cookieOf = (init: any) => String(new Headers(init.headers).get("cookie") || "")

function call(env: any, path: string, init: RequestInit = {}) {
  return Moss.fetch(new Request("http://x" + path, init), mossEnv(env), ctx)
}
const get = (env: any, path: string, headers: any = ADMIN) => call(env, path, { headers })
const post = (env: any, path: string, body: unknown, headers: any = ADMIN) =>
  call(env, path, { method: "POST", headers, body: JSON.stringify(body) })

async function run(env: any, query = "") {
  const res = await post(env, "/api/run" + query, {})
  expect(res.status).toBe(200)
  return (await res.json()) as any
}

const body = async (res: Response) => (await res.json()) as any

async function seed(env = makeEnv(), extra: Record<string, any> = {}, id = "m1", label = "主号") {
  const v = vaultFor(mossEnv(env), "moss")
  await v.put({
    id,
    label,
    createdAt: 1,
    userId: "u1",
    accessToken: AT,
    refreshToken: RT,
    lastState: "new",
    lastMsg: "",
    lastRun: 0,
    lastOkDate: "",
    credits: null,
    totalSigned: 0,
    cooldownUntil: 0,
    ...extra,
  })
  const metas = await v.list()
  metas.push({ id, label, createdAt: 1 })
  await v.saveIndex(metas)
  return env
}

const saved = async (env: any, id = "m1") => (await vaultFor(mossEnv(env), "moss").get(id)) as any

afterEach(() => vi.unstubAllGlobals())

describe("MoSS Cookie 解析", () => {
  it("整段 Cookie：取访问令牌与刷新令牌，统计类 cookie 丢弃", () => {
    const text =
      `moss_studio_prod_session_scope=v1; _ga=GA1.1.1; acw_tc=abc; access_token=${AT}; ` +
      `refresh_token=${RT}; moss_studio_prod_access_token=${AT}; moss_studio_prod_refresh_token=${RT}`
    expect(parseCredential(text)).toEqual({ accessToken: AT, refreshToken: RT })
  })

  it("带 Cookie: 前缀", () => {
    expect(parseCredential(`Cookie: access_token=${AT}; refresh_token=${RT}`)).toEqual({ accessToken: AT, refreshToken: RT })
  })

  it("多行 Set-Cookie", () => {
    const text = [
      `access_token=${AT}; Path=/; Max-Age=1209600; HttpOnly; Secure; SameSite=Lax`,
      `refresh_token=${RT}; Path=/; Max-Age=1814400; HttpOnly; Secure; SameSite=Lax`,
    ].join("\n")
    expect(parseCredential(text)).toEqual({ accessToken: AT, refreshToken: RT })
  })

  it("单个访问令牌值", () => {
    expect(parseCredential(`  ${AT}  `)).toEqual({ accessToken: AT, refreshToken: "" })
  })

  it("只有跨子域共享的 cookie 名也能取到", () => {
    expect(parseCredential(`moss_studio_prod_access_token=${AT}; moss_studio_prod_refresh_token=${RT}`)).toEqual({
      accessToken: AT,
      refreshToken: RT,
    })
  })

  it("没有访问令牌时返回 null", () => {
    expect(parseCredential("")).toBeNull()
    expect(parseCredential("   ")).toBeNull()
    expect(parseCredential("_ga=1; acw_tc=abc")).toBeNull()
    expect(parseCredential(`refresh_token=${RT}`)).toBeNull()
  })
})

describe("MoSS 添加账号", () => {
  const cookie = `moss_studio_prod_session_scope=v1; _ga=GA1.1; access_token=${AT}; refresh_token=${RT}`

  it("保存即签到：备注取 profile 接口的用户名，余额当场更新", async () => {
    const fn = mockPlatform((url) => {
      if (url.pathname === EP.profile) return okProfile("接口里的用户名")
      if (url.pathname === EP.wallet) return okWallet(5000)
      return null
    })
    const env = makeEnv()

    // 不传 label，等同于在页面上把备注留空
    const res = await post(env, "/api/add", { cookie })
    expect(res.status).toBe(200)
    expect(await res.json()).toMatchObject({ ok: true, label: "接口里的用户名", state: "checked", msg: "余额 50" })

    // 用户名取自校验登录态的那一次 profile 请求（默认备注不多发请求），随后是保存后的即时签到
    expect(EP.profile).toBe("/api/v1/user/profile")
    expect(fn.mock.calls.map((c) => new URL(c[0]).pathname)).toEqual([EP.profile, EP.wallet])

    // 校验请求走 cookie 而不是 Authorization；GET 不带 Content-Type
    const init = fn.mock.calls[0][1]
    expect(new Headers(init.headers).get("cookie")).toContain(`access_token=${AT}`)
    expect(new Headers(init.headers).get("cookie")).toContain(`refresh_token=${RT}`)
    expect(new Headers(init.headers).get("authorization")).toBeNull()
    expect(new Headers(init.headers).get("content-type")).toBeNull()

    // 列表当场就是已签，不用再点签到或等定时任务
    const list: any = await (await get(env, "/api/list")).json()
    expect(list.accounts).toHaveLength(1)
    expect(list.accounts[0]).toMatchObject({
      label: "接口里的用户名",
      hasRefresh: true,
      signedToday: true,
      ranToday: true,
      credits: 50,
      totalSigned: 1,
    })

    // 保存时已经签过，当天再跑直接跳过
    expect((await run(env)).results[0]).toMatchObject({ state: "skipped", msg: "今日已完成" })
  })

  it("同一个平台账号重新添加：令牌落回原记录，备注、停用状态与累计签到都保留", async () => {
    const fn = mockPlatform((url) => {
      if (url.pathname === EP.profile) return okProfile()
      if (url.pathname === EP.wallet) return okWallet(5000)
      return null
    })
    const env = await seed(makeEnv(), { userId: "5593001", label: "我的备注", totalSigned: 7 }, "old1", "我的备注")
    await vaultFor(mossEnv(env), "moss").setEnabled("old1", false)

    const added: any = await body(await post(env, "/api/add", { cookie: `access_token=${AT2}; refresh_token=rt-new` }))
    expect(added).toMatchObject({ ok: true, updated: true, id: "old1", label: "我的备注" })
    // 仍然只有一个账号；备注、停用状态与累计签到都是原来的
    const list: any = await body(await get(env, "/api/list"))
    expect(list.accounts.map((a: any) => a.id)).toEqual(["old1"])
    expect(await saved(env, "old1")).toMatchObject({
      label: "我的备注",
      enabled: false,
      totalSigned: 7,
      accessToken: AT2,
      refreshToken: "rt-new",
    })
    // 停用的账号不用它的凭据访问平台：只校验了登录态，没有签到
    expect(fn.mock.calls.map((c) => new URL(c[0]).pathname)).toEqual([EP.profile])
    expect(added.state).not.toBe("checked")
  })

  it("重新添加时填了备注才改备注，索引跟着更新；失效的状态回到「尚未运行」", async () => {
    mockPlatform((url) => {
      if (url.pathname === EP.profile) return okProfile()
      if (url.pathname === EP.wallet) return okWallet(5000)
      return null
    })
    const env = await seed(
      makeEnv(),
      { userId: "5593001", label: "旧备注", lastState: "token_dead", lastMsg: "访问令牌已失效", totalSigned: 2 },
      "old1",
      "旧备注"
    )

    const added: any = await body(await post(env, "/api/add", { cookie, label: "新备注" }))
    expect(added).toMatchObject({ ok: true, updated: true, id: "old1", label: "新备注", state: "checked", credits: 50 })
    // 历史的 2 次累计还在，当场的那一次签到照常加上
    expect(await saved(env, "old1")).toMatchObject({ label: "新备注", totalSigned: 3, accessToken: AT, refreshToken: RT })
    expect((await saved(env, "old1")).lastState).toBe("checked")
    const metas = await vaultFor(mossEnv(env), "moss").list()
    expect(metas.map((m) => [m.id, m.label])).toEqual([["old1", "新备注"]])
  })

  it("不是同一个平台账号就各自新建；老记录没有上游账号标识的也不当成同一个", async () => {
    const fn = mockPlatform((url) => {
      if (url.pathname === EP.profile) return okProfile()
      if (url.pathname === EP.wallet) return okWallet(5000)
      return null
    })
    // 老记录：这个功能上线前添加的，没有 userId 字段
    const env = await seed(makeEnv(), { userId: undefined }, "old0", "老记录")

    const added: any = await body(await post(env, "/api/add", { cookie }))
    expect(added).toMatchObject({ ok: true, updated: false })
    expect(added.id).not.toBe("old0")
    const list: any = await body(await get(env, "/api/list"))
    expect(list.accounts.map((a: any) => [a.id, a.label])).toEqual([["old0", "老记录"], [added.id, "jetsung.8"]])
    expect(fn.mock.calls.map((c) => new URL(c[0]).pathname)).toEqual([EP.profile, EP.wallet])
  })

  it("保存后签到失败不影响账号保存，并把原因带回去", async () => {
    mockPlatform((url) => {
      if (url.pathname === EP.profile) return okProfile()
      if (url.pathname === EP.wallet) return { status: 500, body: {} }
      return null
    })
    const env = makeEnv()
    const added: any = await (await post(env, "/api/add", { cookie, label: "主号" })).json()
    expect(added).toMatchObject({ ok: true, label: "主号", state: "error" })
    expect(added.msg).toContain("HTTP 500")
    expect((await body(await get(env, "/api/list"))).accounts[0]).toMatchObject({ label: "主号", signedToday: false, lastState: "error" })

    // 限流同理：账号在，状态是冷却
    mockPlatform((url) => {
      if (url.pathname === EP.profile) return okProfile()
      if (url.pathname === EP.wallet) {
        return { status: 429, body: { code: 1000004, error_code: "too-many-attempts", message: "请求过于频繁" } }
      }
      return null
    })
    const other = makeEnv()
    const limited: any = await (await post(other, "/api/add", { cookie })).json()
    expect(limited).toMatchObject({ ok: true, state: "rate" })
    expect((await body(await get(other, "/api/list"))).accounts[0].cooldownUntil).toBeGreaterThan(Date.now())
  })

  it("自定义备注优先于平台用户名", async () => {
    mockPlatform((url) => (url.pathname === EP.profile ? okProfile() : null))
    const env = makeEnv()
    const added: any = await (await post(env, "/api/add", { cookie, label: "主号" })).json()
    expect(added.label).toBe("主号")
  })

  it("备注只有空白字符时同样取平台用户名", async () => {
    mockPlatform((url) => (url.pathname === EP.profile ? okProfile("接口里的用户名") : null))
    const env = makeEnv()
    const added: any = await (await post(env, "/api/add", { cookie, label: "   " })).json()
    expect(added.label).toBe("接口里的用户名")
  })

  it("平台没有返回用户名时，用「MoSS-」加平台账号 id 的后四位", async () => {
    mockPlatform((url) => (url.pathname === EP.profile ? envelope({ user_id: "5593012937333125196", username: null }) : null))
    const env = makeEnv()
    const added: any = await (await post(env, "/api/add", { cookie })).json()
    expect(added.label).toBe("MoSS-5196")
  })

  it("只粘贴访问令牌也能入库，并标明没有刷新令牌", async () => {
    mockPlatform((url) => {
      if (url.pathname === EP.profile) return okProfile()
      if (url.pathname === EP.wallet) return okWallet()
      return null
    })
    const env = makeEnv()
    const added: any = await (await post(env, "/api/add", { cookie: AT, label: "主号" })).json()
    expect(added).toMatchObject({ ok: true, state: "checked" })

    const list: any = await (await get(env, "/api/list")).json()
    expect(list.accounts[0].hasRefresh).toBe(false)
    expect((await saved(env, list.accounts[0].id)).refreshToken).toBe("")
  })

  it("令牌已失效时拒绝添加且不保存", async () => {
    mockPlatform(() => unauthorized())
    const env = makeEnv()
    const res = await post(env, "/api/add", { cookie: `access_token=${AT}` })
    expect(res.status).toBe(400)
    expect((await body(res)).error).toContain("已失效")
    expect((await body(await get(env, "/api/list"))).accounts).toEqual([])
  })

  it("平台返回 5xx 时拒绝添加并提示稍后重试", async () => {
    mockPlatform(() => ({ status: 503, body: { code: 5000001, error_code: "system", message: "服务暂不可用" } }))
    const env = makeEnv()
    const res = await post(env, "/api/add", { cookie })
    expect(res.status).toBe(502)
    expect((await body(res)).error).toContain("暂时无法访问")
    expect((await body(await get(env, "/api/list"))).accounts).toEqual([])
  })

  it("校验请求超时时拒绝添加并提示稍后重试", async () => {
    mockPlatform(() => aborted())
    const env = makeEnv()
    const res = await post(env, "/api/add", { cookie })
    expect(res.status).toBe(502)
    expect((await body(res)).error).toContain("暂时无法访问")
  })

  it("空 Cookie 与缺少 access_token 分别给出明确原因", async () => {
    const env = makeEnv()
    const empty = await post(env, "/api/add", { cookie: "  " })
    expect(empty.status).toBe(400)
    expect((await body(empty)).error).toContain("请填写 Cookie")

    const noToken = await post(env, "/api/add", { cookie: "_ga=1; acw_tc=x" })
    expect(noToken.status).toBe(400)
    expect((await body(noToken)).error).toContain(`没有 ${COOKIE.access}`)
  })

  it("列表响应不包含令牌与粘贴的 Cookie 原文", async () => {
    mockPlatform((url) => (url.pathname === EP.profile ? okProfile() : null))
    const env = makeEnv()
    await post(env, "/api/add", { cookie })
    const text = await (await get(env, "/api/list")).text()
    expect(text).toContain('"label": "jetsung.8"')
    for (const leak of [AT, RT, "accessToken", "refreshToken", "_ga"]) expect(text).not.toContain(leak)
  })
})

describe("MoSS 签到", () => {
  it("当日首次签到成功：记为已签并保存余额", async () => {
    mockPlatform((url) => (url.pathname === EP.wallet ? okWallet(5000) : null))
    const env = await seed()

    const data = await run(env)
    expect(data.results[0]).toMatchObject({ id: "m1", label: "主号", state: "checked", msg: "余额 50" })
    expect(data).toMatchObject({ accounts: 1, checked: 1, already: 0, failed: 0, cooling: 0 })
    expect(data.at).toContain("+08:00")

    const acct = await saved(env)
    expect(acct.credits).toBe(50)
    expect(acct.totalSigned).toBe(1)
    expect(acct.lastOkDate).toBe(bjDay())
    // 钱包里没有每日登录奖励这个来源时不估算到账，结果说明里只有余额
    expect(data.results[0].msg).not.toMatch(/[+＋]/)

    const list: any = await (await get(env, "/api/list")).json()
    expect(list.accounts[0]).toMatchObject({ signedToday: true, ranToday: true, credits: 50, totalSigned: 1 })
  })

  it("钱包带「每日登录奖励」时：本次到账取这个来源的剩余积分，结果说明是「+50 积分 · 余额 50」", async () => {
    mockPlatform((url) => (url.pathname === EP.wallet ? REAL_WALLET : null))
    const env = await seed()

    const data = await run(env)
    expect(data.results[0]).toMatchObject({ state: "checked", msg: "+50 积分 · 余额 50" })
    expect(await saved(env)).toMatchObject({ credits: 50, lastCredit: 50 })

    const list: any = await (await get(env, "/api/list")).json()
    expect(list.accounts[0]).toMatchObject({ credits: 50, lastCredit: 50 })
  })

  it("当天签到得到的积分写成「+N 积分」：整数不带小数，有小数时最多两位", async () => {
    const cases: [string, number, string][] = [
      ["整数", 5000, "+50 积分 · 余额 50"],
      ["一位小数", 1250, "+12.5 积分 · 余额 50"],
      ["两位小数", 1234, "+12.34 积分 · 余额 50"],
    ]
    for (const [name, gain, expected] of cases) {
      mockPlatform((url) => (url.pathname === EP.wallet ? walletWithDaily(5000, gain) : null))
      const env = await seed()
      expect((await run(env)).results[0].msg, name).toBe(expected)
    }
  })

  it("余额优先取平台格式化好的总剩余积分，取不到时依次退回账户剩余与数值字段", async () => {
    const cases: [string, Record<string, unknown>, number][] = [
      ["总剩余", { display_total_remaining_credit: "50.00", total_credit: 5000 }, 50],
      ["带千分位", { display_total_remaining_credit: "1,234.56" }, 1234.56],
      ["只有账户剩余", { display_account_remaining_credits: "6.00" }, 6],
      ["只有数值字段", { account_remaining_points: 300 }, 3],
      ["只有旧字段", { total_credit: 150 }, 1.5],
      ["格式化的值不是数字", { display_total_remaining_credit: "--", total_credit: 200 }, 2],
    ]
    for (const [name, data, expected] of cases) {
      mockPlatform((url) => (url.pathname === EP.wallet ? envelope(data) : null))
      const env = await seed()
      await run(env)
      expect((await saved(env)).credits, name).toBe(expected)
      expect((await run(env, "?force=1")).results[0].msg, name).toBe(`余额 ${expected}`)
    }
  })

  it("钱包没给出合法的余额时不显示 0.00", async () => {
    mockPlatform((url) =>
      url.pathname === EP.wallet ? envelope({ total_credit: null, display_total_remaining_credit: "" }) : null,
    )
    const env = await seed()

    const data = await run(env)
    expect(data.results[0]).toMatchObject({ state: "checked", msg: "签到成功" })
    expect(await saved(env)).toMatchObject({ credits: null, lastCredit: null, totalSigned: 1 })
  })

  it("强制运行只刷新余额，不覆盖已经记下的本次到账（消费会让这个来源的剩余变少）", async () => {
    let wallet = walletWithDaily(5000)
    mockPlatform((url) => (url.pathname === EP.wallet ? wallet : null))
    const env = await seed()
    expect((await run(env)).results[0].msg).toBe("+50 积分 · 余额 50")

    // 之后消费了 20：来源剩 30，余额也是 30
    wallet = walletWithDaily(3000, 3000)
    const forced = await run(env, "?force=1")
    expect(forced.results[0].msg).toBe("+50 积分 · 余额 30")
    expect(await saved(env)).toMatchObject({ credits: 30, lastCredit: 50, totalSigned: 1 })
  })

  it("强制运行时之前没取到本次到账的，补上", async () => {
    let wallet = okWallet(5000)
    mockPlatform((url) => (url.pathname === EP.wallet ? wallet : null))
    const env = await seed()
    expect((await run(env)).results[0].msg).toBe("余额 50")

    wallet = walletWithDaily(5000)
    expect((await run(env, "?force=1")).results[0].msg).toBe("+50 积分 · 余额 50")
  })

  it("同日重复运行不重复签到，但会再查一次钱包：签到那一刻今天的奖励可能还没到账", async () => {
    let wallet = okWallet(5000)
    const fn = mockPlatform((url) => (url.pathname === EP.wallet ? wallet : null))
    const env = await seed()
    expect((await run(env)).results[0]).toMatchObject({ msg: "余额 50" })

    const calls = fn.mock.calls.length
    // 之后今天的奖励到账了
    wallet = okWallet(5500)
    const again = await run(env)
    expect(again.results[0]).toMatchObject({ state: "skipped", msg: "今日已完成", credits: 55 })
    expect(again.already).toBe(1)
    // 只多了刷新余额的那一次钱包请求；签到次数不重复累加
    expect(fn.mock.calls.length).toBe(calls + 1)
    expect(await saved(env)).toMatchObject({ credits: 55, totalSigned: 1 })
  })

  it("已签账号刷新余额失败时沿用上次的值，这一轮照常算跳过", async () => {
    const fn = mockPlatform((url) => (url.pathname === EP.wallet ? unauthorized() : null))
    // 没有刷新令牌：钱包回 401 就到此为止，不会再发起续期
    const env = await seed(makeEnv(), { lastOkDate: bjDay(), credits: 50, totalSigned: 3, refreshToken: "" })

    const again = await run(env)
    expect(again.results[0]).toMatchObject({ state: "skipped", credits: 50 })
    expect(await saved(env)).toMatchObject({ credits: 50, totalSigned: 3, lastState: "new" })
    // 确实去查过钱包，只是被平台拒了
    expect(fn.mock.calls.map((c) => new URL(c[0]).pathname)).toEqual([EP.wallet])
  })

  it("通知用的两个字段：本轮新到账的积分与平台此刻的余额，强制重跑时没有新到账", async () => {
    let wallet = walletWithDaily(5000)
    mockPlatform((url) => (url.pathname === EP.wallet ? wallet : null))
    const env = await seed()
    const first = (await run(env)).results[0]
    expect(first).toMatchObject({ credit: 50, credits: 50 })
    expect(outcomeLine(first)).toBe("+50 积分 · 余额 50")

    // 之后消费了 20：强制重跑只刷新余额，没有新到账
    wallet = walletWithDaily(3000, 3000)
    const forcedRun = await run(env, "?force=1")
    const forced = forcedRun.results[0]
    // 强制重跑的账号今天早已签过：结果算作「当天已签」，通知的平台行不会把它计成新签
    expect(forced).toMatchObject({ state: "already", credit: null, credits: 30 })
    expect(forcedRun).toMatchObject({ checked: 0, already: 1 })
    // 通知里不写成本轮又到账
    expect(outcomeLine(forced)).toBe("已签 · 余额 30")
    // 这一轮的真实结果直接交给通知：平台行计成「已签」，与下面的明细对得上
    const lines = formatReport({ at: "x", moss: forcedRun }).split("\n")
    expect(lines).toHaveLength(3)
    expect(lines[1]).toBe("MoSS  ✅ 1/1 · 已签 1")
    expect(lines[2]).toBe(`   · ${forced.label} 已签 · 余额 30`)
    // 账号记录里仍是「已签」，今天到账的积分也还在：控制台照常显示它们
    expect(await saved(env)).toMatchObject({ lastState: "checked", lastCredit: 50, credits: 30 })
  })

  it("强制运行会再请求一次并刷新余额，但不重复累加签到次数", async () => {
    const fn = mockPlatform((url) => (url.pathname === EP.wallet ? okWallet(6000) : null))
    const env = await seed()
    await run(env)

    const calls = fn.mock.calls.length
    const forced = await run(env, "?force=1")
    expect(fn.mock.calls.length).toBe(calls + 1)
    expect(forced.results[0]).toMatchObject({ state: "already", msg: "余额 60" })
    expect((await saved(env)).totalSigned).toBe(1)
  })

  it("北京时间跨过零点后重新签到", async () => {
    const fn = mockPlatform((url) => (url.pathname === EP.wallet ? okWallet() : null))
    const env = await seed(makeEnv(), { lastOkDate: "2000-01-01", lastState: "checked" })

    const data = await run(env)
    expect(data.results[0].state).toBe("checked")
    expect(fn.mock.calls.length).toBe(1)
  })

  it("钱包接口 5xx 记为签到失败", async () => {
    mockPlatform(() => ({ status: 502, body: { code: 5000001, error_code: "system", message: "bad gateway" } }))
    const env = await seed()

    const data = await run(env)
    expect(data.results[0].state).toBe("error")
    expect(data.results[0].msg).toContain("HTTP 502")
    expect(data.failed).toBe(1)
    expect((await saved(env)).lastOkDate).toBe("")
  })

  it("响应不是平台的成功结构时记为签到失败", async () => {
    mockPlatform(() => ({ status: 200, body: { code: 3000001, error_code: "business", message: "ok?" } }))
    const env = await seed()

    const data = await run(env)
    expect(data.results[0].state).toBe("error")
    expect(data.results[0].msg).toContain("HTTP 200")
  })

  it("被 WAF 拦成 HTML 时记为签到失败并保留响应片段", async () => {
    mockPlatform(() => ({ status: 403, text: "<html><script>var acw_sc__v2 = 'x'</script></html>" }))
    const env = await seed()

    const data = await run(env)
    expect(data.results[0].state).toBe("error")
    expect(data.results[0].msg).toContain("HTTP 403")
    expect(data.results[0].msg).toContain("acw_sc__v2")
  })

  it("请求超时记为签到失败", async () => {
    mockPlatform(() => aborted())
    const env = await seed()

    const data = await run(env)
    expect(data.results[0]).toMatchObject({ state: "error" })
    expect(data.results[0].msg).toContain("超时")
  })

  it("HTTP 429 进入 30 分钟冷却，冷却期内跳过", async () => {
    const fn = mockPlatform(() => ({ status: 429, body: { code: 1000004, error_code: "too-many-attempts", message: "请求过于频繁" } }))
    const env = await seed()

    const first = await run(env)
    expect(first.results[0].state).toBe("rate")
    expect(first.cooling).toBe(1)
    const left = (await saved(env)).cooldownUntil - Date.now()
    expect(left).toBeLessThanOrEqual(30 * 60000)
    expect(left).toBeGreaterThan(29 * 60000)

    const calls = fn.mock.calls.length
    const second = await run(env)
    expect(second.results[0]).toMatchObject({ state: "rate" })
    expect(second.results[0].msg).toContain("限流冷却中")
    expect(fn.mock.calls.length).toBe(calls)

    // 强制运行无视冷却
    await run(env, "?force=1")
    expect(fn.mock.calls.length).toBe(calls + 1)
  })

  it("单个账号失败不影响其他账号", async () => {
    mockPlatform((_url, init) => (cookieOf(init).includes(`access_token=${AT2}`) ? okWallet(100) : { status: 500, body: {} }))
    const env = await seed(makeEnv())
    await seed(env, { accessToken: AT2, refreshToken: "" }, "m2", "备用")

    const data = await run(env)
    expect(data.results.find((r: any) => r.id === "m1")).toMatchObject({ state: "error" })
    expect(data.results.find((r: any) => r.id === "m2")).toMatchObject({ state: "checked", msg: "余额 1" })
    expect(data).toMatchObject({ accounts: 2, checked: 1, failed: 1 })
  })
})

describe("MoSS 列表加载时刷新余额", () => {
  /** 当天已签到、三小时前存的余额是 0：签到那一刻奖励还没到账的样子 */
  const signedEarlier = (extra: Record<string, any> = {}, env = makeEnv()) =>
    seed(
      env,
      {
        lastState: "checked",
        lastMsg: "余额 0",
        lastOkDate: bjDay(),
        lastRun: Date.now() - 3 * 3600e3,
        credits: 0,
        lastCredit: null,
        creditsAt: Date.now() - 3 * 3600e3,
        totalSigned: 2,
        ...extra,
      },
    )
  const listOf = async (env: any) => (await (await get(env, "/api/list")).json()) as any
  const walletPaths = (fn: any) => fn.mock.calls.map((c: any) => new URL(c[0]).pathname)

  it("当天已签到的账号：加载列表时重查钱包接口，余额与本次到账是此刻的值；签到状态、次数与结果说明不变", async () => {
    const fn = mockPlatform((url) => (url.pathname === EP.wallet ? walletWithDaily(5000) : null))
    const env = await signedEarlier()

    expect((await listOf(env)).accounts).toMatchObject([{ signedToday: true, credits: 50, lastCredit: 50 }])
    // 只动了余额与本次到账：签到是之前那一次的结果，不因为刷新而改写
    expect(await saved(env)).toMatchObject({ lastState: "checked", lastMsg: "余额 0", totalSigned: 2, lastCredit: 50 })
    expect(walletPaths(fn)).toEqual([EP.wallet])
    // 重查带的是账号保存的令牌
    expect(cookieOf(fn.mock.calls[0][1])).toContain(`${COOKIE.access}=${AT}`)
  })

  it("已经记下的本次到账不被刷新覆盖", async () => {
    mockPlatform((url) => (url.pathname === EP.wallet ? walletWithDaily(3000, 3000) : null))
    const env = await signedEarlier({ credits: 50, lastCredit: 50 })

    expect((await listOf(env)).accounts).toMatchObject([{ credits: 30, lastCredit: 50 }])
  })

  it("当天还没签到的账号不请求钱包接口：访问钱包就是签到", async () => {
    const fn = mockPlatform((url) => (url.pathname === EP.wallet ? walletWithDaily(5000) : null))
    const env = await seed(makeEnv(), { credits: 12.5, lastCredit: 12.5 })

    expect((await listOf(env)).accounts).toMatchObject([{ signedToday: false, credits: 12.5, lastCredit: 12.5 }])
    expect(fn.mock.calls).toHaveLength(0)
    expect((await saved(env)).lastOkDate).toBe("")
  })

  it("冷却中的账号不重查：平台刚要求过降速", async () => {
    const fn = mockPlatform((url) => (url.pathname === EP.wallet ? walletWithDaily(5000) : null))
    const env = await signedEarlier({ cooldownUntil: Date.now() + 60 * 1000 })

    expect((await listOf(env)).accounts).toMatchObject([{ signedToday: true, credits: 0 }])
    expect(fn.mock.calls).toHaveLength(0)
  })

  it.each<[string, () => Route]>([
    ["遇到服务端错误", (): Route => ({ status: 500, body: { message: "internal" } })],
    ["超时", aborted],
    ["被限流", (): Route => ({ status: 429, body: { message: "too many requests" } })],
  ])("重查%s时沿用上次的余额，不改变状态，也不触发冷却", async (_name, route) => {
    const fn = mockPlatform((url) => (url.pathname === EP.wallet ? route() : null))
    const env = await signedEarlier({ credits: 50, lastCredit: 50 })

    expect((await listOf(env)).accounts).toMatchObject([{ signedToday: true, credits: 50, lastCredit: 50, cooldownUntil: 0 }])
    // 失败的刷新什么都不写：下次加载列表还会再试
    expect(await saved(env)).toMatchObject({ credits: 50, lastCredit: 50, lastState: "checked", cooldownUntil: 0 })
    expect((await listOf(env)).accounts).toMatchObject([{ credits: 50 }])
    expect(walletPaths(fn)).toEqual([EP.wallet, EP.wallet])
  })

  it("重查时令牌失效且续期不了：沿用上次的值，留给下一次签到去报告", async () => {
    mockPlatform((url) => (url.pathname === EP.wallet ? unauthorized() : null))
    const env = await signedEarlier({ credits: 50, lastCredit: 50, refreshToken: "" })

    expect((await listOf(env)).accounts).toMatchObject([{ credits: 50, lastCredit: 50 }])
    expect(await saved(env)).toMatchObject({ credits: 50, lastState: "checked" })
  })

  it("钱包没给出合法的余额时不动旧值", async () => {
    mockPlatform((url) => (url.pathname === EP.wallet ? envelope({ total_credit: null }) : null))
    const env = await signedEarlier({ credits: 50, lastCredit: 50 })

    expect((await listOf(env)).accounts).toMatchObject([{ credits: 50, lastCredit: 50 }])
  })

  it("刚查过的余额 60 秒内不重复请求；存了有一阵子的会查；余额是 0 的即使刚查过也每次都查", async () => {
    let credit = 5000
    const fn = mockPlatform((url) => (url.pathname === EP.wallet ? walletWithDaily(credit) : null))
    const justNow = Date.now() - 1000
    const done = { lastOkDate: bjDay(), credits: 50, lastCredit: 50 }

    const fresh = await seed(makeEnv(), { ...done, creditsAt: justNow })
    await get(fresh, "/api/list")
    await get(fresh, "/api/list")
    expect(walletPaths(fn)).toHaveLength(0)

    const earlier = await seed(makeEnv(), { ...done, creditsAt: justNow - 120 * 1000 })
    await get(earlier, "/api/list")
    expect(walletPaths(fn)).toEqual([EP.wallet])

    // 钱包仍返回 0：每次加载都再试，直到查到为止
    credit = 0
    const zero = await seed(makeEnv(), { lastOkDate: bjDay(), credits: 0, lastCredit: null, creditsAt: justNow })
    await get(zero, "/api/list")
    await get(zero, "/api/list")
    expect(walletPaths(fn)).toEqual([EP.wallet, EP.wallet, EP.wallet])
  })

  it("当天已签到的账号多时每个都重查一次，没签到的仍然不查", async () => {
    const fn = mockPlatform((url) => (url.pathname === EP.wallet ? walletWithDaily(5000) : null))
    const env = makeEnv()
    for (let i = 0; i < 6; i++) {
      await seed(env, { lastOkDate: i < 5 ? bjDay() : "", credits: 0, lastCredit: null, creditsAt: 0 }, `m${i}`, `账号${i}`)
    }

    const accounts = (await listOf(env)).accounts
    expect(accounts.map((a: any) => a.credits)).toEqual([50, 50, 50, 50, 50, 0])
    expect(walletPaths(fn)).toHaveLength(5)
  })
})

describe("MoSS 停用的账号", () => {
  const setEnabled = (env: any, id: string, enabled: boolean) => vaultFor(mossEnv(env), "moss").setEnabled(id, enabled)
  const listOf = async (env: any) => (await (await get(env, "/api/list")).json()) as any
  const walletPaths = (fn: any) => fn.mock.calls.map((c: any) => new URL(c[0]).pathname)
  /** 当天已签到、三小时前存的余额是 0 */
  const signedEarlier = {
    lastState: "checked",
    lastMsg: "余额 0",
    lastOkDate: bjDay(),
    lastRun: Date.now() - 3 * 3600e3,
    credits: 0,
    lastCredit: null,
    creditsAt: Date.now() - 3 * 3600e3,
  }

  it("停用的账号不跑、不请求钱包接口、不出现在结果里，强制模式也不例外；其余账号照常", async () => {
    const fn = mockPlatform((url) => (url.pathname === EP.wallet ? walletWithDaily(5000) : null))
    const env = await seed(makeEnv(), {}, "on", "启用中")
    await seed(env, { enabled: false, accessToken: AT2 }, "off", "已停用")

    const data = await run(env, "?force=1")
    expect(data.results.map((r: any) => r.id)).toEqual(["on"])
    expect(data.results[0].state).toBe("checked")
    expect(data).toMatchObject({ accounts: 1, checked: 1, disabled: 1 })
    // 发往平台的只有启用中那个账号的那一次请求，带的也是它的令牌
    expect(walletPaths(fn)).toEqual([EP.wallet])
    expect(cookieOf(fn.mock.calls[0][1])).toContain(`${COOKIE.access}=${AT}`)
    expect(cookieOf(fn.mock.calls[0][1])).not.toContain(AT2)
  })

  it("账号全部停用时，这一轮不向平台发任何请求", async () => {
    const fn = mockPlatform((url) => (url.pathname === EP.wallet ? okWallet() : null))
    const env = await seed(makeEnv(), { enabled: false }, "off1", "一")
    await seed(env, { enabled: false }, "off2", "二")

    expect(await run(env)).toMatchObject({ accounts: 0, disabled: 2, results: [] })
    expect(fn).not.toHaveBeenCalled()
  })

  it("重新启用后照常签到，累计沿用停用前的值", async () => {
    mockPlatform((url) => (url.pathname === EP.wallet ? walletWithDaily(5000) : null))
    const env = await seed(makeEnv(), { enabled: false, totalSigned: 9 }, "off", "已停用")
    expect((await run(env)).disabled).toBe(1)

    await setEnabled(env, "off", true)
    const data = await run(env)
    expect(data.results[0]).toMatchObject({ id: "off", state: "checked" })
    expect(data.disabled).toBe(0)
    expect(await saved(env, "off")).toMatchObject({ totalSigned: 10, enabled: true })
  })

  it("加载列表时不为停用的账号刷新余额：钱包接口只查启用中的那个，停用的显示上次保存的余额", async () => {
    const fn = mockPlatform((url) => (url.pathname === EP.wallet ? walletWithDaily(5000) : null))
    const env = makeEnv()
    await seed(env, { ...signedEarlier, enabled: false, accessToken: AT2 }, "off", "已停用")
    await seed(env, signedEarlier, "on", "启用中")

    expect((await listOf(env)).accounts).toMatchObject([
      { id: "off", enabled: false, signedToday: true, credits: 0 },
      { id: "on", enabled: true, signedToday: true, credits: 50 },
    ])
    expect(walletPaths(fn)).toEqual([EP.wallet])
    expect(cookieOf(fn.mock.calls[0][1])).not.toContain(AT2)
    expect(await saved(env, "off")).toMatchObject({ credits: 0, enabled: false })
  })

  it("列表里的启用状态：停用的为 false，记录里没有这个字段时为 true", async () => {
    const env = await seed(makeEnv(), {}, "on", "启用中")
    await seed(env, { enabled: false }, "off", "已停用")

    const byId = Object.fromEntries((await listOf(env)).accounts.map((a: any) => [a.id, a.enabled]))
    expect(byId).toEqual({ on: true, off: false })
  })

  describe("诊断接口", () => {
    it("指定的账号停用时返回 400 并说明已停用，不请求钱包接口", async () => {
      const fn = mockPlatform(() => okWallet())
      const env = await seed(makeEnv(), { enabled: false })

      const res = await get(env, "/api/inspect?id=m1")
      expect(res.status).toBe(400)
      expect(await body(res)).toEqual({ error: "账号已停用：先启用再诊断" })
      expect(fn).not.toHaveBeenCalled()
    })

    it("不带 id 时取第一个启用中的账号，不碰停用的", async () => {
      const fn = mockPlatform(() => okWallet())
      const env = await seed(makeEnv(), { enabled: false, accessToken: AT2 }, "off", "已停用")
      await seed(env, {}, "on", "启用中")

      const res = await get(env, "/api/inspect")
      expect(res.status).toBe(200)
      expect(await body(res)).toMatchObject({ label: "启用中" })
      expect(walletPaths(fn)).toEqual([EP.wallet])
      expect(cookieOf(fn.mock.calls[0][1])).not.toContain(AT2)
    })

    it("不带 id 且账号全部停用时沿用「没有可诊断的账号」，不请求钱包接口", async () => {
      const fn = mockPlatform(() => okWallet())
      const env = await seed(makeEnv(), { enabled: false })

      const res = await get(env, "/api/inspect")
      expect(res.status).toBe(404)
      expect((await body(res)).error).toContain("没有可诊断的账号")
      expect(fn).not.toHaveBeenCalled()
    })
  })
})

describe("MoSS 令牌续期", () => {
  // 钱包接口只认新令牌：旧令牌一律 401
  function platform(refresh: Route) {
    return mockPlatform((url, init) => {
      if (url.pathname === EP.wallet) return cookieOf(init).includes("access_token=at-new") ? okWallet(6000) : unauthorized()
      if (url.pathname === EP.refresh) return refresh
      return null
    })
  }

  it("访问令牌失效后续期并重试，新令牌写回存储", async () => {
    const fn = platform({ status: 200, body: { code: 0, message: "ok", data: { expires_in: 1209600, access_token: "at-new" } } })
    const env = await seed()

    const data = await run(env)
    expect(data.results[0]).toMatchObject({ state: "checked", msg: "余额 60" })

    const acct = await saved(env)
    expect(acct.accessToken).toBe("at-new")
    // 平台没有下发新的刷新令牌，继续用旧的
    expect(acct.refreshToken).toBe(RT)

    // 续期请求：POST、请求体为空对象、带的是刷新令牌 cookie
    const refreshInit = fn.mock.calls[1][1]
    expect(String(refreshInit.method).toUpperCase()).toBe("POST")
    expect(refreshInit.body).toBe("{}")
    expect(cookieOf(refreshInit)).toContain(`refresh_token=${RT}`)
    expect(cookieOf(fn.mock.calls[2][1])).toContain("access_token=at-new")
  })

  it("新令牌只在 Set-Cookie 里下发时也能取到", async () => {
    const headers = new Headers()
    headers.append("Set-Cookie", "access_token=at-new; Path=/; Max-Age=1209600; HttpOnly; Secure; SameSite=Lax")
    headers.append("Set-Cookie", "moss_studio_prod_access_token=at-new; Domain=moss.cn; Path=/; Max-Age=1209600; HttpOnly; Secure")
    headers.append("Set-Cookie", "acw_tc=xyz; Path=/; HttpOnly; Max-Age=1800")
    platform({ status: 200, headers, body: { code: 0, message: "ok", data: { expires_in: 1209600 } } })
    const env = await seed()

    expect((await run(env)).results[0].state).toBe("checked")
    expect((await saved(env)).accessToken).toBe("at-new")
  })

  it("续期同时下发新的刷新令牌时覆盖保存，旧的不再使用", async () => {
    const headers = new Headers()
    headers.append("Set-Cookie", "access_token=at-new; Path=/; HttpOnly")
    headers.append("Set-Cookie", "refresh_token=rt-new; Path=/; Max-Age=1814400; HttpOnly")
    const fn = platform({ status: 200, headers, body: { code: 0, message: "ok", data: { expires_in: 1209600 } } })
    const env = await seed()

    await run(env)
    expect((await saved(env)).refreshToken).toBe("rt-new")
    // 重试钱包接口时带的是新的刷新令牌
    const retried = cookieOf(fn.mock.calls[2][1])
    expect(retried).toContain("refresh_token=rt-new")
    expect(retried).not.toContain(RT)
  })

  it("续期被拒绝时标记令牌失效", async () => {
    platform(unauthorized())
    const env = await seed()

    const data = await run(env)
    expect(data.results[0].state).toBe("token_dead")
    expect(data.results[0].msg).toContain("重新登录")
    expect(data.failed).toBe(1)
    expect((await saved(env)).lastState).toBe("token_dead")
  })

  it("没有刷新令牌时不发起续期，直接标记令牌失效", async () => {
    const fn = platform(envelope({ expires_in: 1209600, access_token: "at-new" }))
    const env = await seed(makeEnv(), { refreshToken: "" })

    const data = await run(env)
    expect(data.results[0].state).toBe("token_dead")
    expect(fn.mock.calls.filter((c) => new URL(c[0]).pathname === EP.refresh)).toHaveLength(0)
  })

  it("续期成功却拿不到新令牌时标记令牌失效", async () => {
    platform(envelope({ expires_in: 1209600 }))
    const env = await seed()

    const data = await run(env)
    expect(data.results[0].state).toBe("token_dead")
    expect(data.results[0].msg).toContain("没拿到")
  })

  it("续期接口 5xx 记为签到失败，而不是令牌失效", async () => {
    platform({ status: 503, body: { code: 5000001, error_code: "system", message: "服务暂不可用" } })
    const env = await seed()

    const data = await run(env)
    expect(data.results[0].state).toBe("error")
    expect(data.results[0].msg).toContain("续期失败")
  })

  it("添加时带了刷新令牌的账号，访问令牌失效也能在保存时自动续期并签到", async () => {
    mockPlatform((url, init) => {
      if (url.pathname === EP.profile) return okProfile()
      if (url.pathname === EP.refresh) return envelope({ expires_in: 1209600, access_token: "at-new" })
      if (url.pathname === EP.wallet) return cookieOf(init).includes("access_token=at-new") ? okWallet() : unauthorized()
      return null
    })
    const env = makeEnv()
    const added: any = await (
      await post(env, "/api/add", { cookie: `access_token=${AT}; refresh_token=${RT}`, label: "主号" })
    ).json()

    // 保存时的那一次签到就走完了续期
    expect(added).toMatchObject({ state: "checked", msg: "余额 50" })
    expect((await saved(env, added.id)).accessToken).toBe("at-new")
    // 保存时已经签过，当天再跑直接跳过
    expect((await run(env)).results[0]).toMatchObject({ id: added.id, state: "skipped" })
  })
})

describe("MoSS 路由与诊断", () => {
  it("/api/run 接受 ADMIN_TOKEN 或 CRON_SECRET，其余接口只认 ADMIN_TOKEN", async () => {
    const env = await seed()
    mockPlatform(() => okWallet())

    expect((await post(env, "/api/run", {}, { "X-Cron-Secret": "cron-secret" })).status).toBe(200)
    // 外壳驱动平台模块时只带 X-Admin-Token，值可能是 CRON_SECRET
    expect((await post(env, "/api/run", {}, { "X-Admin-Token": "cron-secret" })).status).toBe(200)
    expect((await post(env, "/api/run", {}, { "X-Admin-Token": "nope" })).status).toBe(401)
    expect((await post(env, "/api/run", {}, {})).status).toBe(401)

    expect((await get(env, "/api/list", { "X-Cron-Secret": "cron-secret" })).status).toBe(401)
    expect((await get(env, "/api/list")).status).toBe(200)
  })

  it("诊断返回余额、来源明细与 HTTP 状态，不含令牌", async () => {
    mockPlatform(() =>
      envelope({
        total_credit: 5000,
        credit_type_balances: [
          {
            credit_type: "bonus",
            credit_type_desc: "赠送积分",
            remaining_credit: 5000,
            grant_sources: [{ grant_source: "log_in_daily_0811", grant_source_desc: "每日登录奖励", remaining_credit: 5000 }],
          },
        ],
      })
    )
    const env = await seed()

    const res = await get(env, "/api/inspect?id=m1")
    expect(res.status).toBe(200)
    const text = await res.text()
    const d = JSON.parse(text)
    expect(d).toMatchObject({ label: "主号", httpStatus: 200, credits: 50 })
    expect(d.sources[0]).toMatchObject({ type: "赠送积分", desc: "每日登录奖励", credits: 50 })
    expect(d.sentCookies).toEqual(expect.arrayContaining([COOKIE.access, COOKIE.refresh]))
    for (const leak of [AT, RT, "accessToken", "refreshToken"]) expect(text).not.toContain(leak)
  })

  it("没有可诊断的账号", async () => {
    const env = makeEnv()
    const res = await get(env, "/api/inspect")
    expect(res.status).toBe(404)
    expect((await body(res)).error).toContain("没有可诊断的账号")
  })

  it("诊断时令牌失效且续期被拒：返回令牌失效的说明，不返回余额", async () => {
    mockPlatform(() => unauthorized())
    const env = await seed()

    const res = await get(env, "/api/inspect?id=m1")
    // 平台的 401 不能透传成 401，否则控制台会以为自己的登录失效
    expect(res.status).toBe(502)
    const d = await body(res)
    expect(d.tokenDead).toBe(true)
    expect(d.error).toContain("令牌失效")
    expect(d.credits).toBeUndefined()
    expect(d.sources).toBeUndefined()
  })

  it("诊断时钱包接口限流会如实返回状态码", async () => {
    mockPlatform(() => ({ status: 429, body: { code: 1000004, error_code: "too-many-attempts", message: "请求过于频繁" } }))
    const env = await seed()

    const res = await get(env, "/api/inspect?id=m1")
    expect(res.status).toBe(502)
    expect(await body(res)).toMatchObject({ httpStatus: 429 })
  })

  it("改名与删除", async () => {
    const env = await seed()

    expect((await post(env, "/api/rename", { id: "m1", label: "新名" })).status).toBe(200)
    expect((await body(await get(env, "/api/list"))).accounts[0].label).toBe("新名")

    expect((await post(env, "/api/rename", { id: "m1", label: "  " })).status).toBe(400)
    const removed = await post(env, "/api/remove", { id: "m1" })
    expect(await body(removed)).toMatchObject({ ok: true })
    expect((await body(await get(env, "/api/list"))).accounts).toEqual([])
    expect((await post(env, "/api/remove", { id: "m1" })).status).toBe(404)
  })

  it("未带口令、未知路径与非接口路径", async () => {
    const env = await seed()
    expect((await get(env, "/api/list", {})).status).toBe(401)
    expect((await get(env, "/api/nope")).status).toBe(404)
    expect((await get(env, "/")).status).toBe(404)
  })
})

describe("MoSS 环境装配", () => {
  it("账号落在 moss: 前缀下，而不是双重前缀", async () => {
    mockPlatform((url) => (url.pathname === EP.profile ? okProfile() : null))
    const env = makeEnv()
    expect((await post(env, "/api/add", { cookie: `access_token=${AT}; refresh_token=${RT}` })).status).toBe(200)

    const keys = [...env.data.store.keys()].sort()
    expect(keys.some((k) => k.startsWith("moss:acct:"))).toBe(true)
    expect(keys).toContain("moss:index:accounts")
    expect(keys.filter((k) => k.startsWith("moss:moss:"))).toEqual([])
    expect([...env.data.store.values()].join("\n")).not.toContain(AT)
  })
})
