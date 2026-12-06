import { afterEach, describe, expect, it, vi } from "vitest"
import worker from "../index"
import { vaultFor, type Platform } from "../vault"
import { b64encode, b64urlEncode, randomBytes } from "../core/crypto"
import { outcomeLine } from "../core/outcome"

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
    ADMIN_TOKEN: "admin",
    CRON_SECRET: "cron",
  }
}

const ctx = { waitUntil() {} }
const HEADERS = { "X-Admin-Token": "admin", "Content-Type": "application/json" }

type Route = { status?: number; body?: any }

function mockFetch(routes: (url: URL, init: any) => Route | null) {
  const fn = vi.fn(async (input: any, init: any = {}) => {
    const url = new URL(typeof input === "string" ? input : input.url)
    const r = routes(url, init)
    if (!r) return new Response("{}", { status: 404, headers: { "Content-Type": "application/json" } })
    const body = typeof r.body === "string" ? r.body : JSON.stringify(r.body ?? {})
    return new Response(body, { status: r.status ?? 200, headers: { "Content-Type": "application/json" } })
  })
  vi.stubGlobal("fetch", fn)
  return fn
}

async function run(platform: string, env: any) {
  const res = await worker.fetch(
    new Request(`http://x/${platform}/api/run`, { method: "POST", headers: HEADERS, body: "{}" }),
    env,
    ctx
  )
  return (await res.json()) as any
}

function expiredJwt(): string {
  const payload = b64urlEncode(new TextEncoder().encode(JSON.stringify({ exp: Math.floor(Date.now() / 1000) - 3600 })))
  return `header.${payload}.sig`
}

afterEach(() => {
  vi.unstubAllGlobals()
})

describe("Trae 签到状态机", () => {
  async function seed(extra: any = {}) {
    const env = makeEnv()
    const v = vaultFor(env, "trae")
    await v.put({ id: "t1", label: "主号", createdAt: 1, accessToken: "fake-token", lastState: "new", ...extra })
    await v.saveIndex([{ id: "t1", label: "主号", createdAt: 1 }])
    return env
  }

  it("签到成功并回查到账", async () => {
    mockFetch((url) => {
      if (url.pathname.includes("checkin_credits/claim")) return { body: { code: 0, data: { points: 50 } } }
      if (url.pathname.includes("checkin_credits/status")) return { body: { checked_in: true, credits: 120 } }
      if (url.pathname.includes("entitlement_list")) {
        return { body: { data: { usage_summary: { total_amount: 200, consumed_amount: 50 } } } }
      }
      return null
    })
    const env = await seed()
    const data = await run("trae", env)
    expect(data.results[0].state).toBe("checked")
    // 结果说明带单位「积分」；控制台「本次」列用的是同一个数
    expect(data.results[0].msg).toBe("+50 积分")
    // 通知用的两个字段：本轮到账的积分与余额（余额取权益接口的 200 - 50）
    expect(data.results[0]).toMatchObject({ credit: 50, credits: 150 })
    expect(outcomeLine(data.results[0])).toBe("+50 积分 · 余额 150")
    const list: any = await (await worker.fetch(new Request("http://x/trae/api/list", { headers: HEADERS }), env, ctx)).json()
    expect(list.accounts[0]).toMatchObject({ lastState: "checked", lastCredit: 50 })
  })

  it("今日已签不重复提交", async () => {
    mockFetch((url) => {
      if (url.pathname.includes("checkin_credits/claim")) return { body: { code: 9095, message: "already" } }
      if (url.pathname.includes("checkin_credits/status")) return { body: { checked_in: true, credits: 80 } }
      return null
    })
    const env = await seed()
    const data = await run("trae", env)
    expect(data.results[0].state).toBe("already")
  })

  it("限流进入冷却", async () => {
    mockFetch((url) => {
      if (url.pathname.includes("checkin_credits/claim")) return { body: { code: 9074, message: "rate" } }
      return null
    })
    const env = await seed()
    const data = await run("trae", env)
    expect(data.results[0].state).toBe("rate")
  })

  it("提交成功但回查未确认进入待确认", async () => {
    mockFetch((url) => {
      if (url.pathname.includes("checkin_credits/claim")) return { body: { code: 0, data: { points: 10 } } }
      if (url.pathname.includes("checkin_credits/status")) return { body: { checked_in: false, credits: null } }
      if (url.pathname.includes("entitlement_list")) {
        return { body: { data: { usage_summary: { total_amount: 0, consumed_amount: 0 } } } }
      }
      return null
    })
    const env = await seed()
    const data = await run("trae", env)
    expect(data.results[0].state).toBe("pending")
  })

  it("refreshToken 失效标记令牌失效", async () => {
    mockFetch((url) => {
      if (url.pathname.includes("ExchangeToken")) {
        return { body: { ResponseMetadata: { Error: { Code: 20101, Message: "expired" } } } }
      }
      return null
    })
    const env = await seed({ accessToken: expiredJwt() })
    const data = await run("trae", env)
    expect(data.results[0].state).toBe("token_dead")
  })

  it("当日已完成时跳过，结果里带上次记下的余额", async () => {
    const env = await seed({
      lastOkDate: new Date(Date.now() + 8 * 3600e3).toISOString().slice(0, 10),
      credits: 80,
      totalSigned: 4,
    })
    const data = await run("trae", env)
    expect(data.results[0]).toMatchObject({ state: "skipped", credits: 80 })
    expect(outcomeLine(data.results[0])).toBe("已签 · 余额 80")
    expect(await vaultFor(env, "trae").get("t1")).toMatchObject({ totalSigned: 4, credits: 80 })
  })
})

