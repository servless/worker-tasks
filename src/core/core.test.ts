import { afterEach, describe, expect, it, vi } from "vitest"
import { b64encode, b64decode, randomBytes, sealRecord, openRecord, decodeMasterKey, safeEqual, deriveKeyFromPassword } from "./crypto"
import { kvScope, kvFor, missingKV } from "./kv"
import { json, htmlResponse, readBody, fetchJson } from "./http"
import { requireAdmin, requireCron, requireRun } from "./auth"
import { bjDay, bjHour, bjStamp, sameBjDay } from "./time"
import { fetchText, FETCH_TIMEOUT_MS } from "./proxy"
import { outcomeLine } from "./outcome"

const MASTER = b64encode(randomBytes(32))

afterEach(() => vi.unstubAllGlobals())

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

describe("crypto", () => {
  it("base64 往返", () => {
    const bytes = randomBytes(32)
    expect(Array.from(b64decode(b64encode(bytes)))).toEqual(Array.from(bytes))
  })

  it("加密后能解开，且 KV 中不是明文", async () => {
    const sealed = await sealRecord(MASTER, "trae-signin/v1/account", { token: "secret-value" })
    expect(sealed).not.toContain("secret-value")
    const opened = await openRecord<any>(MASTER, "trae-signin/v1/account", sealed)
    expect(opened.token).toBe("secret-value")
  })

  it("相同内容两次加密的密文不同（独立 salt/iv）", async () => {
    const a = await sealRecord(MASTER, "trae-signin/v1/account", { x: 1 })
    const b = await sealRecord(MASTER, "trae-signin/v1/account", { x: 1 })
    expect(a).not.toBe(b)
  })

  it("不同 info 无法解开", async () => {
    const sealed = await sealRecord(MASTER, "trae-signin/v1/account", { x: 1 })
    await expect(openRecord(MASTER, "qoder-signin/v1/account", sealed)).rejects.toBeTruthy()
  })

  it("主密钥缺失或长度错误时报错", () => {
    expect(() => decodeMasterKey("")).toThrow("缺少 MASTER_KEY")
    expect(() => decodeMasterKey(b64encode(randomBytes(16)))).toThrow("32 字节")
  })

  it("主密钥格式不对时，报错点名常见原因", () => {
    const good = b64encode(randomBytes(32))
    // 首尾的空白不计
    expect(decodeMasterKey(`  ${good}\n`)).toHaveLength(32)
    // 粘贴时带上了引号（英文或中文的）
    expect(() => decodeMasterKey(`"${good}"`)).toThrow("值两端多了引号")
    expect(() => decodeMasterKey(`“${good}”`)).toThrow("值两端多了引号")
    // 粘贴的是配置文件里的整行
    expect(() => decodeMasterKey(`MASTER_KEY=${good}`)).toThrow("只填等号后面的值")
    // 其余解不开的：URL 安全写法、普通口令、字符数不对
    for (const bad of ["-".repeat(43) + "=", "my-master-password", good + "A", good.slice(0, 41)]) {
      expect(() => decodeMasterKey(bad), bad).toThrow("MASTER_KEY 不是合法 base64：应是 44 个字符")
    }
  })

  it("恒定时间比较", () => {
    expect(safeEqual("abc", "abc")).toBe(true)
    expect(safeEqual("abc", "abd")).toBe(false)
    expect(safeEqual("abc", "abcd")).toBe(false)
  })

  it("口令派生：同参数结果相同，salt 或迭代次数不同则不同", async () => {
    const salt = randomBytes(16)
    const a = await deriveKeyFromPassword("correct horse", salt, 1000)
    const b = await deriveKeyFromPassword("correct horse", salt, 1000)
    expect(a).toHaveLength(32)
    expect(b64encode(a)).toBe(b64encode(b))

    const otherSalt = await deriveKeyFromPassword("correct horse", randomBytes(16), 1000)
    expect(b64encode(otherSalt)).not.toBe(b64encode(a))
    const otherRounds = await deriveKeyFromPassword("correct horse", salt, 2000)
    expect(b64encode(otherRounds)).not.toBe(b64encode(a))
  })
})

