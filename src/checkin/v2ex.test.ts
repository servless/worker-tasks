import { afterEach, describe, expect, it, vi } from "vitest"
import { b64encode, randomBytes } from "../core/crypto"
import { vaultFor } from "../vault"
import { outcomeLine } from "../core/outcome"
import v2ex, { addV2ex, listV2ex, removeV2ex, renameV2ex, runV2exAll } from "./v2ex"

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

function makeEnv(extra: any = {}) {
  return { data: fakeKV(), MASTER_KEY: b64encode(randomBytes(32)), ...extra }
}

afterEach(() => vi.unstubAllGlobals())

describe("v2ex 多账号管理", () => {
  it("空列表", async () => {
    const env = makeEnv()
    expect((await listV2ex(env)).accounts).toEqual([])
  })

  it("添加账号：备注可填，Cookie 加密存储不回显", async () => {
    const env: any = makeEnv()
    const r: any = await addV2ex(env, " a=1; b=2 ", "主号")
    expect(r.ok).toBe(true)
    expect(r.label).toBe("主号")

    const list = await listV2ex(env)
    expect(list.accounts).toHaveLength(1)
    expect(list.accounts[0]).toMatchObject({ label: "主号", signedToday: false })
    expect(list.accounts[0].id).toBeTruthy()

    const raw = env.data.store.get("v2ex:acct:" + r.id)!
    expect(raw).not.toContain("a=1")
  })

  it("没填备注时自动生成", async () => {
    const env = makeEnv()
    const r: any = await addV2ex(env, "a=1", "")
    expect(r.label).toMatch(/^v2ex-/)
  })

  it("可添加多个账号，互不影响", async () => {
    const env = makeEnv()
    await addV2ex(env, "a=1", "主号")
    await addV2ex(env, "a=2", "小号")
    const list = await listV2ex(env)
    expect(list.accounts.map((a) => a.label)).toEqual(["主号", "小号"])
  })

  it("修改备注", async () => {
    const env = makeEnv()
    const r: any = await addV2ex(env, "a=1", "主号")
    expect(await renameV2ex(env, r.id, "改名后")).toEqual({ ok: true })
    expect((await listV2ex(env)).accounts[0].label).toBe("改名后")
  })

  it("删除账号", async () => {
    const env = makeEnv()
    const r: any = await addV2ex(env, "a=1", "主号")
    expect(await removeV2ex(env, r.id)).toEqual({ ok: true })
    expect((await listV2ex(env)).accounts).toEqual([])
  })

  it("不再读取早期版本的 v2ex 明文键", async () => {
    const env: any = makeEnv()
    await env.data.put("v2ex", "legacy=1")
    const fetchMock = vi.fn()
    vi.stubGlobal("fetch", fetchMock)

    expect((await listV2ex(env)).accounts).toEqual([])
    expect((await runV2exAll(env)).results).toEqual([])
    expect(fetchMock).not.toHaveBeenCalled()
    // 旧键原样保留：既不被读走，也不会被改写或删除
    expect(env.data.store.get("v2ex")).toBe("legacy=1")
    expect([...env.data.store.keys()]).toEqual(["v2ex"])
  })

  it("空 Cookie 被拒绝", async () => {
    const env = makeEnv()
    expect(await addV2ex(env, "  ", "x")).toHaveProperty("error")
  })
})