describe("WorkBuddy 签到状态机", () => {
  async function seed(extra: any = {}) {
    const env = makeEnv()
    const v = vaultFor(env, "wb")
    await v.put({ id: "w1", label: "主号", createdAt: 1, refreshToken: "rt1", lastState: "new", ...extra })
    await v.saveIndex([{ id: "w1", label: "主号", createdAt: 1 }])
    return env
  }

  it("签到成功并写入新 refreshToken", async () => {
    mockFetch((url) => {
      if (url.pathname.includes("token/refresh")) {
        return { body: { code: 0, data: { accessToken: "at2", refreshToken: "rt2", expiresIn: 3600 } } }
      }
      if (url.pathname.includes("daily-checkin")) return { body: { code: 0, data: { credit: 100 } } }
      if (url.pathname.includes("checkin-activity-status")) {
        return { body: { code: 0, data: { streak_days: 3, total_credits: 300 } } }
      }
      return null
    })
    const env = await seed()
    const data = await run("wb", env)
    expect(data.results[0].state).toBe("checked")
    expect(data.results[0].msg).toBe("+100 积分")
    // 通知用的两个字段：本轮到账的积分与平台返回的余额
    expect(data.results[0]).toMatchObject({ credit: 100, credits: 300 })
    expect(outcomeLine(data.results[0])).toBe("+100 积分 · 余额 300")
    const saved: any = await vaultFor(env, "wb").get("w1")
    expect(saved.refreshToken).toBe("rt2")
  })

  it("今日已签：没有新到账，余额照常带回", async () => {
    mockFetch((url) => {
      if (url.pathname.includes("token/refresh")) {
        return { body: { code: 0, data: { accessToken: "at2", refreshToken: "rt2", expiresIn: 3600 } } }
      }
      if (url.pathname.includes("daily-checkin")) return { body: { code: 10001, msg: "already" } }
      if (url.pathname.includes("checkin-activity-status")) {
        return { body: { code: 0, data: { checked_in_today: true, streak_days: 4, total_credits: 400 } } }
      }
      return null
    })
    const env = await seed()
    const data = await run("wb", env)
    expect(data.results[0]).toMatchObject({ state: "already", credit: null, credits: 400 })
    expect(outcomeLine(data.results[0])).toBe("已签 · 余额 400")
  })

  it("续期被拒绝标记令牌失效", async () => {
    mockFetch((url) => {
      if (url.pathname.includes("token/refresh")) return { body: { code: 40001, msg: "invalid refresh" } }
      return null
    })
    const env = await seed()
    const data = await run("wb", env)
    expect(data.results[0].state).toBe("token_dead")
  })

  it("当日已完成时跳过，结果里带上次记下的余额", async () => {
    const env = await seed({
      lastOkDate: new Date(Date.now() + 8 * 3600e3).toISOString().slice(0, 10),
      total: 300,
      totalSigned: 2,
    })
    const data = await run("wb", env)
    expect(data.results[0]).toMatchObject({ state: "skipped", credits: 300 })
  })
})