describe("kv", () => {
  it("前缀隔离：视图只能看到自己的键", async () => {
    const kv = fakeKV()
    const trae = kvScope(kv, "trae:")
    const wb = kvScope(kv, "wb:")
    await trae.put("a", "1")
    await wb.put("a", "2")
    expect(await trae.get("a")).toBe("1")
    expect(await wb.get("a")).toBe("2")
    expect((await trae.list()).keys.map((k) => k.name)).toEqual(["a"])
    expect([...kv.store.keys()].sort()).toEqual(["trae:a", "wb:a"])
  })

  it("绑定名只认 data：只绑了别的名字按未绑定处理", async () => {
    const a = fakeKV()
    const b = fakeKV()
    await kvFor({ data: a, KV: b }, "x:").put("k", "v")
    expect(await a.get("x:k")).toBe("v")
    expect(await b.get("x:k")).toBeNull()

    const onlyOtherName = kvFor({ KV: b }, "x:")
    expect(() => onlyOtherName.get("k")).toThrow("变量名填 data")
  })

  it("缺少 KV 时给出可读错误", () => {
    expect(() => kvFor({}, "x:").get("k")).toThrow("未绑定 KV")
    expect(() => missingKV("未绑定 KV").put("k", "v")).toThrow("未绑定 KV")
  })
})

describe("http", () => {
  it("json 响应带 no-store", async () => {
    const res = json({ ok: true })
    expect(res.status).toBe(200)
    expect(res.headers.get("Cache-Control")).toBe("no-store")
    expect(await res.json()).toEqual({ ok: true })
  })

  it("htmlResponse 返回 HTML", async () => {
    const res = htmlResponse("<p>hi</p>")
    expect(res.headers.get("Content-Type")).toContain("text/html")
    expect(await res.text()).toBe("<p>hi</p>")
  })

  it("readBody 对非法 JSON 返回空对象", async () => {
    const req = new Request("http://x", { method: "POST", body: "not-json" })
    expect(await readBody(req)).toEqual({})
  })

  it("fetchJson：GET 不带 Content-Type 与请求体，POST 带 application/json", async () => {
    const calls: any[] = []
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url: string, init: any = {}) => {
        calls.push(init)
        return new Response("{}", { status: 200 })
      })
    )

    await fetchJson("http://x/a", { method: "GET" })
    await fetchJson("http://x/b", { method: "POST", body: { k: 1 } })

    expect(new Headers(calls[0].headers).has("Content-Type")).toBe(false)
    expect(calls[0].body).toBeUndefined()
    expect(new Headers(calls[1].headers).get("Content-Type")).toBe("application/json")
    expect(calls[1].body).toBe(JSON.stringify({ k: 1 }))
  })

  it("fetchJson：返回值带原始响应，能读到 Set-Cookie", async () => {
    const headers = new Headers()
    headers.append("Set-Cookie", "access_token=at-1; Path=/; HttpOnly")
    headers.append("Set-Cookie", "refresh_token=rt-1; Path=/; HttpOnly")
    vi.stubGlobal("fetch", vi.fn(async () => new Response("{}", { status: 200, headers })))

    const r = await fetchJson("http://x/a", { method: "POST", body: {} })

    expect(r.response.headers.getSetCookie()).toHaveLength(2)
    expect(r.response.headers.getSetCookie()[0]).toContain("access_token=at-1")
    expect(r.status).toBe(200)
  })

  it("fetchJson：POST 无正文不带 Content-Type，表单正文用调用方给的 Content-Type", async () => {
    const calls: any[] = []
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url: string, init: any = {}) => {
        calls.push(init)
        return new Response("{}", { status: 200 })
      })
    )

    // 连同上一条用例里的 GET 与 JSON 正文，这里凑齐 AtomGit 模块用到的四种请求形态
    await fetchJson("http://x/a", { method: "POST" })
    await fetchJson("http://x/b", {
      method: "POST",
      body: "refresh_token=rt-1",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
    })

    // 没有正文的 POST 与 GET 一样不声明类型
    expect(new Headers(calls[0].headers).has("Content-Type")).toBe(false)
    expect(calls[0].body).toBeUndefined()
    // 表单：调用方的 Content-Type 盖掉默认的 application/json，字符串正文原样发出
    expect(new Headers(calls[1].headers).get("Content-Type")).toBe("application/x-www-form-urlencoded")
    expect(calls[1].body).toBe("refresh_token=rt-1")
  })
})

