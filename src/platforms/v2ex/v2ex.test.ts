import { afterEach, describe, expect, it, vi } from "vitest"
import { b64encode, randomBytes } from "../../core/crypto"
import { vaultFor } from "../../vault"
import { outcomeLine } from "../../core/outcome"
import v2ex, {
  accountGap,
  addV2ex,
  listV2ex,
  previewV2exTotp,
  removeV2ex,
  renameV2ex,
  retryBackoff,
  runV2exAll,
  setV2exTotp,
} from "./index"
import { totpNow } from "../../core/totp"

// 退避等待与账号间隔在测试里归零：不拖慢用例，也不影响请求次数的断言
retryBackoff.steps = [0, 0]
accountGap.ms = 0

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

  it("领取入口是 input 按钮加 onclick 跳转时也能领取（线上报告的页面形态）", async () => {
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
          return new Response(
            `<input type="button" class="super normal button" value="领取 28 铜币" onclick="location.href = '/mission/daily/redeem?once=73977';">`,
            { status: 200 }
          )
        return new Response("每日登录奖励已领取", { status: 200 })
      })
    )

    const r = await runV2exAll(env)
    expect(r.results[0].msg).toContain("领取成功")
    expect(urls[1]).toBe("https://www.v2ex.com/mission/daily/redeem?once=73977")
  })

  it("领取入口的地址被 HTML 实体转义时也能取出 once", async () => {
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
          return new Response(`<a href="#" onclick="location.href=&#39;/mission/daily/redeem?once=ent888&#39;;">领取</a>`, {
            status: 200,
          })
        return new Response("每日登录奖励已领取", { status: 200 })
      })
    )

    const r = await runV2exAll(env)
    expect(r.results[0].msg).toContain("领取成功")
    expect(urls[1]).toBe("https://www.v2ex.com/mission/daily/redeem?once=ent888")
  })

  it("任务页返回 403 时报被防护拦截，而不是页面调整", async () => {
    const env = makeEnv()
    await addV2ex(env, "a=1", "主号")
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response("<html><title>Just a moment...</title></html>", { status: 403 }))
    )
    const r = await runV2exAll(env)
    expect(r.results[0].state).toBe("error")
    expect(r.results[0].msg).toContain("403")
    expect(r.results[0].msg).toContain("防护拦截")
    expect(r.results[0].msg).toContain("Just a moment")
  })

  it("任务页 429 限流时自动退避重试，防护放开后续跑成功", async () => {
    const env = makeEnv()
    await addV2ex(env, "a=1", "主号")
    let n = 0
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        n++
        // 前两次被限流，第三次防护放开
        return n < 3
          ? new Response("<html><title>Just a moment...</title></html>", { status: 429 })
          : new Response("每日登录奖励已领取", { status: 200 })
      })
    )

    const r = await runV2exAll(env)
    // 3 次任务页（429、429、放开后成功）+ 签到成功后的 1 次余额页
    expect(n).toBe(4)
    expect(r.results[0]).toMatchObject({ state: "checked", msg: "每日登录奖励已领取" })
  })

  it("任务页 403 挑战不空转重试，直接报错", async () => {
    const env = makeEnv()
    await addV2ex(env, "a=1", "主号")
    let n = 0
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        n++
        return new Response("<html><title>Just a moment...</title></html>", { status: 403 })
      })
    )

    const r = await runV2exAll(env)
    expect(n).toBe(1)
    expect(r.results[0].state).toBe("error")
  })

  it("领取请求返回 403 时同样按防护拦截报错", async () => {
    const env = makeEnv()
    await addV2ex(env, "a=1", "主号")
    let n = 0
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        n++
        if (n === 1) return new Response(`<a href="/mission/daily/redeem?once=blk123">领取</a>`, { status: 200 })
        return new Response("<html><title>Attention Required</title></html>", { status: 403 })
      })
    )
    const r = await runV2exAll(env)
    expect(r.results[0].state).toBe("error")
    expect(r.results[0].msg).toContain("领取请求")
    expect(r.results[0].msg).toContain("防护拦截")
  })

  it("找不到领取入口时报错带状态码与页面标题，便于定位拿到的页面", async () => {
    const env = makeEnv()
    await addV2ex(env, "a=1", "主号")
    vi.stubGlobal(
      "fetch",
      vi.fn(
        async () =>
          new Response("<html><title>Daily Mission - V2EX</title><body>页面里没有入口</body></html>", { status: 200 })
      )
    )
    const r = await runV2exAll(env)
    expect(r.results[0].state).toBe("error")
    expect(r.results[0].msg).toContain("没有找到领取入口")
    expect(r.results[0].msg).toContain("HTTP 200")
    expect(r.results[0].msg).toContain("Daily Mission - V2EX")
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
        return new Response(JSON.stringify({ status: 200, body: "每日登录奖励已领取" }), { status: 200 })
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

  it("带 TOTP 密钥添加账号：密文不回显明文密钥", async () => {
    const env: any = makeEnv()
    const r: any = await addV2ex(env, "a=1", "主号", "GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ")
    const raw = env.data.store.get("v2ex:acct:" + r.id)!
    expect(raw).not.toContain("GEZDGNBV")
    expect((await listV2ex(env)).accounts[0].label).toBe("主号")
  })

  it("给已有账号补 TOTP 密钥：密文不回显，可清除，账号不存在时报错", async () => {
    const env: any = makeEnv()
    const r: any = await addV2ex(env, "a=1", "主号")
    expect(await setV2exTotp(env, r.id, "GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ")).toEqual({ ok: true })
    const raw = env.data.store.get("v2ex:acct:" + r.id)!
    expect(raw).not.toContain("GEZDGNBV")
    // 密钥留空表示清除
    expect(await setV2exTotp(env, r.id, "  ")).toEqual({ ok: true })
    expect(await setV2exTotp(env, "nope", "x")).toEqual({ error: "账号不存在" })
  })

  it("到账数与连续天数从领取落地页读取，结果带 credit 供通知写「+N 积分」", async () => {
    const env = makeEnv()
    await addV2ex(env, "a=1", "主号")
    let n = 0
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        n++
        if (n === 1)
          return new Response(
            `<input type="button" value="领取 28 铜币" onclick="location.href = '/mission/daily/redeem?once=777';">`,
            { status: 200 }
          )
        if (n === 2)
          return new Response("<html><body>已成功领取每日登录奖励 28 铜币 已连续登录 12 天</body></html>", { status: 200 })
        return new Response("当前账户余额 5 336", { status: 200 })
      })
    )

    const r = await runV2exAll(env)
    expect(r.results[0]).toMatchObject({ state: "checked", credit: 28, gold: 5, copper: 336 })
    expect(r.results[0].msg).toContain("+28 铜币")
    expect(r.results[0].msg).toContain("已连续登录 12 天")
    expect(outcomeLine(r.results[0])).toBe("+28 积分 · 余额 5 金币 336 铜币")
  })

  it("领取请求被拦截时，用余额页里今天的发放记录兜底确认到账", async () => {
    const env = makeEnv()
    await addV2ex(env, "a=1", "主号")
    const today = new Date(Date.now() + 8 * 3600e3).toISOString().slice(0, 10).replace(/-/g, "")
    let n = 0
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        n++
        if (n === 1)
          return new Response(`<a href="/mission/daily/redeem?once=888">领取</a>`, { status: 200 })
        if (n === 2) return new Response("<html><title>Just a moment...</title></html>", { status: 403 })
        // 复查任务页：也不是已领取（比如同样被拦）
        if (n === 3) return new Response("<html><body>每日任务</body></html>", { status: 200 })
        return new Response(`当前账户余额 5 336 ${today} 的每日登录奖励 28 铜币`, { status: 200 })
      })
    )

    const r = await runV2exAll(env)
    expect(r.results[0]).toMatchObject({ state: "checked", credit: 28 })
    expect(r.results[0].msg).toContain("余额页确认到账 28 铜币")
  })

  it("余额页是金币、银币、铜币三个数时，铜币取最后一个", async () => {
    const env = makeEnv()
    await addV2ex(env, "a=1", "主号")
    let n = 0
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        n++
        if (n === 1) return new Response("每日登录奖励已领取", { status: 200 })
        // 与真实页面同构：余额区是 balance_area bigger 里的金币、银币、铜币
        return new Response(
          `<div class="balance_area bigger"><a href="/my/wallet">1</a> 金币 <span>2</span> 银币 <span>3</span> 铜币</div>`,
          { status: 200 }
        )
      })
    )

    await runV2exAll(env)
    const acct = (await listV2ex(env)).accounts[0]
    expect(acct.gold).toBe(1)
    expect(acct.copper).toBe(3)
  })

  it("添加账号时把 Cookie 精简到 v2ex 用到的键", async () => {
    const env = makeEnv()
    await addV2ex(env, "PB3_SESSION=abc; A2=2:xyz; _ga=GA1.2.3; theme=dark", "主号")
    const cookies: string[] = []
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url: any, init: any) => {
        cookies.push(String(new Headers(init.headers).get("cookie")))
        return new Response("每日登录奖励已领取", { status: 200 })
      })
    )

    await runV2exAll(env)
    expect(cookies[0]).toBe("PB3_SESSION=abc; A2=2:xyz")
  })

  it("任务页里只有纯数字 once 时也能兜底构造领取地址", async () => {
    const env = makeEnv()
    await addV2ex(env, "a=1", "主号")
    const urls: string[] = []
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: any) => {
        const u = String(url)
        urls.push(u)
        if (u.includes("/redeem")) return new Response("ok", { status: 200 })
        if (urls.length === 1) return new Response(`<a href="/signout?once=999">退出</a>`, { status: 200 })
        return new Response("每日登录奖励已领取", { status: 200 })
      })
    )

    const r = await runV2exAll(env)
    expect(r.results[0].msg).toContain("领取成功")
    expect(urls[1]).toBe("https://www.v2ex.com/mission/daily/redeem?once=999")
  })
})

