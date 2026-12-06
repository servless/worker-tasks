import { afterEach, describe, expect, it, vi } from "vitest"
import { bjIso } from "../core/time"
import domain, {
  addDomain,
  checkDomain,
  getDomainNames,
  getDomainRecords,
  getDomainState,
  listDomains,
  mergeDomainRecords,
  normalizeDomain,
  removeDomain,
  runDomainCheck,
  saveDomainNames,
  saveDomainRecords,
  saveDomainState,
  setDomainEnabled,
  toDomainRecords,
} from "./domain"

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
  }
}

function makeEnv(extra: any = {}) {
  return { data: fakeKV(), ...extra }
}

/** whois 接口的返回体：regdate 为空即代表可注册 */
function whois(regdate: string, expdate = "2027-01-01", status = "ok") {
  return JSON.stringify({ code: 200, regdate, expdate, status })
}

/** 每个域名都回「已注册」的 whois 桩，返回 fetch 本身好数请求数 */
function stubWhois() {
  return vi.fn(async () => new Response(whois("2020-01-01"), { status: 200 }))
}

const stored = (env: any) => JSON.parse(env.data.store.get("domains") ?? "[]")

afterEach(() => vi.unstubAllGlobals())

describe("域名的规范化与校验", () => {
  it.each([
    ["完整网址只取主机名", "https://www.example.com/some/path?x=1#top", "www.example.com"],
    ["网址带端口", "http://example.com:8080/", "example.com"],
    ["大小写与末尾句点", "  Example.COM. ", "example.com"],
    ["不去掉 www", "www.example.com", "www.example.com"],
    ["多级域名", "A.B.Example.CO.UK", "a.b.example.co.uk"],
    ["单字符的段", "a.com", "a.com"],
    ["数字的段", "123.com", "123.com"],
    ["一段 63 个字符", `${"a".repeat(63)}.com`, `${"a".repeat(63)}.com`],
  ])("规范化：%s", (_name, input, expected) => {
    expect(normalizeDomain(input)).toBe(expected)
  })

  it.each([
    ["空值", ""],
    ["只有空白", "   "],
    ["不是字符串", null],
    ["没有后缀", "example"],
    ["只有句点", "."],
    ["下划线", "a_b.com"],
    ["以连字符开头", "-a.com"],
    ["以连字符结尾", "a-.com"],
    ["中间有空段", "a..com"],
    ["一次写了两个", "a.com b.com"],
    ["中文域名（要自己转成 punycode）", "例子.com"],
    ["一段 64 个字符", `${"a".repeat(64)}.com`],
    ["总长超过 253", `${Array(64).fill("aaaa").join(".")}.com`],
    ["协议后面解析不了", "https://"],
    ["单个句点之间夹着斜杠", "a.com/x"],
  ])("不合法：%s", (_name, input) => {
    expect(normalizeDomain(input)).toBe("")
  })
})