describe("Qoder 签到状态机", () => {
  async function seed(extra: any = {}) {
    const env = makeEnv()
    const v = vaultFor(env, "qoder")
    await v.put({ id: "q1", label: "主号", createdAt: 1, refreshToken: "rt1", lastState: "new", ...extra })
    await v.saveIndex([{ id: "q1", label: "主号", createdAt: 1 }])
    return env
  }

  const claimable = {
    campaigns: [{ campaignId: "c1", claimStatus: "CLAIMABLE", actionType: "CLAIM_BENEFIT", benefit: { amount: 100 } }],
  }

  it("领取成功记录到账", async () => {
    mockFetch((url) => {
      if (url.pathname.includes("deviceToken/refresh")) {
        return { body: { data: { device_token: "at1", refresh_token: "rt2" } } }
      }
      if (url.pathname.endsWith("/campaigns")) return { body: claimable }
      if (url.pathname.includes("/claim")) return { body: { status: "CLAIMED", benefit: { amount: 100 } } }
      return null
    })
    const env = await seed()
    const data = await run("qoder", env)
    expect(data.results[0].state).toBe("checked")
    // 平台把奖励叫 credits，结果说明沿用平台的叫法；控制台「本次」列用的是下面这个数
    expect(data.results[0].msg).toBe("领取成功 +100 credits")
    // 通知用：本轮领取到的积分数；平台不返回余额，所以结果里没有余额
    expect(data.results[0]).toMatchObject({ credit: 100 })
    expect(data.results[0].credits).toBeUndefined()
    expect(outcomeLine(data.results[0])).toBe("+100 积分")
    const list: any = await (await worker.fetch(new Request("http://x/qoder/api/list", { headers: HEADERS }), env, ctx)).json()
    expect(list.accounts[0]).toMatchObject({ lastState: "checked", lastCredit: 100 })
  })

  it("零条活动显示无可领", async () => {
    mockFetch((url) => {
      if (url.pathname.includes("deviceToken/refresh")) {
        return { body: { data: { device_token: "at1", refresh_token: "rt2" } } }
      }
      if (url.pathname.endsWith("/campaigns")) return { body: { campaigns: [] } }
      return null
    })
    const env = await seed()
    const data = await run("qoder", env)
    expect(data.results[0].state).toBe("wait")
    expect(data.results[0].msg).toContain("0 条")
  })

  it("活动已领标记已领取", async () => {
    mockFetch((url) => {
      if (url.pathname.includes("deviceToken/refresh")) {
        return { body: { data: { device_token: "at1", refresh_token: "rt2" } } }
      }
      if (url.pathname.endsWith("/campaigns")) {
        return { body: { campaigns: [{ campaignId: "c1", claimStatus: "CLAIMED", actionType: "CLAIM_BENEFIT" }] } }
      }
      return null
    })
    const env = await seed()
    const data = await run("qoder", env)
    expect(data.results[0].state).toBe("already")
  })

  it("限流设置冷却", async () => {
    mockFetch((url) => {
      if (url.pathname.includes("deviceToken/refresh")) {
        return { body: { data: { device_token: "at1", refresh_token: "rt2" } } }
      }
      if (url.pathname.endsWith("/campaigns")) return { status: 429, body: { message: "rate" } }
      return null
    })
    const env = await seed()
    const data = await run("qoder", env)
    expect(data.results[0].state).toBe("error")
    const saved: any = await vaultFor(env, "qoder").get("q1")
    expect(saved.cooldownUntil).toBeGreaterThan(Date.now())
  })

  it("列表与诊断不返回令牌", async () => {
    const env = await seed()
    const list = await worker.fetch(
      new Request("http://x/qoder/api/list", { headers: { "X-Admin-Token": "admin" } }),
      env,
      ctx
    )
    const text = await list.text()
    expect(text).not.toContain("rt1")
    expect(text).not.toContain("accessToken")
  })
})