describe("auth", () => {
  const env = { ADMIN_TOKEN: "admin", CRON_SECRET: "cron" }

  it("管理口令正确才放行", () => {
    const ok = requireAdmin(new Request("http://x", { headers: { "X-Admin-Token": "admin" } }), env)
    expect(ok.ok).toBe(true)
    const bad = requireAdmin(new Request("http://x", { headers: { "X-Admin-Token": "no" } }), env)
    expect(bad.ok).toBe(false)
    expect(bad.res!.status).toBe(401)
  })

  it("未配置管理口令返回 500", () => {
    const r = requireAdmin(new Request("http://x"), {})
    expect(r.ok).toBe(false)
    expect(r.res!.status).toBe(500)
  })

  it("调度口令优先 CRON_SECRET，未配置回落到 ADMIN_TOKEN", () => {
    const a = requireCron(new Request("http://x?key=cron"), env)
    expect(a.ok).toBe(true)
    const b = requireCron(new Request("http://x?key=admin"), { ADMIN_TOKEN: "admin" })
    expect(b.ok).toBe(true)
    const c = requireCron(new Request("http://x"), {})
    expect(c.ok).toBe(false)
    expect(c.res!.status).toBe(500)
  })

  it("执行口令：ADMIN_TOKEN 或 CRON_SECRET 任一即可", () => {
    expect(requireRun(new Request("http://x", { headers: { "X-Admin-Token": "admin" } }), env).ok).toBe(true)
    expect(requireRun(new Request("http://x", { headers: { "X-Cron-Secret": "cron" } }), env).ok).toBe(true)
    // 外壳驱动平台模块时只带 X-Admin-Token，值可能是两个口令中的任一个
    expect(requireRun(new Request("http://x", { headers: { "X-Admin-Token": "cron" } }), env).ok).toBe(true)
    expect(requireRun(new Request("http://x", { headers: { Authorization: "Bearer cron" } }), env).ok).toBe(true)
    expect(requireRun(new Request("http://x?token=admin"), env).ok).toBe(true)
  })

  it("执行口令：都未配置返回 500，都不匹配返回 401", () => {
    const none = requireRun(new Request("http://x"), {})
    expect(none.ok).toBe(false)
    expect(none.res!.status).toBe(500)

    const bad = requireRun(new Request("http://x", { headers: { "X-Admin-Token": "nope" } }), env)
    expect(bad.ok).toBe(false)
    expect(bad.res!.status).toBe(401)
  })
})

describe("time", () => {
  it("北京时间日期按 +8 计算", () => {
    // UTC 2026-12-04 16:30 = 北京 2026-12-05 00:30
    const ms = Date.UTC(2026, 11, 4, 16, 30)
    expect(bjDay(ms)).toBe("2026-12-05")
    expect(bjHour(ms)).toBe(0)
    expect(sameBjDay(ms, Date.UTC(2026, 11, 5, 15, 59))).toBe(true)
    expect(sameBjDay(ms, Date.UTC(2026, 11, 5, 16, 1))).toBe(false)
  })

  it("格式化带 +08:00", () => {
    const ms = Date.UTC(2026, 11, 4, 16, 30)
    expect(bjStamp(ms)).toBe("2026-12-05 00:30:00")
  })
})