describe("域名列表的读取与保存", () => {
  it("没配置时为空", async () => {
    expect(await getDomainNames(makeEnv())).toEqual([])
  })

  it("兼容旧版分号分隔格式：读出来全部是启用状态", async () => {
    const env: any = makeEnv()
    await env.data.put("domains", "a.com; b.com ;;c.com;")
    expect(await getDomainNames(env)).toEqual(["a.com", "b.com", "c.com"])
    const list = await listDomains(env)
    expect(list.domains.map((d) => d.enabled)).toEqual([true, true, true])
  })

  it("保存的是逐条记录：去掉空格与空行，同名只留第一条", async () => {
    const env: any = makeEnv()
    expect(await saveDomainNames(env, [" a.com ", "", "  ", "A.com", "a.com.", "b.com"])).toEqual(["a.com", "b.com"])
    expect(stored(env)).toEqual([
      { name: "a.com", enabled: true },
      { name: "b.com", enabled: true },
    ])
  })

  it("在旧格式的数据上写入后升级为逐条记录，只改动的那个是停用", async () => {
    const env: any = makeEnv()
    await env.data.put("domains", "a.com;b.com")
    await setDomainEnabled(env, "B.COM.", false)
    expect(stored(env)).toEqual([
      { name: "a.com", enabled: true },
      { name: "b.com", enabled: false },
    ])
  })

  it("记录里没有启用状态字段时按启用处理", async () => {
    const env: any = makeEnv()
    await env.data.put("domains", JSON.stringify([{ name: "a.com" }]))
    expect((await listDomains(env)).domains[0].enabled).toBe(true)
    vi.stubGlobal("fetch", stubWhois())
    expect((await runDomainCheck(env)).results.map((r) => r.name)).toEqual(["a.com"])
  })

  it("存放的内容读不出来时按空列表处理", async () => {
    const env: any = makeEnv()
    await env.data.put("domains", "[{broken")
    expect(await getDomainRecords(env)).toEqual([])
    expect((await listDomains(env)).domains).toEqual([])
  })

  it("归一化：字符串按启用，对象保留启用状态，同名的只算第一条", () => {
    expect(
      toDomainRecords([" a.com ", { name: "b.com", enabled: false }, { name: "A.COM", enabled: true }, { name: "" }, 7, { enabled: true }])
    ).toEqual([{ name: "a.com" }, { name: "b.com", enabled: false }])
    expect(toDomainRecords("oops")).toEqual([])
  })

  it("检测状态可整体读写，键为 domain:state，读不出来时为空对象", async () => {
    const env: any = makeEnv()
    expect(await getDomainState(env)).toEqual({})

    const status = (name: string) => ({
      name,
      available: null,
      preDelete: false,
      status: "",
      regdate: "",
      expdate: "",
      checkedAt: "2026-12-05T00:00:00.000Z",
      error: "",
    })
    const state = { "a.com": status("a.com"), "b.com": status("b.com") }
    await saveDomainState(env, state)
    expect(env.data.store.get("domain:state")).toBe(JSON.stringify(state))
    expect(await getDomainState(env)).toEqual(state)

    await env.data.put("domain:state", "not-json")
    expect(await getDomainState(env)).toEqual({})
    await env.data.put("domain:state", "123")
    expect(await getDomainState(env)).toEqual({})
  })
})