describe("停用的账号不执行（Trae / WorkBuddy / Qoder）", () => {
  const claimable = {
    campaigns: [{ campaignId: "c1", claimStatus: "CLAIMABLE", actionType: "CLAIM_BENEFIT", benefit: { amount: 100 } }],
  }
  /** 账号记录的形状：凭据里带上账号 id，用来核对发往平台的请求带的是谁的凭据 */
  const cred = (id: string) => `cred-${id}`
  /** 每个平台：账号记录、能让签到成功的平台响应、重新启用后应当沿用的累计字段 */
  const CASES: {
    platform: string
    account: (id: string, extra?: any) => any
    routes: (url: URL) => Route | null
    totals: (acct: any) => number[]
    expectedTotals: number[]
  }[] = [
    {
      platform: "trae",
      account: (id, extra = {}) =>
        ({ id, label: id, createdAt: 1, accessToken: cred(id), lastState: "new", totalSigned: 5, totalCredit: 500, ...extra }),
      routes: (url) => {
        if (url.pathname.includes("checkin_credits/claim")) return { body: { code: 0, data: { points: 50 } } }
        if (url.pathname.includes("checkin_credits/status")) return { body: { checked_in: true, credits: 120 } }
        if (url.pathname.includes("entitlement_list")) {
          return { body: { data: { usage_summary: { total_amount: 200, consumed_amount: 50 } } } }
        }
        return null
      },
      totals: (a) => [a.totalSigned, a.totalCredit],
      expectedTotals: [6, 550],
    },
    {
      platform: "wb",
      account: (id, extra = {}) =>
        ({ id, label: id, createdAt: 1, refreshToken: cred(id), lastState: "new", totalSigned: 5, ...extra }),
      routes: (url) => {
        if (url.pathname.includes("token/refresh")) {
          return { body: { code: 0, data: { accessToken: "at2", refreshToken: "rt2", expiresIn: 3600 } } }
        }
        if (url.pathname.includes("daily-checkin")) return { body: { code: 0, data: { credit: 100 } } }
        if (url.pathname.includes("checkin-activity-status")) return { body: { code: 0, data: { streak: 3, total: 300 } } }
        return null
      },
      totals: (a) => [a.totalSigned],
      expectedTotals: [6],
    },
    {
      platform: "qoder",
      account: (id, extra = {}) =>
        ({
          id,
          label: id,
          createdAt: 1,
          refreshToken: cred(id),
          accessToken: cred(id),
          lastState: "new",
          totalSigned: 5,
          totalCredit: 500,
          ...extra,
        }),
      routes: (url) => {
        if (url.pathname.includes("deviceToken/refresh")) {
          return { body: { data: { device_token: "at1", refresh_token: "rt2" } } }
        }
        if (url.pathname.endsWith("/campaigns")) return { body: claimable }
        if (url.pathname.includes("/claim")) return { body: { status: "CLAIMED", benefit: { amount: 100 } } }
        return null
      },
      totals: (a) => [a.totalSigned, a.totalCredit],
      expectedTotals: [6, 600],
    },
  ]

  async function seed(platform: string, ...accounts: any[]) {
    const env = makeEnv()
    const v = vaultFor(env, platform as any)
    for (const a of accounts) await v.put(a)
    await v.saveIndex(accounts.map((a) => ({ id: a.id, label: a.label, createdAt: a.createdAt })))
    return env
  }
  const call = (path: string, env: any, method = "POST") =>
    worker.fetch(
      new Request(`http://x${path}`, { method, headers: HEADERS, body: method === "POST" ? "{}" : undefined }),
      env,
      ctx
    )
  /** 本轮参与运行的账号数：Trae、WorkBuddy 叫 accounts，Qoder 叫 count */
  const ran = (data: any) => data.accounts ?? data.count

  it.each(CASES)("$platform：停用的账号不跑、不请求平台、不出现在结果里，强制模式也不例外", async ({ platform, account, routes }) => {
    const fn = mockFetch(routes)
    const env = await seed(platform, account("on"), account("off", { enabled: false }))

    const data: any = await (await call(`/${platform}/api/run?force=1`, env)).json()
    expect(data.results.map((r: any) => r.id)).toEqual(["on"])
    expect(data.results[0].state).toBe("checked")
    expect(ran(data)).toBe(1)
    expect(data.disabled).toBe(1)
    const sent = JSON.stringify(fn.mock.calls)
    expect(sent).toContain(cred("on"))
    expect(sent).not.toContain(cred("off"))
  })

  it.each(CASES)("$platform：非强制运行同样跳过停用的账号", async ({ platform, account, routes }) => {
    mockFetch(routes)
    const env = await seed(platform, account("on"), account("off", { enabled: false }))

    const data: any = await (await call(`/${platform}/api/run`, env)).json()
    expect(data.results.map((r: any) => r.id)).toEqual(["on"])
    expect(data.disabled).toBe(1)
  })

  it.each(CASES)("$platform：账号全部停用时，这一轮不向平台发任何请求", async ({ platform, account, routes }) => {
    const fn = mockFetch(routes)
    const env = await seed(platform, account("off1", { enabled: false }), account("off2", { enabled: false }))

    const data: any = await (await call(`/${platform}/api/run?force=1`, env)).json()
    expect(data.results).toEqual([])
    expect(ran(data)).toBe(0)
    expect(data.disabled).toBe(2)
    expect(fn).not.toHaveBeenCalled()
  })

  it.each(CASES)("$platform：重新启用后照常执行，累计沿用停用前的值", async ({ platform, account, routes, totals, expectedTotals }) => {
    mockFetch(routes)
    const env = await seed(platform, account("off", { enabled: false }))
    const runPath = `/${platform}/api/run`
    expect(((await (await call(runPath, env)).json()) as any).disabled).toBe(1)

    const back = await worker.fetch(
      new Request("http://x/api/account/enabled", {
        method: "POST",
        headers: HEADERS,
        body: JSON.stringify({ platform, id: "off", enabled: true }),
      }),
      env,
      ctx
    )
    expect(back.status).toBe(200)

    const data: any = await (await call(runPath, env)).json()
    expect(data.results[0]).toMatchObject({ id: "off", state: "checked" })
    expect(data.disabled).toBe(0)
    expect(totals(await vaultFor(env, platform as any).get("off"))).toEqual(expectedTotals)
  })

  it.each(CASES)("$platform：列表里启用中的为 true、停用的为 false；记录里没有这个字段时为 true", async ({ platform, account }) => {
    const env = await seed(platform, account("on"), account("off", { enabled: false }))
    const list = (await (await call(`/${platform}/api/list`, env, "GET")).json()) as any
    const byId = Object.fromEntries(list.accounts.map((a: any) => [a.id, a.enabled]))
    expect(byId).toEqual({ on: true, off: false })
  })

  describe("Qoder 的诊断接口", () => {
    const qoder = CASES[2]

    it("指定的账号停用时返回 400 并说明已停用，不请求平台", async () => {
      const fn = mockFetch(qoder.routes)
      const env = await seed("qoder", qoder.account("off", { enabled: false }))

      const res = await call("/qoder/api/inspect?id=off", env, "GET")
      expect(res.status).toBe(400)
      expect(await res.json()).toEqual({ error: "账号已停用：先启用再诊断" })
      expect(fn).not.toHaveBeenCalled()
    })

    it("不带 id 时取第一个启用中的账号，不碰停用的", async () => {
      const fn = mockFetch(qoder.routes)
      const env = await seed("qoder", qoder.account("off", { enabled: false }), qoder.account("on"))

      const res = await call("/qoder/api/inspect", env, "GET")
      expect(res.status).toBe(200)
      expect(((await res.json()) as any).label).toBe("on")
      const sent = JSON.stringify(fn.mock.calls)
      expect(sent).toContain(cred("on"))
      expect(sent).not.toContain(cred("off"))
    })

    it("不带 id 且账号全部停用时沿用「没有可诊断的账号」，不请求平台", async () => {
      const fn = mockFetch(qoder.routes)
      const env = await seed("qoder", qoder.account("off", { enabled: false }))

      const res = await call("/qoder/api/inspect", env, "GET")
      expect(res.status).toBe(404)
      expect(await res.json()).toEqual({ error: "没有可诊断的账号" })
      expect(fn).not.toHaveBeenCalled()
    })
  })
})