describe("v2ex 签到", () => {
  it("已领取时整个账号状态变为已签", async () => {
    const env = makeEnv()
    await addV2ex(env, "a=1", "主号")
    vi.stubGlobal("fetch", vi.fn(async () => new Response("每日登录奖励已领取", { status: 200 })))

    const r = await runV2exAll(env)
    expect(r.results[0]).toMatchObject({ state: "checked", label: "主号" })
    expect((await listV2ex(env)).accounts[0].signedToday).toBe(true)
  })

  it("走完 once → redeem → 复查流程", async () => {
    const env = makeEnv()
    await addV2ex(env, "a=1", "主号")
    const urls: string[] = []
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: any) => {
        const u = String(url)
        urls.push(u)
        if (u.includes("/redeem")) return new Response("ok", { status: 200 })
        if (urls.length === 1) return new Response(`<a href='/mission/daily/redeem?once=abc123'>领取</a>`, { status: 200 })
        return new Response("每日登录奖励已领取", { status: 200 })
      })
    )

    const r = await runV2exAll(env)
    expect(r.results[0].msg).toContain("领取成功")
    expect(urls[1]).toContain("once=abc123")
  })

  it("领取入口写在事件属性里也能找到", async () => {
    const env = makeEnv()
    await addV2ex(env, "a=1", "主号")
    const urls: string[] = []
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: any) => {
        const u = String(url)
        urls.push(u)
        if (u.includes("/redeem")) return new Response("ok", { status: 200 })
        if (urls.length === 1)
          return new Response(`<a href="#" onclick="location.href='/mission/daily/redeem?once=evt456'">领取</a>`, {
            status: 200,
          })
        return new Response("每日登录奖励已领取", { status: 200 })
      })
    )

    const r = await runV2exAll(env)
    expect(r.results[0].msg).toContain("领取成功")
    expect(urls[1]).toBe("https://www.v2ex.com/mission/daily/redeem?once=evt456")
  })

  it("领取入口是完整地址或表单时也能找到", async () => {
    const env = makeEnv()
    await addV2ex(env, "a=1", "主号")
    await addV2ex(env, "a=2", "小号")
    const urls: string[] = []
    const redeemed = new Set<string>()
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: any, init: any) => {
        const u = String(url)
        urls.push(u)
        const cookie = new Headers(init?.headers || {}).get("cookie") || ""
        if (u.includes("/redeem")) {
          redeemed.add(cookie)
          return new Response("ok", { status: 200 })
        }
        // 领取之后的复查：任务页应显示已领取
        if (redeemed.has(cookie)) return new Response("每日登录奖励已领取", { status: 200 })
        // 与真实流程一致：靠请求携带的 Cookie 区分账号
        if (cookie.includes("a=1"))
          return new Response(`<a href="https://www.v2ex.com/mission/daily/redeem?once=full111">领取</a>`, {
            status: 200,
          })
        return new Response(
          `<form action="/mission/daily/redeem" method="post"><input type="hidden" name="once" value="hid123"></form>`,
          { status: 200 }
        )
      })
    )

    const r = await runV2exAll(env)
    expect(r.results.map((x: any) => x.msg)).toEqual(["每日登录奖励领取成功", "每日登录奖励领取成功"])
    expect(urls).toContain("https://www.v2ex.com/mission/daily/redeem?once=full111")
    expect(urls).toContain("https://www.v2ex.com/mission/daily/redeem?once=hid123")
  })

  it("「已发放」的文案同样按已领取处理", async () => {
    const env = makeEnv()
    await addV2ex(env, "a=1", "主号")
    vi.stubGlobal("fetch", vi.fn(async () => new Response("每日登录奖励已发放", { status: 200 })))
    const r = await runV2exAll(env)
    expect(r.results[0]).toMatchObject({ state: "checked", msg: "每日登录奖励已领取" })
  })

  it("页面里只有别站的同名链接时不算领取入口", async () => {
    const env = makeEnv()
    await addV2ex(env, "a=1", "主号")
    vi.stubGlobal(
      "fetch",
      vi.fn(
        async () =>
          new Response(`<a href="https://ad.example.com/mission/daily/redeem?once=bad">广告</a>`, { status: 200 })
      )
    )
    const r = await runV2exAll(env)
    expect(r.results[0]).toMatchObject({ state: "error" })
    expect(r.results[0].msg).toContain("没有找到领取入口")
  })

  it("登录失效时记录错误，不影响其他账号", async () => {
    const env = makeEnv()
    await addV2ex(env, "a=1", "坏号")
    await addV2ex(env, "a=2", "好号")
    let n = 0
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        n++
        if (n === 1) return new Response(`<a href="/signin">登录</a>`, { status: 200 })
        return new Response("每日登录奖励已领取", { status: 200 })
      })
    )

    const r = await runV2exAll(env)
    expect(r.results).toHaveLength(2)
    expect(r.results[0]).toMatchObject({ state: "error" })
    expect(r.results[0].msg).toContain("登录状态已失效")
    expect(r.results[1]).toMatchObject({ state: "checked" })
  })

  it("今日已签时重复跑直接跳过，结果里带上次记下的余额", async () => {
    const env = makeEnv()
    await addV2ex(env, "a=1", "主号")
    let n = 0
    const fetchMock = vi.fn(async () => {
      n++
      // 第 2 次（签到成功后的那一次）是余额页
      return new Response(n === 2 ? "当前账户余额 53 36" : "每日登录奖励已领取", { status: 200 })
    })
    vi.stubGlobal("fetch", fetchMock)

    await runV2exAll(env)
    const r = await runV2exAll(env)
    expect(r.results[0]).toMatchObject({ state: "already", msg: "今日已签到", gold: 53, copper: 36 })
    // 第一次运行 = 任务页 + 余额页；第二次直接跳过，不再请求
    expect(fetchMock).toHaveBeenCalledTimes(2)
  })

  it("force 强制重跑", async () => {
    const env = makeEnv()
    await addV2ex(env, "a=1", "主号")
    const fetchMock = vi.fn(async () => new Response("每日登录奖励已领取", { status: 200 }))
    vi.stubGlobal("fetch", fetchMock)

    await runV2exAll(env)
    await runV2exAll(env, true)
    // 两次运行各是任务页 + 余额页
    expect(fetchMock).toHaveBeenCalledTimes(4)
  })

  it("累计签到：成功一次计一次，同日重复与强制重跑不重复计", async () => {
    const env = makeEnv()
    await addV2ex(env, "a=1", "主号")
    const fetchMock = vi.fn(async () => new Response("每日登录奖励已领取", { status: 200 }))
    vi.stubGlobal("fetch", fetchMock)

    await runV2exAll(env)
    let list = await listV2ex(env)
    expect(list.accounts[0].totalSigned).toBe(1)

    // 同日重复跑（跳过）与强制重跑（成功）都不再加
    await runV2exAll(env)
    await runV2exAll(env, true)
    list = await listV2ex(env)
    expect(list.accounts[0].totalSigned).toBe(1)
  })

  it("配置了 PROXY_BRIDGE 时请求改发到桥接服务", async () => {
    const env = makeEnv({ PROXY_BRIDGE: "http://127.0.0.1:8788/" })
    await addV2ex(env, "a=1", "主号")
    const calls: Array<{ url: string; target: string; cookie: string }> = []
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: any, init: any) => {
        const body = JSON.parse(String(init?.body || "{}"))
        calls.push({ url: String(url), target: String(body.url), cookie: String(body.headers?.Cookie || "") })
        return new Response(JSON.stringify({ body: "每日登录奖励已领取" }), { status: 200 })
      })
    )

    const r = await runV2exAll(env)
    expect(r.results[0].state).toBe("checked")
    // 两条都发到桥接服务：先是任务页，再是余额页；账号 Cookie 只带在目标请求头里
    expect(calls.map((c) => c.target)).toEqual(["https://www.v2ex.com/mission/daily", "https://www.v2ex.com/balance"])
    expect(calls.every((c) => c.url === "http://127.0.0.1:8788/")).toBe(true)
    expect(calls.every((c) => c.cookie === "a=1")).toBe(true)
  })

  it("cron 入口跑完全部账号并返回结果（通知交给上层汇总）", async () => {
    const env = makeEnv()
    await addV2ex(env, "a=1", "主号")
    vi.stubGlobal("fetch", vi.fn(async () => new Response("每日登录奖励已领取", { status: 200 })))
    const r: any = await v2ex(env)
    expect(r.results[0]).toMatchObject({ state: "checked", label: "主号" })
  })

  it("签到成功后查询并保存余额", async () => {
    const env = makeEnv()
    await addV2ex(env, "a=1", "主号")
    // 余额页与真实页面同构：「当前账户余额」后面跟金币数与铜币数
    const balancePage = new Response(
      `<span class="gray">当前账户余额</span> 53 36 <table><tr><td>2026-12-06 08:29:09 +08:00</td><td>每日登录奖励</td><td>3.0</td><td>5336.19</td><td><span class="gray">20261206 的每日登录奖励 3 铜币</span></td></tr></table>`,
      { status: 200 }
    )
    let n = 0
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        n++
        if (n === 1)
          return new Response(`<a href="#" onclick="location.href='/mission/daily/redeem?once=once777'">领取</a>`, {
            status: 200,
          })
        if (n === 2) return new Response("ok", { status: 200 })
        if (n === 3) return new Response("每日登录奖励已领取", { status: 200 })
        return balancePage.clone()
      })
    )

    const r = await runV2exAll(env)
    expect(r.results[0]).toMatchObject({ state: "checked" })
    expect(n).toBe(4)
    const acct = (await listV2ex(env)).accounts[0]
    expect(acct.gold).toBe(53)
    expect(acct.copper).toBe(36)
    // 通知用：结果里带上刚查到的金币数与铜币数
    expect(r.results[0]).toMatchObject({ gold: 53, copper: 36 })
    expect(outcomeLine(r.results[0])).toBe("已领取 · 余额 53 金币 36 铜币")
  })

  it("余额页拿不到时不影响签到结果", async () => {
    const env = makeEnv()
    await addV2ex(env, "a=1", "主号")
    // 所有请求都返回任务页：余额解析不出来，签到照常成功
    vi.stubGlobal("fetch", vi.fn(async () => new Response("每日登录奖励已领取", { status: 200 })))
    const r = await runV2exAll(env)
    expect(r.results[0]).toMatchObject({ state: "checked", msg: "每日登录奖励已领取" })
    expect((await listV2ex(env)).accounts[0].gold).toBeUndefined()
  })
})