describe("添加域名", () => {
  it("保存到列表末尾（启用），立即检测一次并写入结果", async () => {
    const env: any = makeEnv()
    await saveDomainNames(env, ["old.com"])
    const fetchMock = stubWhois()
    vi.stubGlobal("fetch", fetchMock)

    const r = await addDomain(env, "  Example.COM. ")
    expect(r.ok).toBe(true)
    if (!r.ok) return
    expect(r.added).toBe(true)
    expect(r.domain.name).toBe("example.com")
    expect(r.domain.available).toBe(false)

    expect(await getDomainNames(env)).toEqual(["old.com", "example.com"])
    expect((await listDomains(env)).domains[1]).toMatchObject({ name: "example.com", enabled: true, available: false })
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it("粘贴完整网址时保存的是主机名", async () => {
    const env: any = makeEnv()
    vi.stubGlobal("fetch", stubWhois())
    const r = await addDomain(env, "https://www.example.com/some/path?x=1")
    expect(r.ok && r.domain.name).toBe("www.example.com")
  })

  it("重复添加被拒绝，列表不变，也不发请求", async () => {
    const env: any = makeEnv()
    const fetchMock = stubWhois()
    vi.stubGlobal("fetch", fetchMock)
    await addDomain(env, "a.com")
    fetchMock.mockClear()

    const r = await addDomain(env, "A.COM.")
    expect(r).toEqual({ ok: false, status: 409, error: "a.com 已经在域名列表里" })
    expect(await getDomainNames(env)).toEqual(["a.com"])
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it("重复添加已停用的域名时说明它是停用状态", async () => {
    const env: any = makeEnv()
    await saveDomainNames(env, ["a.com"])
    await setDomainEnabled(env, "a.com", false)
    expect(await addDomain(env, "a.com")).toEqual({ ok: false, status: 409, error: "a.com 已经在域名列表里，目前是停用状态" })
  })

  it("格式不合法时返回 400，什么都不保存", async () => {
    const env: any = makeEnv()
    expect(await addDomain(env, "not a domain")).toEqual({ ok: false, status: 400, error: "域名格式不正确" })
    expect(await addDomain(env, "example")).toEqual({ ok: false, status: 400, error: "域名格式不正确" })
    expect(await addDomain(env, "")).toEqual({ ok: false, status: 400, error: "请填写域名" })
    expect(await addDomain(env, undefined)).toEqual({ ok: false, status: 400, error: "请填写域名" })
    expect(await getDomainNames(env)).toEqual([])
  })

  it("添加后检测失败：域名照样添加成功，结果标成检测失败", async () => {
    const env: any = makeEnv()
    vi.stubGlobal("fetch", vi.fn(async () => { throw new Error("network down") }))
    const r = await addDomain(env, "x.com")
    expect(r.ok).toBe(true)
    if (!r.ok) return
    expect(r.domain.available).toBe(null)
    expect(r.domain.error).toContain("network down")
    const list = await listDomains(env)
    expect(list.domains).toHaveLength(1)
    expect(list.domains[0]).toMatchObject({ name: "x.com", enabled: true, available: null })
  })
})

describe("移除域名", () => {
  it("移除启用中的域名，连同它的检测结果", async () => {
    const env: any = makeEnv()
    vi.stubGlobal("fetch", stubWhois())
    await addDomain(env, "a.com")
    await addDomain(env, "b.com")
    expect(await getDomainState(env)).toHaveProperty("a.com")

    expect(await removeDomain(env, "A.COM")).toEqual({ ok: true, name: "a.com" })
    expect(await getDomainNames(env)).toEqual(["b.com"])
    expect(await getDomainState(env)).not.toHaveProperty("a.com")
    expect(await getDomainState(env)).toHaveProperty("b.com")
  })

  it("移除停用的域名", async () => {
    const env: any = makeEnv()
    await saveDomainNames(env, ["a.com", "b.com"])
    await setDomainEnabled(env, "a.com", false)
    expect(await removeDomain(env, "a.com")).toEqual({ ok: true, name: "a.com" })
    expect(stored(env)).toEqual([{ name: "b.com", enabled: true }])
  })

  it("域名不在列表里时返回 404，列表不变", async () => {
    const env: any = makeEnv()
    await saveDomainNames(env, ["a.com"])
    expect(await removeDomain(env, "b.com")).toEqual({ ok: false, status: 404, error: "域名不在列表里" })
    expect(await removeDomain(env, "")).toEqual({ ok: false, status: 400, error: "缺少域名" })
    expect(await getDomainNames(env)).toEqual(["a.com"])
  })

  it("移除后重新添加：结果是这一次检测的，不带上一次的", async () => {
    const env: any = makeEnv()
    await saveDomainRecords(env, [{ name: "a.com", enabled: true }])
    // 上一次检测留下的结果
    await saveDomainState(env, { "a.com": { name: "a.com", available: true, preDelete: false, status: "", regdate: "", expdate: "", checkedAt: "2020-01-01T00:00:00.000Z", error: "" } })

    await removeDomain(env, "a.com")
    vi.stubGlobal("fetch", stubWhois())
    const r = await addDomain(env, "a.com")
    expect(r.ok && r.domain.available).toBe(false)
    expect(r.ok && r.domain.checkedAt.startsWith("2020-")).toBe(false)
  })
})

describe("停用与启用域名", () => {
  it("停用后列表里是停用状态，检测结果不变", async () => {
    const env: any = makeEnv()
    vi.stubGlobal("fetch", stubWhois())
    await addDomain(env, "a.com")
    const before = (await listDomains(env)).domains[0]
    delete (before as any).enabled

    expect(await setDomainEnabled(env, "a.com", false)).toEqual({ ok: true, name: "a.com", enabled: false })
    const after = (await listDomains(env)).domains[0]
    expect(after.enabled).toBe(false)
    delete (after as any).enabled
    expect(after).toEqual(before)
  })

  it("重新启用", async () => {
    const env: any = makeEnv()
    await saveDomainNames(env, ["a.com"])
    await setDomainEnabled(env, "a.com", false)
    expect(await setDomainEnabled(env, "a.com", true)).toEqual({ ok: true, name: "a.com", enabled: true })
    expect((await listDomains(env)).domains[0].enabled).toBe(true)
  })

  it("域名不在列表里时返回 404", async () => {
    const env: any = makeEnv()
    await saveDomainNames(env, ["a.com"])
    expect(await setDomainEnabled(env, "b.com", false)).toEqual({ ok: false, status: 404, error: "域名不在列表里" })
    expect(stored(env)).toEqual([{ name: "a.com", enabled: true }])
  })

  it("请求不合法时返回 400", async () => {
    const env: any = makeEnv()
    await saveDomainNames(env, ["a.com"])
    expect(await setDomainEnabled(env, "a.com", "no")).toEqual({ ok: false, status: 400, error: "enabled 必须是 true 或 false" })
    expect(await setDomainEnabled(env, "a.com", undefined)).toEqual({ ok: false, status: 400, error: "enabled 必须是 true 或 false" })
    expect(await setDomainEnabled(env, "", true)).toEqual({ ok: false, status: 400, error: "缺少域名" })
    expect(stored(env)).toEqual([{ name: "a.com", enabled: true }])
  })
})

describe("域名检测", () => {
  it("regdate 为空表示可注册", async () => {
    const env = makeEnv()
    vi.stubGlobal("fetch", vi.fn(async () => new Response(whois(""), { status: 200 })))
    const r = await checkDomain("free.com", env)
    expect(r.available).toBe(true)
    expect(r.regdate).toBe("")
  })

  it("有 regdate 表示已注册，并带出到期时间", async () => {
    const env = makeEnv()
    vi.stubGlobal("fetch", vi.fn(async () => new Response(whois("2020-01-01", "2028-05-06"), { status: 200 })))
    const r = await checkDomain("taken.com", env)
    expect(r.available).toBe(false)
    expect(r.regdate).toBe("2020-01-01")
    expect(r.expdate).toBe("2028-05-06")
  })

  it("赎回期状态识别为预删除", async () => {
    const env = makeEnv()
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        new Response(whois("2020-01-01", "2026-11-01", "redemptionPeriod https://icann.org/epp#redemptionPeriod"), { status: 200 })
      )
    )
    const r = await checkDomain("old.com", env)
    expect(r.preDelete).toBe(true)
    expect(r.available).toBe(false)
  })

  it("普通 EPP 状态不算预删除", async () => {
    const env = makeEnv()
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(whois("2020-01-01", "2028-01-01", "clientTransferProhibited https://icann.org/epp#x"), { status: 200 }))
    )
    expect((await checkDomain("taken.com", env)).preDelete).toBe(false)
  })

  it("请求失败时标记为检测失败", async () => {
    const env = makeEnv()
    vi.stubGlobal("fetch", vi.fn(async () => { throw new Error("network down") }))
    const r = await checkDomain("x.com", env)
    expect(r.available).toBe(null)
    expect(r.error).toContain("network down")
  })

  it("响应 code 异常时算失败", async () => {
    const env = makeEnv()
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ code: 500 }), { status: 200 })))
    expect((await checkDomain("x.com", env)).available).toBe(null)
  })

  it("检测时间用带时区的北京时间文本，与其它平台的运行时间同一写法", async () => {
    const env = makeEnv()
    vi.stubGlobal("fetch", stubWhois())
    const r = await checkDomain("taken.com", env)
    expect(r.checkedAt).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3} \+08:00$/)
    // 精确到小时与当前的北京时间一致（bjIso 与检测时间是同一种写法）
    expect(r.checkedAt.slice(0, 13)).toBe(bjIso().slice(0, 13))
  })

  it("runDomainCheck 检测全部启用的域名并保存状态", async () => {
    const env: any = makeEnv()
    await saveDomainNames(env, ["free.com", "taken.com"])
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: any) => {
        const u = String(url)
        return new Response(u.includes("free.com") ? whois("") : whois("2020-01-01"), { status: 200 })
      })
    )

    const r = await runDomainCheck(env)
    expect(r.disabled).toBe(0)
    expect(r.results).toHaveLength(2)
    expect(r.results[0].available).toBe(true)
    expect(r.results[1].available).toBe(false)

    const list = await listDomains(env)
    expect(list.domains.map((d) => d.available)).toEqual([true, false])
    expect(list.domains[0].checkedAt).toBeTruthy()
  })

  it("停用的域名不检测：不发请求、不在结果里，旧结果原样留着", async () => {
    const env: any = makeEnv()
    await saveDomainNames(env, ["a.com", "b.com", "c.com"])
    await setDomainEnabled(env, "b.com", false)
    const old = { name: "b.com", available: true, preDelete: false, status: "", regdate: "", expdate: "", checkedAt: "2020-01-01T00:00:00.000Z", error: "" }
    await saveDomainState(env, { "b.com": old })
    const fetchMock = stubWhois()
    vi.stubGlobal("fetch", fetchMock)

    const r = await runDomainCheck(env)
    expect(r.results.map((x) => x.name)).toEqual(["a.com", "c.com"])
    expect(r.disabled).toBe(1)
    expect(fetchMock).toHaveBeenCalledTimes(2)
    expect(fetchMock.mock.calls.every((c: any[]) => !String(c[0]).includes("b.com"))).toBe(true)
    // 停用期间的检测结果保持停用前的值
    expect((await getDomainState(env))["b.com"]).toEqual(old)
    expect((await listDomains(env)).domains[1]).toMatchObject({ name: "b.com", enabled: false, available: true })
  })

  it("全部停用时一个请求都不发，结果为空并注明跳过的数量", async () => {
    const env: any = makeEnv()
    await saveDomainRecords(env, [
      { name: "a.com", enabled: false },
      { name: "b.com", enabled: false },
    ])
    const fetchMock = stubWhois()
    vi.stubGlobal("fetch", fetchMock)
    expect(await runDomainCheck(env)).toEqual({ results: [], disabled: 2 })
    expect(fetchMock).not.toHaveBeenCalled()
    expect(await getDomainState(env)).toEqual({})
  })

  it("没检测过的域名状态为空", async () => {
    const env: any = makeEnv()
    await saveDomainNames(env, ["a.com"])
    const list = await listDomains(env)
    expect(list.domains[0]).toMatchObject({ available: null, checkedAt: "", enabled: true })
  })

  it("配置了代理桥时请求发给桥接服务", async () => {
    const env = makeEnv({ PROXY_BRIDGE: "http://127.0.0.1:8788/" })
    let seenUrl = ""
    let seenBody: any = null
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: any, init: any) => {
        seenUrl = String(url)
        seenBody = JSON.parse(String(init?.body || "{}"))
        return new Response(JSON.stringify({ body: whois("") }), { status: 200 })
      })
    )
    const r = await checkDomain("free.com", env)
    expect(r.available).toBe(true)
    expect(seenUrl).toBe("http://127.0.0.1:8788/")
    expect(seenBody.url).toContain("west.xyz")
    expect(seenBody.url).toContain("domain=free.com")
  })

  it("cron 入口：没有域名时返回空结果", async () => {
    const env = makeEnv()
    expect((await domain(env)).results).toEqual([])
  })

  it("cron 入口：检测后写状态并返回结果", async () => {
    const env: any = makeEnv()
    await saveDomainNames(env, ["free.com"])
    vi.stubGlobal("fetch", vi.fn(async () => new Response(whois(""), { status: 200 })))
    const r: any = await domain(env)
    expect(r.results[0].available).toBe(true)
    expect((await listDomains(env)).domains[0].available).toBe(true)
  })

  it("cron 入口：停用的域名同样跳过", async () => {
    const env: any = makeEnv()
    await saveDomainRecords(env, [
      { name: "a.com", enabled: false },
      { name: "b.com", enabled: true },
    ])
    const fetchMock = stubWhois()
    vi.stubGlobal("fetch", fetchMock)
    expect((await domain(env)).disabled).toBe(1)
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })
})