describe("Trae 设备身份", () => {
  it("设备证明签名可被公钥校验", async () => {
    const { verify, createPublicKey } = await import("node:crypto")
    const Trae = (await import("./trae")).default as any
    const kp: any = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"])
    const der = (buf: ArrayBuffer) => Buffer.from(buf).toString("base64").match(/.{1,64}/g)!.join("\n")
    const privPem = `-----BEGIN PRIVATE KEY-----\n${der((await crypto.subtle.exportKey("pkcs8", kp.privateKey)) as ArrayBuffer)}\n-----END PRIVATE KEY-----`
    const pubPem = `-----BEGIN PUBLIC KEY-----\n${der((await crypto.subtle.exportKey("spki", kp.publicKey)) as ArrayBuffer)}\n-----END PUBLIC KEY-----`

    const data = new TextEncoder().encode("canonical-payload")
    const sig = await Trae.__internal.ecSign(privPem, data, pubPem)
    expect(typeof sig).toBe("string")
    expect(verify("sha256", Buffer.from(data), createPublicKey(pubPem), Buffer.from(sig, "base64"))).toBe(true)
  })
})

describe("平台登录入口", () => {
  it("Trae 发起登录返回授权地址与回调", async () => {
    const env = makeEnv()
    const res = await worker.fetch(
      new Request("http://x/trae/api/login/start", { method: "POST", headers: HEADERS, body: "{}" }),
      env,
      ctx
    )
    expect(res.status).toBe(200)
    const d: any = await res.json()
    expect(d.authUrl).toContain("challenge=")
    expect(d.callback).toContain("127.0.0.1")
  })

  it("Trae 粘贴空地址被拒绝", async () => {
    const res = await worker.fetch(
      new Request("http://x/trae/api/login/claim", {
        method: "POST",
        headers: HEADERS,
        body: JSON.stringify({ url: "" }),
      }),
      makeEnv(),
      ctx
    )
    expect(res.status).toBe(400)
  })

  it("Trae 粘贴缺少凭据的地址被拒绝", async () => {
    const res = await worker.fetch(
      new Request("http://x/trae/api/login/claim", {
        method: "POST",
        headers: HEADERS,
        body: JSON.stringify({ url: "http://127.0.0.1:17388/authorize?foo=1" }),
      }),
      makeEnv(),
      ctx
    )
    expect(res.status).toBe(400)
    const d: any = await res.json()
    expect(d.error).toContain("authCodeInfo")
  })

  it("Trae 轮询未知会话返回 expired", async () => {
    const res = await worker.fetch(
      new Request("http://x/trae/api/login/poll?trace=unknown", { headers: HEADERS }),
      makeEnv(),
      ctx
    )
    expect(await res.json()).toEqual({ status: "expired" })
  })

  it("WorkBuddy 发起登录并轮询待定", async () => {
    mockFetch((url) => {
      if (url.pathname.includes("auth/state")) {
        return { body: { code: 0, data: { state: "s1", authUrl: "https://login.example" } } }
      }
      if (url.pathname.includes("auth/token")) return { body: { code: 11217 } }
      return null
    })
    const env = makeEnv()
    const start = await worker.fetch(
      new Request("http://x/wb/api/login/start", { method: "POST", headers: HEADERS, body: "{}" }),
      env,
      ctx
    )
    const sd: any = await start.json()
    expect(sd.state).toBe("s1")

    const poll = await worker.fetch(
      new Request(`http://x/wb/api/login/poll?state=${sd.state}`, { headers: HEADERS }),
      env,
      ctx
    )
    expect(await poll.json()).toEqual({ status: "pending" })
  })

  it("WorkBuddy 轮询到令牌后保存账号", async () => {
    mockFetch((url) => {
      if (url.pathname.includes("auth/state")) {
        return { body: { code: 0, data: { state: "s1", authUrl: "https://login.example" } } }
      }
      if (url.pathname.includes("auth/token")) {
        return { body: { code: 0, data: { accessToken: "at1", refreshToken: "rt1", expiresIn: 3600 } } }
      }
      if (url.pathname.includes("/v2/accounts")) {
        return { body: { code: 0, data: { accounts: [{ nickname: "我的号" }] } } }
      }
      return null
    })
    const env = makeEnv()
    const start = await worker.fetch(
      new Request("http://x/wb/api/login/start", { method: "POST", headers: HEADERS, body: "{}" }),
      env,
      ctx
    )
    const sd: any = await start.json()

    const poll = await worker.fetch(
      new Request(`http://x/wb/api/login/poll?state=${sd.state}`, { headers: HEADERS }),
      env,
      ctx
    )
    const d: any = await poll.json()
    expect(d.status).toBe("ok")
    expect(d.label).toBe("我的号")
    expect((await vaultFor(env, "wb").list()).length).toBe(1)
  })

  it("Qoder 发起设备授权返回 nonce 与授权地址", async () => {
    const res = await worker.fetch(
      new Request("http://x/qoder/api/login/start", { method: "POST", headers: HEADERS, body: "{}" }),
      makeEnv(),
      ctx
    )
    expect(res.status).toBe(200)
    const d: any = await res.json()
    expect(d.nonce).toBeTruthy()
    expect(d.authUrl).toContain("challenge_method=S256")
  })

  it("Qoder 轮询未知 nonce 提示重新添加", async () => {
    const res = await worker.fetch(
      new Request("http://x/qoder/api/login/poll?nonce=nope", { headers: HEADERS }),
      makeEnv(),
      ctx
    )
    expect(res.status).toBe(400)
    const d: any = await res.json()
    expect(d.error).toContain("过期")
  })
})