describe("fetchText 的 15 秒超时", () => {
  it("直连与桥接请求都带上超时信号", async () => {
    const signals: unknown[] = []
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url: any, init: any) => {
        signals.push(init.signal)
        return new Response("ok", { status: 200 })
      })
    )
    await fetchText("https://example.com/mission/daily", {}, {})
    await fetchText("https://example.com/mission/daily", {}, { PROXY_BRIDGE: "http://127.0.0.1:8788/" })
    expect(signals).toHaveLength(2)
    for (const s of signals) expect(s).toBeInstanceOf(AbortSignal)
    expect(FETCH_TIMEOUT_MS).toBe(15000)
  })

  it("超时被翻译成可读的错误，而不是英文的 aborted", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        throw Object.assign(new Error("The operation was aborted due to timeout"), { name: "TimeoutError" })
      })
    )
    await expect(fetchText("https://example.com/mission/daily", {}, {})).rejects.toThrow(
      "请求超时：15 秒内没有收到响应"
    )
  })
})

describe("结果行文案：通知里一个账号的那一行，七个平台一个写法", () => {
  it("本轮签成写「+N 积分 · 余额 X」", () => {
    expect(outcomeLine({ state: "checked", msg: "+50 积分 · 余额 50", credit: 50, credits: 50 })).toBe("+50 积分 · 余额 50")
  })

  it("当天已签写「已签 · 余额 X」；强制重跑的账号没有新到账（credit 是 null），同样写「已签」", () => {
    expect(outcomeLine({ state: "already", msg: "今日已签", credits: 80 })).toBe("已签 · 余额 80")
    expect(outcomeLine({ state: "skipped", msg: "今日已完成", credits: 80 })).toBe("已签 · 余额 80")
    expect(outcomeLine({ state: "checked", msg: "+50 积分 · 余额 30", credit: null, credits: 30 })).toBe("已签 · 余额 30")
  })

  it("平台给不出到账数时写「已领取」：credit 字段不存在是「不知道到账多少」，与 null「本轮没有新到账」是两种意思", () => {
    expect(outcomeLine({ state: "checked", msg: "已领取今日奖励", credits: 1200 })).toBe("已领取 · 余额 1200")
    expect(outcomeLine({ state: "checked", msg: "每日登录奖励领取成功" })).toBe("已领取")
  })

  it("平台给不出的项不写，不估算", () => {
    // Qoder 的接口不返回余额
    expect(outcomeLine({ state: "checked", msg: "领取成功 +50 credits", credit: 50 })).toBe("+50 积分")
    expect(outcomeLine({ state: "skipped", msg: "今日已完成" })).toBe("已签")
    // 余额不是合法数字时不写余额
    expect(outcomeLine({ state: "checked", credit: 50, credits: Number.NaN })).toBe("+50 积分")
    expect(outcomeLine({ state: "already", credits: null })).toBe("已签")
  })

  it("v2ex 的余额写金币数与铜币数", () => {
    expect(outcomeLine({ state: "checked", msg: "x", gold: 12, copper: 340 })).toBe("已领取 · 余额 12 金币 340 铜币")
    expect(outcomeLine({ state: "already", gold: 0, copper: 5 })).toBe("已签 · 余额 0 金币 5 铜币")
  })

  it("失败或还在等平台的，直接写平台那边的说明；没有说明时写状态", () => {
    for (const state of ["error", "token_dead", "rate", "cooldown", "pending", "wait"]) {
      expect(outcomeLine({ state, msg: "原因", credits: 50 }), state).toBe("原因")
    }
    expect(outcomeLine({ state: "error", msg: "  " })).toBe("error")
  })

  it("平台已经按统一写法组织好的整行说明原样使用（AtomGit 要点名失败的步骤）", () => {
    const text = "分享失败：平台未确认完成 · +27 积分 · 余额 1137"
    expect(outcomeLine({ state: "error", msg: "x", text })).toBe(text)
  })

  it("积分数写成一致的样子：整数不带小数，有小数时最多两位", () => {
    expect(outcomeLine({ state: "checked", credit: 12.5, credits: 1234.567 })).toBe("+12.5 积分 · 余额 1234.57")
    expect(outcomeLine({ state: "checked", credit: 50, credits: 50 })).toBe("+50 积分 · 余额 50")
  })
})