describe("整份替换域名列表", () => {
  const old = (name: string) => ({ name, available: true, preDelete: false, status: "", regdate: "", expdate: "", checkedAt: "2020-01-01T00:00:00.000Z", error: "" })

  it("已有的保留启用状态，新加入的启用，不在清单里的连同检测结果一起清除", async () => {
    const env: any = makeEnv()
    await saveDomainNames(env, ["a.com", "b.com"])
    await setDomainEnabled(env, "a.com", false)
    await saveDomainState(env, { "a.com": old("a.com"), "b.com": old("b.com") })

    expect(await saveDomainNames(env, ["a.com", "c.com"])).toEqual(["a.com", "c.com"])
    expect(stored(env)).toEqual([
      { name: "a.com", enabled: false },
      { name: "c.com", enabled: true },
    ])
    expect(Object.keys(await getDomainState(env))).toEqual(["a.com"])
  })

  it("清空列表时检测结果一并清除", async () => {
    const env: any = makeEnv()
    await saveDomainNames(env, ["a.com"])
    await saveDomainState(env, { "a.com": old("a.com") })
    await saveDomainNames(env, [])
    expect(stored(env)).toEqual([])
    expect(await getDomainState(env)).toEqual({})
  })

  it("合并两份列表：已有的保持原样，只追加另一边没有的", () => {
    const current = [{ name: "a.com", enabled: false }, { name: "b.com", enabled: true }]
    const r = mergeDomainRecords(current, [
      { name: "A.COM", enabled: true },
      { name: "c.com", enabled: false },
    ])
    expect(r.added).toBe(1)
    expect(r.records).toEqual([{ name: "a.com", enabled: false }, { name: "b.com", enabled: true }, { name: "c.com", enabled: false }])
  })
})