describe("v2ex 两步验证", () => {
  const twoFactorPage =
    `<html><head><title>V2EX › 两步验证登录</title></head><body>` +
    `<form method="post" action="/2fa"><input type="hidden" value="tf111" name="once"><input type="number" name="code" value=""></form></body></html>`
  const missionPage =
    `<html><head><title>V2EX › 每日任务</title></head><body>` +
    `<input type="button" class="super normal button" value="领取 28 铜币" onclick="location.href = '/mission/daily/redeem?once=2fa777';"></body></html>`
  const SECRET = "GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ"

  it("账号要求两步验证且没填 TOTP 密钥时，报错给出明确指引", async () => {
    const env = makeEnv()
    await addV2ex(env, "a=1", "主号")
    vi.stubGlobal("fetch", vi.fn(async () => new Response(twoFactorPage, { status: 200 })))
    const r = await runV2exAll(env)
    expect(r.results[0].state).toBe("error")
    expect(r.results[0].msg).toContain("两步验证")
    expect(r.results[0].msg).toContain("TOTP")
  })

  it("填了 TOTP 密钥时自动提交动态码过验证，并完成签到", async () => {
    const env = makeEnv()
    await addV2ex(env, "a=1", "主号", SECRET)
    const posts: string[] = []
    let twoFactorDone = false
    let missionAfter2fa = 0
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: any, init: any) => {
        const u = String(url)
        if (u.includes("/2fa")) {
          posts.push(String(init?.body || ""))
          twoFactorDone = true
          return new Response("<html><title>V2EX › 首页</title></html>", { status: 200 })
        }
        if (u.includes("/redeem")) return new Response("ok", { status: 200 })
        if (u.includes("/balance")) return new Response("当前账户余额 5 6", { status: 200 })
        // 任务页：过验证前的访问都要求两步验证；过验证后第一次是任务页，其后是复查
        if (!twoFactorDone) return new Response(twoFactorPage, { status: 200 })
        missionAfter2fa++
        if (missionAfter2fa === 1) return new Response(missionPage, { status: 200 })
        return new Response("每日登录奖励已领取", { status: 200 })
      })
    )

    const r = await runV2exAll(env)
    expect(r.results[0]).toMatchObject({ state: "checked", msg: "每日登录奖励领取成功" })
    // 动态码提交了一次：带 once 与 6 位数字 code，地址是任务页表单里的 /2fa
    expect(posts).toHaveLength(1)
    expect(posts[0]).toContain("once=tf111")
    expect(posts[0]).toMatch(/code=\d{6}/)
  })

  it("动态码不对时报验证未通过，不误报页面调整", async () => {
    const env = makeEnv()
    await addV2ex(env, "a=1", "主号", SECRET)
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: any, init: any) => {
        if (String(url).includes("/2fa")) return new Response(twoFactorPage, { status: 200 })
        return new Response(twoFactorPage, { status: 200 })
      })
    )
    const r = await runV2exAll(env)
    expect(r.results[0].state).toBe("error")
    expect(r.results[0].msg).toContain("两步验证没有通过")
  })

  it("两步验证提交被防护拦截时，报拦截原因并不再换时间窗空试", async () => {
    const env = makeEnv()
    await addV2ex(env, "a=1", "主号", SECRET)
    let gets = 0
    let posts = 0
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: any) => {
        const u = String(url)
        if (u.includes("/2fa")) {
          posts++
          return new Response("<html><title>Just a moment...</title></html>", { status: 429 })
        }
        gets++
        return new Response(twoFactorPage, { status: 200 })
      })
    )

    const r = await runV2exAll(env)
    // 429 走了退避重试（同一时间窗内 3 次提交）；任务页是 redeem 初始 1 次 + 时间窗尝试前 1 次，没换窗口
    expect(posts).toBe(3)
    expect(gets).toBe(2)
    expect(r.results[0].state).toBe("error")
    expect(r.results[0].msg).toContain("两步验证提交")
    expect(r.results[0].msg).toContain("429")
    expect(r.results[0].msg).toContain("防护拦截")
    expect(r.results[0].msg).not.toContain("动态码都被拒绝")
  })

  it("手机时间有偏差时，自动改用相邻时间窗的动态码重试", async () => {
    const env = makeEnv()
    await addV2ex(env, "a=1", "主号", SECRET)
    const posts: string[] = []
    let missionAfter = 0
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: any, init: any) => {
        const u = String(url)
        if (u.includes("/2fa")) {
          posts.push(String(init?.body || ""))
          // 前两个时间窗的码都被拒，第三个（相邻窗口）才通过
          return new Response(posts.length < 3 ? twoFactorPage : "<html><title>V2EX › 首页</title></html>", {
            status: 200,
          })
        }
        if (u.includes("/redeem")) return new Response("ok", { status: 200 })
        if (u.includes("/balance")) return new Response("当前账户余额 5 6", { status: 200 })
        // 过验证前都要求两步验证；通过后第一次是任务页，其后是复查
        if (posts.length < 3) return new Response(twoFactorPage, { status: 200 })
        missionAfter++
        if (missionAfter === 1) return new Response(missionPage, { status: 200 })
        return new Response("每日登录奖励已领取", { status: 200 })
      })
    )

    const r = await runV2exAll(env)
    expect(r.results[0]).toMatchObject({ state: "checked", msg: "每日登录奖励领取成功" })
    expect(posts).toHaveLength(3)
    // 三次提交用的是三个不同的动态码（当前、上一个、下一个时间窗）
    const codes = posts.map((b) => (b.match(/code=(\d{6})/) || [])[1])
    expect(new Set(codes).size).toBe(3)
  })

  it("两步验证流程续住会话 Cookie：页面下发的 Set-Cookie 随后续请求带上", async () => {
    const env = makeEnv()
    await addV2ex(env, "a=1", "主号", SECRET)
    const postCookies: string[] = []
    let posted = false
    let missionAfter = 0
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: any, init: any) => {
        const u = String(url)
        if (u.includes("/2fa")) {
          postCookies.push(String(new Headers(init.headers).get("cookie")))
          posted = true
          return new Response("<html><title>V2EX › 首页</title></html>", { status: 200 })
        }
        if (u.includes("/redeem")) return new Response("ok", { status: 200 })
        if (u.includes("/balance")) return new Response("当前账户余额 5 6", { status: 200 })
        // 过验证前的任务页都要求两步验证，并下发中间态会话 Cookie（如 A2O）
        if (!posted) {
          const res = new Response(twoFactorPage, { status: 200 })
          res.headers.append("Set-Cookie", "A2O=pending123; Path=/")
          return res
        }
        missionAfter++
        if (missionAfter === 1) return new Response(missionPage, { status: 200 })
        return new Response("每日登录奖励已领取", { status: 200 })
      })
    )

    const r = await runV2exAll(env)
    expect(r.results[0]).toMatchObject({ state: "checked" })
    // 提交动态码时带上了页面下发的中间态 Cookie——少了它 v2ex 会拒绝验证
    expect(postCookies[0]).toContain("A2O=pending123")
  })

  it("两步验证提交返回 302 时，接住下发的新会话 Cookie 再跟随", async () => {
    const env = makeEnv()
    await addV2ex(env, "a=1", "主号", SECRET)
    let verifiedGets = 0
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: any, init: any) => {
        const u = String(url)
        const cookie = String(new Headers(init.headers).get("cookie") || "")
        if (u.includes("/2fa")) return new Response(null, { status: 302, headers: { Location: "/", "Set-Cookie": "A2O=fresh456; Path=/" } })
        if (u.includes("/redeem")) return new Response("ok", { status: 200 })
        if (u.includes("/balance")) return new Response("当前账户余额 5 6", { status: 200 })
        // 通过验证（带上新 Cookie）后才给正常任务页，否则一直要求两步验证
        if (cookie.includes("A2O=fresh456")) {
          verifiedGets++
          if (verifiedGets === 1) return new Response(missionPage, { status: 200 })
          return new Response("每日登录奖励已领取", { status: 200 })
        }
        return new Response(twoFactorPage, { status: 200 })
      })
    )

    const r = await runV2exAll(env)
    expect(verifiedGets).toBeGreaterThanOrEqual(2)
    expect(r.results[0]).toMatchObject({ state: "checked" })
  })

  it("TOTP 密钥粘成 otpauth:// 链接时自动提取 secret", async () => {
    const env = makeEnv()
    await addV2ex(env, "a=1", "主号", `otpauth://totp/V2EX:jetsung?secret=${SECRET}&issuer=V2EX`)
    let n = 0
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: any) => {
        const u = String(url)
        n++
        if (u.includes("/2fa")) return new Response("<html><title>V2EX › 首页</title></html>", { status: 200 })
        if (u.includes("/redeem")) return new Response("ok", { status: 200 })
        if (u.includes("/balance")) return new Response("当前账户余额 5 6", { status: 200 })
        // 初始任务页与时间窗重试里的任务页都要求验证，过验证后先给任务页再给已领取
        if (n <= 2) return new Response(twoFactorPage, { status: 200 })
        if (n === 3) return new Response(missionPage, { status: 200 })
        return new Response("每日登录奖励已领取", { status: 200 })
      })
    )

    const r = await runV2exAll(env)
    // 该用例的重点是 otpauth 链接能当密钥用：领取落地页无确认信息，复查确认为已领取
    expect(r.results[0]).toMatchObject({ state: "checked" })
    expect(["每日登录奖励领取成功", "每日登录奖励已领取"]).toContain(r.results[0].msg)
  })

  it("诊断接口：给出服务器时间与前后各两个时间窗的动态码，不回显密钥", async () => {
    const env: any = makeEnv()
    const added: any = await addV2ex(env, "a=1", "主号", SECRET)
    // 账号不存在、未配密钥时报错
    expect(await previewV2exTotp(env, "nope")).toEqual({ error: "账号不存在" })
    const bare: any = await addV2ex(env, "a=2", "无密钥")
    expect(await previewV2exTotp(env, bare.id)).toEqual({ error: "这个账号没有配置 TOTP 密钥" })

    const r: any = await previewV2exTotp(env, added.id)
    expect(r.label).toBe("主号")
    expect(r.period).toBe(30)
    expect(r.serverTime).toMatch(/^\d{4}-\d{2}-\d{2}T/)
    expect(r.bjTime).toContain("(UTC+8)")
    expect(r.windows).toHaveLength(5)
    expect(r.windows.map((w: any) => w.offset)).toEqual([-2, -1, 0, 1, 2])
    for (const w of r.windows) expect(w.code).toMatch(/^\d{6}$/)
    // 当前窗口的码与按密钥直接计算的一致
    expect(r.windows[2].code).toBe(await totpNow(SECRET))
    // 相邻窗口的码互不相同
    expect(new Set(r.windows.map((w: any) => w.code)).size).toBe(5)
    // 整个返回里不出现密钥明文
    expect(JSON.stringify(r)).not.toContain(SECRET)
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