describe("v2ex 停用的账号", () => {
  const setEnabled = (env: any, id: string, enabled: boolean) => vaultFor(env, "v2ex").setEnabled(id, enabled)
  const okPage = () => new Response("每日登录奖励已领取", { status: 200 })

  it("停用的账号不跑、不请求平台、不出现在结果里，强制模式也不例外；其余账号照常", async () => {
    const env: any = makeEnv()
    await addV2ex(env, "a=1", "启用中")
    const off: any = await addV2ex(env, "a=2", "已停用")
    await setEnabled(env, off.id, false)
    // 记下每次请求带的是哪个账号的 Cookie
    const cookies: string[] = []
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url: any, init: any) => {
        cookies.push(String(new Headers(init.headers).get("cookie")))
        return okPage()
      })
    )

    const r = await runV2exAll(env, true)
    expect(r.results.map((x: any) => x.label)).toEqual(["启用中"])
    expect(r.results[0].state).toBe("checked")
    expect(r.disabled).toBe(1)
    // 启用中的账号请求了任务页与余额页；停用账号的 Cookie 一次都没出现
    expect(cookies).toEqual(["a=1", "a=1"])
  })

  it("账号全部停用时，这一轮不向平台发任何请求", async () => {
    const env: any = makeEnv()
    for (const [cookie, label] of [["a=1", "一"], ["a=2", "二"]]) {
      const added: any = await addV2ex(env, cookie, label)
      await setEnabled(env, added.id, false)
    }
    const fetchMock = vi.fn()
    vi.stubGlobal("fetch", fetchMock)

    expect(await runV2exAll(env)).toEqual({ results: [], disabled: 2 })
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it("重新启用后照常签到", async () => {
    const env: any = makeEnv()
    const off: any = await addV2ex(env, "a=1", "已停用")
    await setEnabled(env, off.id, false)
    const fetchMock = vi.fn(async () => okPage())
    vi.stubGlobal("fetch", fetchMock)
    expect((await runV2exAll(env)).disabled).toBe(1)

    await setEnabled(env, off.id, true)
    const r = await runV2exAll(env)
    expect(r.results[0]).toMatchObject({ label: "已停用", state: "checked" })
    expect(r.disabled).toBe(0)
    expect((await listV2ex(env)).accounts[0]).toMatchObject({ signedToday: true, enabled: true })
  })

  it("列表里的启用状态：停用的为 false，记录里没有这个字段时为 true", async () => {
    const env: any = makeEnv()
    const on: any = await addV2ex(env, "a=1", "启用中")
    const off: any = await addV2ex(env, "a=2", "已停用")
    await setEnabled(env, off.id, false)

    const byId = Object.fromEntries((await listV2ex(env)).accounts.map((a) => [a.id, a.enabled]))
    expect(byId).toEqual({ [on.id]: true, [off.id]: false })
  })
})