/* 重新添加同一个平台账号：凭据落回原来那条记录。标识由平台给出——
   Trae 是登录回调里的 uid（或令牌载荷里的用户 id），WorkBuddy 是账号接口里的账号 id，Qoder 是授权响应里的 user_id */
describe("重新添加同一个账号时覆盖凭据", () => {
  const put = async (platform: Platform, acct: any) => {
    const env = makeEnv()
    const v = vaultFor(env, platform)
    await v.put({ createdAt: 1, totalSigned: 5, enabled: false, lastState: "token_dead", lastMsg: "旧凭据已失效", ...acct })
    await v.saveIndex([{ id: acct.id, label: acct.label, createdAt: 1 }])
    return { env, v }
  }
  const traeLogin = async (env: any, url: string) => {
    await worker.fetch(new Request("http://x/trae/api/login/start", { method: "POST", headers: HEADERS, body: "{}" }), env, ctx)
    const res = await worker.fetch(
      new Request("http://x/trae/api/login/claim", { method: "POST", headers: HEADERS, body: JSON.stringify({ url }) }),
      env,
      ctx
    )
    return (await res.json()) as any
  }
  const wbLogin = async (env: any) => {
    await worker.fetch(new Request("http://x/wb/api/login/start", { method: "POST", headers: HEADERS, body: "{}" }), env, ctx)
    const res = await worker.fetch(new Request("http://x/wb/api/login/poll?state=s1", { headers: HEADERS }), env, ctx)
    return (await res.json()) as any
  }
  const qoderLogin = async (env: any) => {
    const started: any = await (
      await worker.fetch(new Request("http://x/qoder/api/login/start", { method: "POST", headers: HEADERS, body: "{}" }), env, ctx)
    ).json()
    const res = await worker.fetch(new Request(`http://x/qoder/api/login/poll?nonce=${started.nonce}`, { headers: HEADERS }), env, ctx)
    return (await res.json()) as any
  }

  it("Trae：回调带同一个 uid 时，令牌与设备密钥换成这次登录的，备注、停用状态与累计签到保留", async () => {
    const { env, v } = await put("trae", {
      id: "t1",
      label: "我的备注",
      userId: "u-1001",
      refreshToken: "rt-old",
      deviceId: "dev-old",
      privateKeyPem: "old-key",
      publicKeyPem: "old-pub",
      accessToken: "at-old",
    })
    const d = await traeLogin(env, "http://127.0.0.1:17388/authorize?refreshToken=rt-new&uid=u-1001&name=新昵称")
    expect(d).toMatchObject({ ok: true, id: "t1", label: "我的备注", updated: true })

    const acct: any = await v.get("t1")
    expect(acct).toMatchObject({
      label: "我的备注",
      enabled: false,
      totalSigned: 5,
      userId: "u-1001",
      refreshToken: "rt-new",
      lastState: "new",
      lastMsg: "凭据已更新，尚未运行",
    })
    // 设备身份整体换新；旧的访问令牌配着上一套设备密钥，不能用
    expect(acct.deviceId).not.toBe("dev-old")
    expect(acct.privateKeyPem).not.toBe("old-key")
    expect(acct.publicKeyPem).not.toBe("old-pub")
    expect(acct.accessToken).toBe("")
    expect((await v.list()).map((m) => [m.id, m.label])).toEqual([["t1", "我的备注"]])
  })

  it("Trae：回调没带 uid 时从令牌载荷里取用户 id，同样认得出", async () => {
    const jwt = (claims: object) => `h.${b64urlEncode(new TextEncoder().encode(JSON.stringify(claims)))}.s`
    const url = (token: string) => "http://127.0.0.1:17388/authorize?refreshToken=" + encodeURIComponent(token)
    const env = makeEnv()
    const v = vaultFor(env, "trae")

    expect(await traeLogin(env, url(jwt({ nickname: "一号", user_id: "u-2002" })))).toMatchObject({ ok: true, updated: false })
    expect(await v.list()).toHaveLength(1)
    const again = await traeLogin(env, url(jwt({ nickname: "一号", user_id: "u-2002" })))
    expect(again).toMatchObject({ ok: true, updated: true })
    expect(await v.list()).toHaveLength(1)
    // 认不出用户 id 时各建各的
    expect(await traeLogin(env, url("rt-plain"))).toMatchObject({ ok: true, updated: false })
    expect(await v.list()).toHaveLength(2)
  })

  it("Trae：不是同一个账号就各自新建", async () => {
    const { env, v } = await put("trae", { id: "t1", label: "一号", userId: "u-1001", refreshToken: "rt-old" })
    const d = await traeLogin(env, "http://127.0.0.1:17388/authorize?refreshToken=rt-new&uid=u-9999")
    // 取不到昵称时备注回落成 uid（既有行为）
    expect(d).toMatchObject({ ok: true, updated: false, label: "u-9999" })
    expect(d.id).not.toBe("t1")
    expect((await v.list()).map((m) => m.id).sort()).toEqual(["t1", d.id].sort())
    expect(await v.get("t1")).toMatchObject({ refreshToken: "rt-old", totalSigned: 5, lastState: "token_dead" })
  })

  it("WorkBuddy：账号接口返回同一个账号 id 时，刷新令牌落回原记录", async () => {
    const { env, v } = await put("wb", { id: "w1", label: "我的备注", userId: "acct-1001", refreshToken: "rt-old" })
    mockFetch((url) => {
      if (url.pathname.includes("auth/state")) {
        return { body: { code: 0, data: { state: "s1", authUrl: "https://login.example" } } }
      }
      if (url.pathname.includes("auth/token")) {
        return { body: { code: 0, data: { accessToken: "at1", refreshToken: "rt-new", expiresIn: 3600 } } }
      }
      if (url.pathname.includes("/v2/accounts")) {
        return { body: { code: 0, data: { accounts: [{ account_id: "acct-1001", nickname: "新昵称" }] } } }
      }
      return null
    })

    const d = await wbLogin(env)
    // 新登录取到的昵称不顶掉原来的备注
    expect(d).toMatchObject({ status: "ok", id: "w1", label: "我的备注", updated: true })
    expect(await v.get("w1")).toMatchObject({
      label: "我的备注",
      refreshToken: "rt-new",
      totalSigned: 5,
      enabled: false,
      lastState: "new",
    })
    expect(await v.list()).toHaveLength(1)
  })

  it("WorkBuddy：账号接口没给账号 id，或是另一个账号时，都照常新建", async () => {
    const env = makeEnv()
    const v = vaultFor(env, "wb")
    let accounts: any[] = []
    mockFetch((url) => {
      if (url.pathname.includes("auth/state")) {
        return { body: { code: 0, data: { state: "s1", authUrl: "https://login.example" } } }
      }
      if (url.pathname.includes("auth/token")) {
        return { body: { code: 0, data: { accessToken: "at1", refreshToken: "rt-new", expiresIn: 3600 } } }
      }
      if (url.pathname.includes("/v2/accounts")) return { body: { code: 0, data: { accounts } } }
      return null
    })

    // 没有 id：同一个账号登录两次也认不出来，各建各的
    accounts = [{ nickname: "我的号" }]
    expect(await wbLogin(env)).toMatchObject({ status: "ok", label: "我的号", updated: false })
    expect(await wbLogin(env)).toMatchObject({ status: "ok", label: "我的号", updated: false })
    expect(await v.list()).toHaveLength(2)

    // 有 id：另一个账号是第三条，原来的两条不动
    accounts = [{ account_id: "acct-2002", nickname: "小号" }]
    expect(await wbLogin(env)).toMatchObject({ status: "ok", label: "小号", updated: false })
    expect(await v.list()).toHaveLength(3)
  })

  it("Qoder：授权响应带同一个 user_id 时，令牌与设备身份落回原记录", async () => {
    const { env, v } = await put("qoder", {
      id: "q1",
      label: "我的备注",
      userId: "1001",
      accessToken: "at-old",
      refreshToken: "rt-old",
      machineId: "machine-old",
    })
    mockFetch((url) =>
      url.pathname.includes("/deviceToken/poll")
        ? { body: { code: 0, data: { token: "at-new", refresh_token: "rt-new", user_id: "1001", email: "a@b.c" } } }
        : null
    )

    const d = await qoderLogin(env)
    expect(d).toMatchObject({ status: "ok", id: "q1", label: "我的备注", updated: true })
    const acct: any = await v.get("q1")
    expect(acct).toMatchObject({ label: "我的备注", accessToken: "at-new", refreshToken: "rt-new", totalSigned: 5, enabled: false })
    // 设备身份换成这次授权的，不从旧记录继承
    expect(acct.machineId).not.toBe("machine-old")
    expect(await v.list()).toHaveLength(1)
  })

  it("Qoder：授权响应没给 user_id，或是另一个账号时，都照常新建", async () => {
    const { env, v } = await put("qoder", { id: "q1", label: "一号", userId: "1001", refreshToken: "rt-old" })
    let data: any = {}
    mockFetch((url) => (url.pathname.includes("/deviceToken/poll") ? { body: { code: 0, data } } : null))

    data = { token: "at-1", refresh_token: "rt-1", email: "x@y.z" }
    expect(await qoderLogin(env)).toMatchObject({ status: "ok", updated: false })
    data = { token: "at-2", refresh_token: "rt-2", user_id: "2002" }
    expect(await qoderLogin(env)).toMatchObject({ status: "ok", updated: false })
    expect(await v.list()).toHaveLength(3)
    expect(await v.get("q1")).toMatchObject({ refreshToken: "rt-old", totalSigned: 5, lastState: "token_dead" })
  })
})
