import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import Atomgit, { parseCredential } from "./index"
import { isTokenInvalid, type ApiResult } from "./client"
import { COOKIE, EP, EVENT, HOME_URL, INVITE_CLICK, INVITE_SHOW, POINTS_URL, QRCODE_BODY, STAR_PROJECT, TASK, timing } from "./constants"
import { b64encode, randomBytes } from "../../core/crypto"
import { bjDay } from "../../core/time"
import { atomgitEnv } from "../../shell"
import { vaultFor } from "../../vault"
import { outcomeLine } from "../../core/outcome"

const AT = "header.payload.sig-access"
const RT = "acct.rt-secret"
const AT2 = "header.payload.sig-access-2"
const ADMIN = { "X-Admin-Token": "admin-token", "Content-Type": "application/json" }
const ctx = { waitUntil() {} }
const SHARE = TASK.share.name
const VIEW = TASK.view.name
const STAR = TASK.star.name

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
    ATOMGIT_OAUTH_CLIENT_ID: "test-client-id",
    ATOMGIT_OAUTH_CLIENT_SECRET: "test-secret",
    ATOMGIT_OAUTH_REDIRECT_URI: "http://127.0.0.1:8790/callback",
  }
}

type Route = { status?: number; body?: unknown; headers?: HeadersInit; text?: string; throw?: unknown }

const ok = (body?: unknown): Route => ({ status: 200, body })
const EMPTY: Route = { status: 200, text: "" }
const err = (status: number, name: string, message: string, code = 425): Route => ({
  status,
  body: { error_code: code, error_code_name: name, error_message: message, trace_id: "trace-id" },
})
const tokenInvalid = (): Route => err(400, "TOKEN_INVALID_ERROR", "Invalid token.")
/** 访问令牌过期（或会话已失效）：平台回 HTTP 401。与验不过的 400 是两种形态，照 2026-12-07 抓到的真实响应写 */
const notLogin = (): Route => err(401, "NOT_LOGIN_ERROR", "Authentication is missing or has expired.", 420)
/** 没带令牌 */
const unauthorized = (): Route => err(401, "UNAUTHORIZED", "Unauthorized.", 401)
/** 刷新令牌无效或过期：续期接口的拒绝 */
const refreshTokenError = (): Route =>
  err(400, "REFRESH_TOKEN_ERROR", "Token verification failed or the refresh token has expired.", 400004)
const blocked = (): Route => ({
  status: 418,
  text: "<html><head><title>405</title></head><body><h1>405 Forbidden</h1></body></html>",
  headers: { "Content-Type": "text/html" },
})
const aborted = (): Route => ({ throw: new DOMException("This operation was aborted", "AbortError") })

/** 平台的任务目录：四个要做的任务，加两个不做的 */
const CATALOG = [
  { task_id: 1, name: "signin", cn_name: "每日签到", score: 7 },
  { task_id: 77, name: SHARE, cn_name: "每日分享", score: 10 },
  { task_id: 59, name: VIEW, cn_name: "每日查看推荐项目", score: 10 },
  { task_id: 62, name: STAR, cn_name: "每日Star一个项目", score: 10 },
  { task_id: 60, name: "daily-update-project", cn_name: "每日更新项目", score: 10 },
  { task_id: 107, name: "month-use-atomcode", cn_name: "月度挑战", score: 20 },
]
const SCORES = [7, 7, 14, 7, 7, 7, 21]

/* 首页热门板块的服务端渲染样本：18 张卡片，每页 6 张，第 7 张是第 2 页的第 1 张 */
const HOT_PATHS = [
  "hf_mirrors/Qwen/Qwen4-35B-A3B",
  "GitHub_Trending/orca48/orca",
  "hf_mirrors/unsloth/Qwen4-35B-A3B-GGUF",
  "OpenBMB/MiniCPM5-15B-A2.5B",
  "BytePioneer-AI/codex-host",
  "paddlepaddle/PaddleOCR-VL-1.8",
  "chaitin/SafeLine",
  "OriEra-engine/engine",
  "chaitin/PandaWiki",
  "kettys/pebrel",
  "Star-Pie/StarPie",
  "NetCoreKevin_li/NetCoreKevin",
  "ding1254646/JPower",
  "vfaner/jargus",
  "gh_mirrors/artex1/ARTEX",
  "GitHub_Trending/cl/Claude-BugHunter",
  "GitHub_Trending/t3/t3code",
  "gh_mirrors/lyra18/Lyra",
]
const card = (page: number, idx: number, path: string) =>
  `<div data-page="${page}" data-idx="${idx}" class="hot-selection-grid__cell" data-v-1960c3c6>` +
  `<article class="home-repo-card home-repo-card--hot-selection" data-v-56d7288d>` +
  `<a class="home-repo-card__link" href="https://atomgit.com/${path}?source_module=home_hot_selection" target="_blank" rel="noopener" data-v-56d7288d>` +
  `<header class="home-repo-card__name" data-v-56d7288d><div>${path}</div></header></a></article></div>`
const HOME_HTML =
  '<!DOCTYPE html><html><body><div class="hot-selection-carousel__item">' +
  HOT_PATHS.map((path, i) => card(Math.floor(i / 6) + 1, i % 6, path)).join("") +
  "</div></body></html>"

/** 平台的模拟状态：接口按它回话，任务完成的判定照实测的行为写 */
type World = {
  tokens: Set<string>
  refresh: Set<string>
  /** 签发过但已过期的访问令牌：平台对它们回 401 NOT_LOGIN_ERROR，对认不出的回 400 TOKEN_INVALID_ERROR */
  expired: Set<string>
  /** 鉴权拒绝的记录，每项是「令牌:错误码」：用来核对平台按哪种形态拒绝了哪个令牌 */
  rejections: string[]
  /** 续期接口的回应：换到的新令牌，或者一个错误响应 */
  renew: { access: string; refresh?: string } | Route
  username: string
  /** 积分余额；null 表示平台没给合法数字 */
  credits: number | null
  signedIn: boolean
  /** 待领取总额：auto 表示照任务状态算（已完成待领取的分值和）；null 表示接口回了空正文 */
  unclaimed: number | null | "auto"
  /** 每日任务在目录里的状态；不在表里的任务不出现在目录中 */
  tasks: Record<string, number>
  starred: boolean
  /** 第几次收藏让当天的 Star 任务完成 */
  starCompletesOn: number
  /** 平台是否按前端上报判定分享 / 查看热门项目完成 */
  confirmShare: boolean
  confirmView: boolean
  home: string | Route
  projectIds: Record<string, number>
  /** 故障注入：按接口名与第几次调用返回指定的响应 */
  fault: (what: string, nth: number, url: URL, init: any) => Route | null
  seen: { shareGo: boolean; shareShow: boolean; viewGo: boolean; viewPv: boolean }
  counts: Record<string, number>
}

const defaults = (): World => ({
  tokens: new Set([AT]),
  refresh: new Set([RT]),
  expired: new Set<string>(),
  rejections: [],
  renew: { access: "at-new", refresh: "rt-new" },
  username: "platform-user",
  credits: 1110,
  signedIn: false,
  unclaimed: "auto",
  tasks: { signin: 2, [SHARE]: 2, [VIEW]: 2, [STAR]: 2, "daily-update-project": 2, "month-use-atomcode": 2 },
  starred: true,
  starCompletesOn: 1,
  confirmShare: true,
  confirmView: true,
  home: HOME_HTML,
  projectIds: { "chaitin/SafeLine": 11118842 },
  fault: () => null,
  seen: { shareGo: false, shareShow: false, viewGo: false, viewPv: false },
  counts: {},
})

/** 平台侧当天的事都已经做完：签到过、三个任务已领取 */
const ALL_DONE = { signedIn: true, tasks: { signin: 1, [SHARE]: 1, [VIEW]: 1, [STAR]: 1 } }

const WHAT: Record<string, string> = {
  [EP.profile]: "profile",
  [EP.signStatus]: "signStatus",
  [EP.tasks]: "tasks",
  [EP.unclaimedTotal]: "unclaimed",
  [EP.signIn]: "signIn",
  [EP.qrcode]: "qrcode",
  [EP.report]: "report",
  [EP.star]: "star",
  [EP.unstar]: "unstar",
  [EP.claimAll]: "claim",
  [EP.scoreLog]: "scoreLog",
  [EP.refresh]: "refresh",
}

/**
 * 各接口接受的请求方法。与真实平台一致：用错方法时回 405 METHOD_NOT_ALLOWED
 * （项目简要信息是 GET 接口，用 POST 调就会被这样回绝）。
 */
const METHOD: Record<string, "GET" | "POST"> = {
  home: "GET",
  simple: "GET",
  profile: "GET",
  signStatus: "GET",
  tasks: "GET",
  unclaimed: "GET",
  scoreLog: "GET",
  signIn: "POST",
  qrcode: "POST",
  report: "POST",
  star: "POST",
  unstar: "POST",
  claim: "POST",
  refresh: "POST",
}

function mockPlatform(patch: Partial<World> = {}) {
  const w: World = { ...defaults(), ...patch, seen: { shareGo: false, shareShow: false, viewGo: false, viewPv: false }, counts: {} }
  const respond = (r: Route | null): Response => {
    if (!r) return new Response("{}", { status: 404, headers: { "Content-Type": "application/json" } })
    if (r.throw) throw r.throw
    if (r.text !== undefined) return new Response(r.text, { status: r.status ?? 200, headers: r.headers })
    const body = typeof r.body === "string" ? r.body : JSON.stringify(r.body ?? {})
    return new Response(body, { status: r.status ?? 200, headers: r.headers ?? { "Content-Type": "application/json" } })
  }

  const fn = vi.fn(async (input: any, init: any = {}) => {
    const url = new URL(typeof input === "string" ? input : input.url)
    // 与运行时一致：请求头的值只能是合法字符，没编码的中文在这一步就会抛错
    const h = new Headers(init.headers)
    const event = url.searchParams.get("event_id")
    const name = url.pathname.endsWith("/simple") ? "simple" : (WHAT[url.pathname] ?? "other")
    const what = url.href === HOME_URL ? "home" : name === "report" ? `report:${event}` : name
    const nth = (w.counts[what] = (w.counts[what] || 0) + 1)
    // 方法检查放在故障注入之前：故障注入模拟的是平台的响应，不该掩盖用错方法的请求
    const method = String(init.method || "GET").toUpperCase()
    const allowed = METHOD[what.replace(/^report:.*/, "report")]
    if (allowed && method !== allowed) return respond(err(405, "METHOD_NOT_ALLOWED", `Request method '${method}' not supported`))
    const fault = w.fault(what, nth, url, init)
    if (fault) return respond(fault)

    if (what === "home") return respond(typeof w.home === "string" ? { status: 200, text: w.home } : w.home)

    if (what === "refresh") {
      const form = new URLSearchParams(String(init.body || ""))
      if (h.get("content-type") !== "application/x-www-form-urlencoded") return respond(err(400, "BAD_REQUEST", "not form"))
      if (!w.refresh.has(form.get("refresh_token") || "")) return respond(refreshTokenError())
      if (!("access" in w.renew)) return respond(w.renew)
      w.tokens.add(w.renew.access)
      if (w.renew.refresh) w.refresh.add(w.renew.refresh)
      return respond(ok({ access_token: w.renew.access, refresh_token: w.renew.refresh }))
    }

    // 除首页与续期外都只认 Bearer。与真实平台一致：签发过但已过期的令牌回 401 NOT_LOGIN_ERROR，
    // 验不过的回 400 TOKEN_INVALID_ERROR
    const bearer = (h.get("authorization") || "").replace(/^Bearer\s+/i, "")
    if (!w.tokens.has(bearer)) {
      const gone = w.expired.has(bearer) ? notLogin() : tokenInvalid()
      w.rejections.push(`${bearer}:${(gone.body as any).error_code_name}`)
      return respond(gone)
    }

    if (what === "profile") {
      return respond(
        ok({ id: "5593001", username: w.username, nickname: "昵称", score: w.credits, email: "someone@example.com", mobile: "13800000000" })
      )
    }
    if (what === "signStatus") return respond(ok({ is_sign_in: w.signedIn, award_index: 0, scores: SCORES }))

    if (what === "tasks") {
      if (!url.searchParams.get("limit")) return respond(err(400, "PARAMETER_ERROR", "limit 必填", 1000))
      const daily_task = CATALOG.filter((t) => t.name in w.tasks).map((t) => ({ ...t, status: w.tasks[t.name] }))
      return respond(ok({ starter_task: [], daily_task, normal_task: [] }))
    }
    if (what === "unclaimed") {
      const total =
        w.unclaimed === "auto" ? CATALOG.filter((t) => w.tasks[t.name] === 0).reduce((sum, t) => sum + t.score, 0) : w.unclaimed
      return respond(total == null ? EMPTY : ok(total))
    }

    if (what === "signIn") {
      if (h.get("x-platform") !== "web") return respond(err(400, "BAD_REQUEST", "Required request header 'x-platform'"))
      if (w.signedIn) return respond(err(400, "BAD_REQUEST", "今日已签到，明天记得来签到哦。"))
      w.signedIn = true
      w.tasks.signin = 1
      if (w.credits != null) w.credits += SCORES[0]
      return respond(EMPTY)
    }

    // 响应头标着 JSON，正文其实是约 125KB 的 JPEG：这里给一段二进制片段
    if (what === "qrcode") {
      return respond({ status: 200, text: "\uFFD8\uFFDB" + "x".repeat(200), headers: { "Content-Type": "application/json" } })
    }

    if (what.startsWith("report:")) {
      const body = JSON.parse(String(init.body || "{}"))
      const done = (name: string) => (w.tasks[name] = 0)
      // 照实测的判定：分享要「去完成」+ 邀请页展示 + 生成图片的点击；只收其中一条不算
      if (event === EVENT.goComplete && body.task_id === TASK.share.id) w.seen.shareGo = true
      if (event === EVENT.inviteShow) w.seen.shareShow = true
      if (event === EVENT.inviteClick && w.confirmShare && w.seen.shareGo && w.seen.shareShow) done(SHARE)
      if (event === EVENT.goComplete && body.task_id === TASK.view.id) w.seen.viewGo = true
      if (event === EVENT.pageview) w.seen.viewPv = true
      if (event === EVENT.hotClick && w.confirmView && w.seen.viewGo && w.seen.viewPv && typeof body.repo_id === "number") {
        done(VIEW)
      }
      return respond(ok({ query: { event_id: event }, body }))
    }

    if (what === "star") {
      w.starred = true
      if (nth >= w.starCompletesOn) w.tasks[STAR] = 0
      return respond(ok({ star_count: 74 }))
    }
    if (what === "unstar") {
      w.starred = false
      return respond(EMPTY)
    }

    if (what === "claim") {
      const ready = CATALOG.filter((t) => w.tasks[t.name] === 0)
      if (!ready.length) return respond(ok(false))
      for (const t of ready) w.tasks[t.name] = 1
      if (w.credits != null) w.credits += ready.reduce((sum, t) => sum + t.score, 0)
      return respond(ok(true))
    }

    if (what === "scoreLog") {
      return respond(
        ok({
          page_num: 1,
          page_size: 20,
          total: 1,
          page_count: 1,
          content: [{ task_id: 1, score_before: 1110, score: 1117, score_change: 7, reason: "每日签到", create_time: "2026-12-06 08:10:00" }],
        })
      )
    }

    if (what === "simple") {
      const path = decodeURIComponent(url.pathname.slice("/api/v2/projects/".length, -"/simple".length))
      const id = w.projectIds[path]
      return respond(id ? ok({ id, name: path, starred: w.starred }) : { status: 404, body: { error_code_name: "NOT_PATH" } })
    }
    return respond(null)
  })
  vi.stubGlobal("fetch", fn)
  return { w, fn }
}

function call(env: any, path: string, init: RequestInit = {}) {
  return Atomgit.fetch(new Request("http://x" + path, init), env, ctx)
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
const list = async (env: any) => (await body(await get(env, "/api/list"))).accounts

async function seed(env = makeEnv(), extra: Record<string, any> = {}, id = "a1", label = "主号") {
  const v = vaultFor(env, "atomgit")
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
    cooldownUntil: 0,
    gainedDate: "",
    gainedToday: 0,
    steps: [],
    ...extra,
  })
  const metas = await v.list()
  metas.push({ id, label, createdAt: 1 })
  await v.saveIndex(metas)
  return env
}
const saved = async (env: any, id = "a1") => (await vaultFor(env, "atomgit").get(id)) as any

/** 请求的简短标识：路径，上报带上事件名 */
const sent = (fn: any) =>
  fn.mock.calls.map((c: any) => {
    const u = new URL(c[0])
    if (u.href === HOME_URL) return "home"
    const event = u.searchParams.get("event_id")
    return event ? `${u.pathname}?${event}` : u.pathname
  })
const stepOf = (r: any, key: string) => r.steps.find((s: any) => s.key === key)
/** 全部成功时的结果说明：只写今日所得的总数与余额，不逐项列各步骤 */
const DONE_MSG = "+37 积分 · 余额 1147"

beforeEach(() => {
  // 复核前的等待在测试里省掉
  timing.confirmDelayMs = 0
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe("AtomGit Cookie 解析", () => {
  it("整段 Cookie：取访问令牌与刷新令牌，统计类 cookie 丢弃", () => {
    const text = `_ga=GA1.1.1; HWWAFSESID=abc; ${COOKIE.access}=${AT}; ${COOKIE.refresh}=${RT}; _gid=1`
    expect(parseCredential(text)).toEqual({ accessToken: AT, refreshToken: RT })
  })

  it("带 Cookie: 前缀", () => {
    expect(parseCredential(`Cookie: ${COOKIE.access}=${AT}; ${COOKIE.refresh}=${RT}`)).toEqual({ accessToken: AT, refreshToken: RT })
  })

  it("多行 Set-Cookie：从响应头里整行复制时，每行带着自己的前缀，大小写都认", () => {
    const copied = [
      `Set-Cookie: ${COOKIE.access}=${AT}; Path=/; Max-Age=3153600; HttpOnly; Secure; SameSite=Lax`,
      `set-cookie: ${COOKIE.refresh}=${RT}; Path=/; Max-Age=5184000; HttpOnly; Secure; SameSite=Lax`,
    ].join("\r\n")
    expect(parseCredential(copied)).toEqual({ accessToken: AT, refreshToken: RT })
  })

  it("多行 Set-Cookie：只复制了每一行的值", () => {
    const text = [
      `${COOKIE.access}=${AT}; Path=/; Max-Age=3153600; HttpOnly; Secure; SameSite=Lax`,
      `${COOKIE.refresh}=${RT}; Path=/; Max-Age=5184000; HttpOnly; Secure; SameSite=Lax`,
    ].join("\n")
    expect(parseCredential(text)).toEqual({ accessToken: AT, refreshToken: RT })
  })

  it("前缀不是 Cookie 名的一部分：带前缀的行里只有刷新令牌时照样取不到访问令牌", () => {
    expect(parseCredential(`Set-Cookie: ${COOKIE.refresh}=${RT}; Path=/`)).toBeNull()
  })

  it("单个访问令牌值", () => {
    expect(parseCredential(`  ${AT}  `)).toEqual({ accessToken: AT, refreshToken: "" })
  })

  it("没有访问令牌时返回 null", () => {
    expect(parseCredential("")).toBeNull()
    expect(parseCredential("   ")).toBeNull()
    expect(parseCredential("_ga=1; HWWAFSESID=abc")).toBeNull()
    expect(parseCredential(`${COOKIE.refresh}=${RT}`)).toBeNull()
  })
})

describe("AtomGit 添加账号", () => {
  const cookie = `_ga=GA1.1.1; ${COOKIE.access}=${AT}; ${COOKIE.refresh}=${RT}`

  it("保存即执行一轮：备注取平台用户名，各步骤结果与余额当场就有", async () => {
    const { fn } = mockPlatform()
    const env = makeEnv()

    // 不传 label，等同于在页面上把备注留空
    const res = await post(env, "/api/add", { cookie })
    expect(res.status).toBe(200)
    const added: any = await res.json()
    expect(added).toMatchObject({ ok: true, label: "platform-user", state: "checked", msg: DONE_MSG, noRefresh: false })
    expect(added.steps.map((s: any) => s.state)).toEqual(["done", "done", "done", "done", "done"])
    expect(added.gainedToday).toBe(37)
    expect(added.id).toBeTruthy()

    // 校验请求只带 Bearer，不带 Cookie；GET 不带 Content-Type
    const h = new Headers(fn.mock.calls[0][1].headers)
    expect(fn.mock.calls[0][0]).toBe("https://web-api.atomgit.com" + EP.profile)
    expect(h.get("authorization")).toBe(`Bearer ${AT}`)
    expect(h.get("cookie")).toBeNull()
    expect(h.get("referer")).toBe("https://atomgit.com/")
    expect(h.get("x-platform")).toBe("web")
    expect(h.get("content-type")).toBeNull()

    const [a] = await list(env)
    expect(a).toMatchObject({
      label: "platform-user",
      hasRefresh: true,
      signedToday: true,
      ranToday: true,
      credits: 1147,
      gainedToday: 37,
    })
    expect(a.steps.map((s: any) => [s.key, s.state])).toEqual([
      ["signin", "done"],
      ["share", "done"],
      ["view", "done"],
      ["star", "done"],
      ["claim", "done"],
    ])
  })

  it("自定义备注优先于平台用户名；只有空白字符时同样取平台用户名", async () => {
    mockPlatform()
    expect((await body(await post(makeEnv(), "/api/add", { cookie, label: "主号" }))).label).toBe("主号")
    expect((await body(await post(makeEnv(), "/api/add", { cookie, label: "   " }))).label).toBe("platform-user")
  })

  it("同一个平台账号重新添加：令牌落回原记录，备注、停用状态与累计签到都保留", async () => {
    // 平台同时认可新旧两枚访问令牌
    const { fn } = mockPlatform({ tokens: new Set([AT, AT2]) })
    const env = await seed(makeEnv(), { userId: "5593001", label: "我的备注", totalSigned: 7 }, "old1", "我的备注")
    await vaultFor(env, "atomgit").setEnabled("old1", false)

    const added: any = await body(
      await post(env, "/api/add", { cookie: `${COOKIE.access}=${AT2}; ${COOKIE.refresh}=rt-new` })
    )
    expect(added).toMatchObject({ ok: true, updated: true, id: "old1", label: "我的备注" })
    // 停用的账号不用它的凭据访问平台：只校验了登录态，没有跑任务
    expect(sent(fn)).toEqual([EP.profile])
    expect(await saved(env, "old1")).toMatchObject({
      label: "我的备注",
      enabled: false,
      totalSigned: 7,
      accessToken: AT2,
      refreshToken: "rt-new",
    })
    expect((await list(env)).map((a: any) => a.id)).toEqual(["old1"])
  })

  it("重新添加时填了备注才改备注，索引跟着更新；原先令牌失效的账号当场重跑一轮", async () => {
    const { fn } = mockPlatform()
    const env = await seed(
      makeEnv(),
      { userId: "5593001", label: "旧备注", lastState: "token_dead", lastMsg: "刷新令牌已失效", totalSigned: 2 },
      "old1",
      "旧备注"
    )

    const added: any = await body(await post(env, "/api/add", { cookie, label: "新备注" }))
    expect(added).toMatchObject({ ok: true, updated: true, id: "old1", label: "新备注", state: "checked" })
    // 历史的 2 次累计还在，当场的那一轮照常加上
    expect(await saved(env, "old1")).toMatchObject({ label: "新备注", totalSigned: 3, accessToken: AT, refreshToken: RT })
    const metas = await vaultFor(env, "atomgit").list()
    expect(metas.map((m) => [m.id, m.label])).toEqual([["old1", "新备注"]])
    expect(sent(fn).slice(0, 2)).toEqual([EP.profile, EP.profile])
  })

  it("不是同一个平台账号就各自新建，这次没填备注时用平台用户名", async () => {
    mockPlatform()
    const env = await seed(makeEnv(), { userId: "another-user", label: "旧备注", totalSigned: 4 }, "old1", "旧备注")

    const fresh: any = await body(await post(env, "/api/add", { cookie, label: "   " }))
    expect(fresh).toMatchObject({ ok: true, updated: false, label: "platform-user" })
    expect(fresh.id).not.toBe("old1")
    expect(await saved(env, "old1")).toMatchObject({ label: "旧备注", totalSigned: 4 })
    expect((await list(env)).map((a: any) => a.id)).toEqual(["old1", fresh.id])
  })

  it("平台没有返回用户名时，用「AtomGit-」加平台账号 id 的后四位", async () => {
    mockPlatform({ username: "" })
    const added: any = await body(await post(makeEnv(), "/api/add", { cookie }))
    expect(added.label).toBe("AtomGit-3001")
  })

  it("只粘贴访问令牌也能入库，并标明没有刷新令牌", async () => {
    mockPlatform()
    const env = makeEnv()
    const added: any = await body(await post(env, "/api/add", { cookie: AT, label: "主号" }))
    expect(added).toMatchObject({ ok: true, state: "checked", noRefresh: true })
    const [a] = await list(env)
    expect(a.hasRefresh).toBe(false)
    expect((await saved(env, a.id)).refreshToken).toBe("")
  })

  it("令牌已失效时拒绝添加且不保存：过期（401）与验不过（400）都提示重新复制，不说成平台暂不可用", async () => {
    const strangers = new Set(["someone-else"])
    for (const gone of [{ tokens: strangers, expired: new Set([AT]) }, { tokens: strangers }]) {
      const { fn } = mockPlatform(gone)
      const env = makeEnv()
      const res = await post(env, "/api/add", { cookie })
      expect(res.status).toBe(400)
      expect((await body(res)).error).toBe("Cookie 已失效，请重新登录 atomgit.com 后再复制")
      expect(await list(env)).toEqual([])
      // 添加时还没有账号记录可以保存新令牌：校验登录态只发一次请求，不做续期
      expect(sent(fn)).toEqual([EP.profile])
    }
  })

  it("平台返回拦截页、5xx、非预期结构或超时，都拒绝添加并提示稍后重试", async () => {
    for (const route of [blocked(), { status: 503, body: {} }, ok({ unexpected: 1 }), aborted()]) {
      const { fn } = mockPlatform({ fault: () => route })
      const env = makeEnv()
      const res = await post(env, "/api/add", { cookie })
      expect(res.status, JSON.stringify(route.status)).toBe(502)
      expect((await body(res)).error).toContain("暂时无法访问")
      expect(await list(env)).toEqual([])
      // 校验没过就没有后续请求，更没有入库
      expect(fn.mock.calls).toHaveLength(1)
    }
  })

  it("空 Cookie 与缺少访问令牌分别给出明确原因", async () => {
    const env = makeEnv()
    const empty = await post(env, "/api/add", { cookie: "  " })
    expect(empty.status).toBe(400)
    expect((await body(empty)).error).toContain("请填写 Cookie")

    const noToken = await post(env, "/api/add", { cookie: "_ga=1; HWWAFSESID=x" })
    expect(noToken.status).toBe(400)
    expect((await body(noToken)).error).toContain(`没有 ${COOKIE.access}`)
  })

  it("保存后执行出错不影响账号保存，并把失败的步骤带回去", async () => {
    mockPlatform({ fault: (what) => (what === "qrcode" ? { status: 500, body: {} } : null) })
    const env = makeEnv()
    const added: any = await body(await post(env, "/api/add", { cookie, label: "主号" }))
    expect(added).toMatchObject({ ok: true, label: "主号", state: "error" })
    expect(added.msg).toContain("分享失败：小程序码接口返回 HTTP 500")
    expect((await list(env))[0]).toMatchObject({ label: "主号", lastState: "error", signedToday: false })
  })

  it("添加响应与列表都不包含令牌、粘贴的 Cookie 原文与联系方式", async () => {
    mockPlatform()
    const env = makeEnv()
    const added = await post(env, "/api/add", { cookie })
    const text = (await added.text()) + (await (await get(env, "/api/list")).text())
    for (const leak of [AT, RT, "accessToken", "refreshToken", "_ga", "example.com", "13800000000", COOKIE.access]) {
      expect(text, leak).not.toContain(leak)
    }
    expect([...env.data.store.values()].join("\n")).not.toContain(AT)
  })
})

describe("AtomGit 每日任务：按步骤执行", () => {
  it("当日首次运行：依次签到、分享、查看热门项目、Star，最后领取", async () => {
    const { w, fn } = mockPlatform()
    const env = await seed()

    const data = await run(env)
    const r = data.results[0]
    expect(r).toMatchObject({ id: "a1", label: "主号", state: "checked", msg: DONE_MSG })
    expect(r.steps.map((s: any) => s.state)).toEqual(["done", "done", "done", "done", "done"])
    expect(data).toMatchObject({ accounts: 1, checked: 1, already: 0, failed: 0, cooling: 0 })
    expect(data.at).toContain("+08:00")

    // 快照四个只读请求在最前，领取在所有动作之后
    expect(sent(fn).slice(0, 4)).toEqual([EP.profile, EP.signStatus, EP.tasks, EP.unclaimedTotal])
    expect(sent(fn).indexOf(EP.signIn)).toBeLessThan(sent(fn).indexOf(EP.qrcode))
    expect(sent(fn).indexOf(EP.qrcode)).toBeLessThan(sent(fn).lastIndexOf(`${EP.report}?${EVENT.pageview}`))
    expect(sent(fn).indexOf(EP.star)).toBeLessThan(sent(fn).indexOf(EP.claimAll))
    expect(w.tasks).toMatchObject({ signin: 1, [SHARE]: 1, [VIEW]: 1, [STAR]: 1 })

    const acct = await saved(env)
    expect(acct).toMatchObject({ lastState: "checked", credits: 1147, gainedToday: 37, lastOkDate: bjDay() })
    const [a] = await list(env)
    expect(a).toMatchObject({ signedToday: true, ranToday: true, credits: 1147, gainedToday: 37, cooldownUntil: 0 })
  })

  it("部分动作已完成：签到过的不再提交，只做其余动作与领取", async () => {
    const { fn } = mockPlatform({ signedIn: true, tasks: { signin: 1, [SHARE]: 2, [VIEW]: 2, [STAR]: 2 } })
    const env = await seed()

    const data = await run(env)
    expect(stepOf(data.results[0], "signin")).toMatchObject({ state: "already", msg: "已签到" })
    expect(sent(fn)).not.toContain(EP.signIn)
    expect(data.results[0].state).toBe("checked")
    // 没有签到到账：今日所得只有领取的 30
    expect((await list(env))[0].gainedToday).toBe(30)
  })

  it("某一步失败不影响其后的动作与领取，结果点名失败的那一步", async () => {
    mockPlatform({ fault: (what) => (what === "qrcode" ? { status: 502, body: {} } : null) })
    const env = await seed()

    const data = await run(env)
    const r = data.results[0]
    expect(r.state).toBe("error")
    expect(stepOf(r, "share")).toMatchObject({ state: "fail", msg: "分享失败：小程序码接口返回 HTTP 502" })
    expect(["signin", "view", "star", "claim"].map((k) => stepOf(r, k).state)).toEqual(["done", "done", "done", "done"])
    expect(data).toMatchObject({ checked: 0, failed: 1 })
    expect((await list(env))[0]).toMatchObject({ signedToday: false, credits: 1137, gainedToday: 27 })
  })

  it("同日重复运行：平台侧都已完成且没有待领取时，不再发任何动作请求", async () => {
    const { fn } = mockPlatform(ALL_DONE)
    const env = await seed()

    const data = await run(env)
    expect(data.results[0]).toMatchObject({ state: "skipped", msg: "今日已完成" })
    expect(data.already).toBe(1)
    expect(sent(fn)).toEqual([EP.profile, EP.signStatus, EP.tasks, EP.unclaimedTotal])
    expect(stepOf(data.results[0], "claim")).toMatchObject({ state: "none", msg: "没有待领取的积分" })
  })

  it("强制运行：平台侧未完成的动作照常执行，并重新执行领取", async () => {
    const { w, fn } = mockPlatform({ ...ALL_DONE, tasks: { ...ALL_DONE.tasks, [STAR]: 2 } })
    const env = await seed()

    const data = await run(env, "?force=1")
    expect(sent(fn).filter((p) => ([EP.signIn, EP.qrcode, EP.star] as string[]).includes(p))).toEqual([EP.star])
    expect(sent(fn)).toContain(EP.claimAll)
    // Star 完成后积分随即被领取：平台状态是已领取
    expect(w.tasks[STAR]).toBe(1)
    expect(stepOf(data.results[0], "claim")).toMatchObject({ state: "done", msg: "领取 +10" })
  })

  it("北京时间跨过零点：新的一天里动作重新执行，今日所得重新计", async () => {
    // 只拨时钟，定时器保持真实（复核前的等待在测试里是 0）
    vi.useFakeTimers({ toFake: ["Date"] })
    try {
      vi.setSystemTime(new Date("2026-12-06T10:00:00+08:00"))
      const { w, fn } = mockPlatform()
      const env = await seed()
      await run(env)
      expect((await run(env)).results[0].state).toBe("skipped")

      // 第二天：平台把每日任务重置为未完成
      vi.setSystemTime(new Date("2026-12-07T10:00:00+08:00"))
      Object.assign(w, { signedIn: false, credits: 1147, unclaimed: 0 })
      w.tasks = { ...defaults().tasks }
      const before = fn.mock.calls.length
      const next = await run(env)
      expect(next.results[0].state).toBe("checked")
      expect(sent(fn).slice(before)).toContain(EP.signIn)
      const [a] = await list(env)
      expect(a.lastOkDate).toBe("2026-12-07")
      expect(a).toMatchObject({ signedToday: true, gainedToday: 37, credits: 1184 })
    } finally {
      vi.useRealTimers()
    }
  })

  it("平台没有下发某个任务：这一步跳过并说明原因，其余照常", async () => {
    const { w } = mockPlatform()
    delete w.tasks[SHARE]
    const env = await seed()

    const data = await run(env)
    const r = data.results[0]
    expect(stepOf(r, "share")).toMatchObject({ state: "absent", msg: "平台没有「分享」任务" })
    expect(r.state).toBe("checked")
    // 「平台没有这个任务」只写在这一步的结果里；汇总那一行只写总数与余额（少了分享那一份）
    expect(r.msg).toBe("+27 积分 · 余额 1137")
    expect(r.msg).not.toContain("平台没有")
    expect((await list(env))[0].signedToday).toBe(true)
  })

  it("任务目录里没有 daily_task 时整轮按非预期响应失败，不执行任何动作", async () => {
    const { fn } = mockPlatform({ fault: (what) => (what === "tasks" ? ok({ starter_task: [] }) : null) })
    const env = await seed()

    const r = (await run(env)).results[0]
    expect(r.state).toBe("error")
    expect(r.msg).toContain("运行失败：任务目录接口返回的结构不对")
    expect(r.steps.every((s: any) => s.state === "pending")).toBe(true)
    expect(sent(fn)).toEqual([EP.profile, EP.signStatus, EP.tasks])
  })

  it("单个账号失败不影响其他账号", async () => {
    mockPlatform({
      tokens: new Set([AT, AT2]),
      // 平台的任务状态是按账号分的，这里的模拟状态是全局的：让备用账号在读取任务状态时就失败
      fault: (what, _nth, _url, init) =>
        what === "profile" && String(init.headers.authorization).endsWith(AT2) ? { status: 500, body: {} } : null,
    })
    const env = await seed()
    await seed(env, { accessToken: AT2, refreshToken: "" }, "a2", "备用")

    const data = await run(env)
    expect(data.results.find((r: any) => r.id === "a1").state).toBe("checked")
    expect(data.results.find((r: any) => r.id === "a2").state).toBe("error")
    expect(data).toMatchObject({ accounts: 2, checked: 1, failed: 1 })
  })
})

describe("AtomGit OAuth 登录", () => {
  it("发起授权：返回带 client_id 与 state 的授权链接，会话密文进 KV", async () => {
    const env = makeEnv()
    const d: any = await body(await post(env, "/api/login/start", {}))
    expect(d.authUrl).toContain("https://atomgit.com/oauth/authorize?")
    expect(d.authUrl).toContain("client_id=test-client-id")
    expect(d.authUrl).toContain("redirect_uri=http%3A%2F%2F127.0.0.1%3A8790%2Fcallback")
    expect(d.authUrl).toContain("scope=user_info+projects")
    expect(d.authUrl).toContain("force_login=true")
    expect(d.state).toBeTruthy()
    // 会话是密文，state 不明文出现在 KV 里
    const raw = await env.data.get("atomgit:login:" + d.state)
    expect(raw).toBeTruthy()
    expect(raw).not.toContain(d.state)
  })

  it("未配置 client_secret 时给出配置指引", async () => {
    const env: any = makeEnv()
    delete env.ATOMGIT_OAUTH_CLIENT_SECRET
    const r = await post(env, "/api/login/start", {})
    expect(r.status).toBe(400)
    expect(((await r.json()) as any).error).toContain("ATOMGIT_OAUTH_CLIENT_SECRET")
  })

  it("完成登录：code 换令牌 → 查资料 → 入库 → 当场跑一轮", async () => {
    const env = makeEnv()
    const d: any = await body(await post(env, "/api/login/start", {}))
    const fetchMock = vi.fn(async (url: any, _init: any) => {
      const u = String(url)
      if (u.includes("/oauth/token"))
        return new Response(JSON.stringify({ access_token: AT, refresh_token: RT }), { status: 200 })
      if (u.includes("/api/v5/user")) return new Response(JSON.stringify({ id: "u9", username: "oauth用户" }), { status: 200 })
      return new Response("{}", { status: 404 })
    })
    vi.stubGlobal("fetch", fetchMock)

    const r = await post(env, "/api/login/claim", {
      url: `http://127.0.0.1:8790/callback?code=real-code&state=${d.state}`,
    })
    const data: any = await r.json()
    expect(data.ok).toBe(true)
    expect(data.label).toBe("oauth用户")

    // 换令牌是表单正文，带 code 与注册的 client_id/secret/redirect_uri
    const tokenCall = fetchMock.mock.calls.find((c: any[]) => String(c[0]).includes("/oauth/token")) as any[]
    expect(String(tokenCall[1].body)).toContain("grant_type=authorization_code")
    expect(String(tokenCall[1].body)).toContain("code=real-code")
    expect(String(tokenCall[1].body)).toContain("client_id=test-client-id")
    expect(String(tokenCall[1].body)).toContain("client_secret=test-secret")
    expect(String(tokenCall[1].body)).toContain("redirect_uri=http%3A%2F%2F127.0.0.1%3A8790%2Fcallback")
    // 账号入库且当场跑了一轮（平台任务接口没配，运行结果如实记为失败）
    const accounts = await list(env)
    expect(accounts).toHaveLength(1)
    expect(accounts[0].lastState).toBe("error")
  })

  it("state 对不上、会话用过即拒", async () => {
    const env = makeEnv()
    const d: any = await body(await post(env, "/api/login/start", {}))
    vi.stubGlobal("fetch", vi.fn(async () => new Response("{}", { status: 404 })))

    const bad = await post(env, "/api/login/claim", { url: "http://127.0.0.1:8790/callback?code=x&state=wrong" })
    expect(bad.status).toBe(400)

    // 正确 state 只能用一次：第一次走到换令牌（平台 404 → 502），第二次会话已删 → 400
    const first = await post(env, "/api/login/claim", { url: `http://127.0.0.1:8790/callback?code=x&state=${d.state}` })
    expect(first.status).toBe(502)
    const second = await post(env, "/api/login/claim", { url: `http://127.0.0.1:8790/callback?code=x&state=${d.state}` })
    expect(second.status).toBe(400)
  })

  it("回调地址里没有 code 或 state 时拒绝", async () => {
    const env = makeEnv()
    const r = await post(env, "/api/login/claim", { url: "http://127.0.0.1:8790/callback?state=x" })
    expect(r.status).toBe(400)
  })

  it("授权后浏览器直接跳回 /oauth/callback：自动完成登录", async () => {
    const env = makeEnv()
    const d: any = await body(await post(env, "/api/login/start", {}))
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: any) => {
        const u = String(url)
        if (u.includes("/oauth/token"))
          return new Response(JSON.stringify({ access_token: AT, refresh_token: RT }), { status: 200 })
        if (u.includes("/api/v5/user")) return new Response(JSON.stringify({ id: "u9", username: "oauth用户" }), { status: 200 })
        return new Response("{}", { status: 404 })
      })
    )

    const page = await get(env, `/oauth/callback?code=real-code&state=${d.state}`)
    expect(page.status).toBe(200)
    const html = await page.text()
    expect(html).toContain("登录成功")
    expect(html).toContain("oauth用户")
    expect((await list(env))[0].label).toBe("oauth用户")

    // 同一 state 再跳一次：会话已用，返回失败页
    const again = await get(env, `/oauth/callback?code=real-code&state=${d.state}`)
    expect(again.status).toBe(400)
    expect(await again.text()).toContain("登录失败")
  })
})

describe("AtomGit 签到", () => {
  it("当日首次签到：提交后记为完成，到账积分取签到前的 scores[award_index]", async () => {
    const { w, fn } = mockPlatform()
    const env = await seed()

    const r = (await run(env)).results[0]
    expect(stepOf(r, "signin")).toMatchObject({ state: "done", msg: "签到 +7" })
    expect(w.signedIn).toBe(true)
    expect(w.credits).toBe(1147) // 1110 + 签到 7 + 领取 30
    // 签到是带空 JSON 正文的 POST，必须带 x-platform
    const init = fn.mock.calls.find((c: any) => new URL(c[0]).pathname === EP.signIn)![1]
    expect(init.body).toBe("{}")
    const h = new Headers(init.headers)
    expect(h.get("content-type")).toBe("application/json")
    expect(h.get("x-platform")).toBe("web")
  })

  it("签到状态显示当天已签到时不再提交", async () => {
    const { fn } = mockPlatform({ signedIn: true })
    const env = await seed()

    const r = (await run(env)).results[0]
    expect(stepOf(r, "signin")).toMatchObject({ state: "already", msg: "已签到" })
    expect(sent(fn)).not.toContain(EP.signIn)
  })

  it("累计签到：签到步完成（含平台提示已签）当天计一次，重复运行不重复计", async () => {
    const { fn } = mockPlatform()
    const env = await seed()

    await run(env)
    expect((await list(env))[0].totalSigned).toBe(1)

    // 同日强制重跑：签到步是 already，不重复计
    await run(env, "?force=1")
    expect((await list(env))[0].totalSigned).toBe(1)

    // 平台提示已签（already）同样计入
    const { fn: fn2 } = mockPlatform({ signedIn: true })
    const env2 = await seed()
    await run(env2)
    expect((await list(env2))[0].totalSigned).toBe(1)
    expect(sent(fn2)).not.toContain(EP.signIn)
  })

  it("签到状态拿不到时照常提交，平台提示今日已签到同样算完成", async () => {
    const { fn } = mockPlatform({ signedIn: true, fault: (what) => (what === "signStatus" ? EMPTY : null) })
    const env = await seed()

    const r = (await run(env)).results[0]
    expect(sent(fn)).toContain(EP.signIn)
    expect(stepOf(r, "signin")).toMatchObject({ state: "already", msg: "已签到" })
    expect(r.state).not.toBe("error")
  })

  it("签到被平台拒绝时记为签到失败，其余动作照常", async () => {
    mockPlatform({ fault: (what) => (what === "signIn" ? { status: 500, body: {} } : null) })
    const env = await seed()

    const r = (await run(env)).results[0]
    expect(stepOf(r, "signin")).toMatchObject({ state: "fail", msg: "签到失败：签到接口返回 HTTP 500" })
    expect(["share", "view", "star"].map((k) => stepOf(r, k).state)).toEqual(["done", "done", "done"])
    expect(r.state).toBe("error")
  })
})

describe("AtomGit 分享", () => {
  /** 分享步骤的四条请求：去完成上报 → 邀请页展示上报 → 小程序码 → 邀请页点击上报 */
  const shareCalls = (fn: any) => {
    const all = sent(fn)
    return all.slice(all.indexOf(`/api/v1/report?${EVENT.goComplete}`), all.indexOf(EP.qrcode) + 2)
  }
  const inits = (fn: any) =>
    fn.mock.calls
      .filter((c: any) => {
        const u = new URL(c[0])
        return u.pathname === EP.qrcode || (u.pathname === EP.report && u.searchParams.get("event_id") !== EVENT.pageview && u.searchParams.get("event_id") !== EVENT.hotClick)
      })
      .slice(0, 4)

  it("当日首次分享：按去完成 → 邀请页展示 → 小程序码 → 点击的顺序发出，平台确认后记为完成", async () => {
    const { fn } = mockPlatform()
    const env = await seed()

    const r = (await run(env)).results[0]
    expect(stepOf(r, "share")).toMatchObject({ state: "done", msg: "分享完成" })
    expect(shareCalls(fn)).toEqual([
      `/api/v1/report?${EVENT.goComplete}`,
      `/api/v1/report?${EVENT.inviteShow}`,
      EP.qrcode,
      `/api/v1/report?${EVENT.inviteClick}`,
    ])

    const calls = inits(fn)
    expect(calls.map((c: any) => JSON.parse(c[1].body))).toEqual([{ task_id: 77 }, INVITE_SHOW, QRCODE_BODY, INVITE_CLICK])

    // 页面信息在请求头里：去完成在成长中心，之后三条在邀请页，来源页都是成长中心；中文标题已编码
    const P = "https%3A//atomgit.com/setting/points"
    expect(calls.map((c: any) => new Headers(c[1].headers).get("page-uri"))).toEqual([
      P,
      `${P}%3Ftype%3Dinvite`,
      `${P}%3Ftype%3Dinvite`,
      `${P}%3Ftype%3Dinvite`,
    ])
    const invite = new Headers(calls[1][1].headers)
    expect(invite.get("page-ref")).toBe(P)
    expect(invite.get("page-title")).toBe(encodeURIComponent("成长中心"))
    expect(invite.get("content-type")).toBe("application/json")
    expect(invite.get("authorization")).toBe(`Bearer ${AT}`)
    // 前端请求拦截器带的四个页面信息头一个不少
    for (const name of ["page-uri", "page-ref", "page-title", "gitcode-utm-source"]) {
      expect(invite.get(name), name).not.toBeNull()
    }
  })

  it("平台已确认完成或已领取时跳过分享，不重复发起", async () => {
    for (const status of [0, 1]) {
      const { fn } = mockPlatform({ tasks: { ...defaults().tasks, [SHARE]: status } })
      const env = await seed()
      const r = (await run(env)).results[0]
      expect(stepOf(r, "share"), String(status)).toMatchObject({ state: "already", msg: "分享已完成" })
      expect(sent(fn)).not.toContain(EP.qrcode)
    }
  })

  it("请求都发出了但平台没有确认时记为失败并说明原因，本轮不重复发起", async () => {
    const { w, fn } = mockPlatform({ confirmShare: false })
    const env = await seed()

    const r = (await run(env)).results[0]
    expect(stepOf(r, "share")).toMatchObject({ state: "fail", msg: "分享失败：平台未确认完成" })
    expect(r.state).toBe("error")
    expect(sent(fn).filter((p) => p === EP.qrcode)).toHaveLength(1)
    expect(w.tasks[SHARE]).toBe(2)
    expect((await list(env))[0].signedToday).toBe(false)
  })

  it("上报或小程序码请求失败、被拦截、超时：记为分享失败，其余动作照常", async () => {
    const routes: [string, Route][] = [
      ["服务端错误", { status: 500, body: {} }],
      ["拦截页", blocked()],
      ["超时", aborted()],
    ]
    for (const [name, route] of routes) {
      const { fn } = mockPlatform({ fault: (what) => (what === `report:${EVENT.inviteShow}` ? route : null) })
      const env = await seed()
      const r = (await run(env)).results[0]
      expect(stepOf(r, "share").state, name).toBe("fail")
      expect(stepOf(r, "share").msg, name).toContain("分享失败：邀请页展示上报")
      expect(["signin", "view", "star", "claim"].map((k) => stepOf(r, k).state), name).toEqual(["done", "done", "done", "done"])
      // 中途失败后不再发这一步剩下的请求
      expect(sent(fn)).not.toContain(EP.qrcode)
      // 拦截页不会被误判成令牌失效
      expect((await saved(env)).lastState, name).toBe("error")
      expect(sent(fn), name).not.toContain(EP.refresh)
    }
  })
})

describe("AtomGit 查看热门项目", () => {
  /** 查看热门项目的全部请求：首页 → 项目 id → 三条上报 */
  const viewCalls = (fn: any) => {
    const all = sent(fn)
    return all.slice(all.indexOf("home"), all.indexOf(`/api/v1/report?${EVENT.hotClick}`) + 1)
  }

  it("当日首次触发：取首页热门板块第 2 页第 1 张卡片，按去完成 → 首页浏览 → 点击卡片上报", async () => {
    const { fn } = mockPlatform()
    const env = await seed()

    const r = (await run(env)).results[0]
    expect(stepOf(r, "view")).toMatchObject({ state: "done", msg: "查看热门完成" })
    expect(viewCalls(fn)).toEqual([
      "home",
      "/api/v2/projects/chaitin%2FSafeLine/simple",
      `/api/v1/report?${EVENT.goComplete}`,
      `/api/v1/report?${EVENT.pageview}`,
      `/api/v1/report?${EVENT.hotClick}`,
    ])

    // 分享占了前三条上报，后三条才是查看热门项目的
    const reports = fn.mock.calls.filter((c: any) => new URL(c[0]).pathname === EP.report).slice(3)
    expect(reports.map((c: any) => JSON.parse(c[1].body))).toEqual([
      { task_id: 59 },
      {},
      { repo_id: 11118842, module_name: "推荐_今日热门", page: 2, repo_index: 6, Project_card_star: "card" },
    ])
    expect(reports.map((c: any) => new Headers(c[1].headers).get("page-uri"))).toEqual([
      "https%3A//atomgit.com/setting/points",
      "https%3A//atomgit.com/%3Fp%3Dseo",
      "https%3A//atomgit.com/%3Fp%3Dseo",
    ])
    expect(new Headers(reports[1][1].headers).get("page-title")).toBe(encodeURIComponent("AtomGit"))

    // 首页请求不带令牌，带 referer
    const home = fn.mock.calls.find((c: any) => c[0] === HOME_URL)![1]
    const hh = new Headers(home.headers)
    expect(hh.get("authorization")).toBeNull()
    expect(hh.get("referer")).toBe("https://atomgit.com/")

    // 项目简要信息是 GET 接口、不带正文：用 POST 调会被平台以 405 回绝
    const simple = fn.mock.calls.find((c: any) => new URL(c[0]).pathname.endsWith("/simple"))![1]
    expect([String(simple.method || "GET").toUpperCase(), simple.body]).toEqual(["GET", undefined])
  })

  it("平台已确认完成或已领取时跳过，不重复上报", async () => {
    for (const status of [0, 1]) {
      const { fn } = mockPlatform({ tasks: { ...defaults().tasks, [VIEW]: status } })
      const env = await seed()
      expect(stepOf((await run(env)).results[0], "view"), String(status)).toMatchObject({ state: "already" })
      expect(sent(fn)).not.toContain("home")
    }
  })

  it("取不到在榜的热门项目时不发任何上报，该步失败并说明原因", async () => {
    const cases: [string, Partial<World>][] = [
      ["首页没有卡片", { home: "<html><body>没有热门板块</body></html>" }],
      ["首页 5xx", { home: { status: 503, text: "oops" } }],
      ["首页被拦截", { home: blocked() }],
      ["项目不存在", { projectIds: {} }],
      ["项目 id 不是数字", { fault: (what) => (what === "simple" ? ok({ id: "not-a-number" }) : null) }],
    ]
    for (const [name, patch] of cases) {
      const { fn } = mockPlatform(patch)
      const env = await seed()
      const r = (await run(env)).results[0]
      expect(stepOf(r, "view").state, name).toBe("fail")
      expect(stepOf(r, "view").msg, name).toContain("查看热门失败：")
      expect(sent(fn).includes(`/api/v1/report?${EVENT.pageview}`), name).toBe(false)
      expect(["signin", "share", "star"].map((k) => stepOf(r, k).state), name).toEqual(["done", "done", "done"])
    }
  })

  it("上报失败或平台没有确认时记为失败，其余动作照常", async () => {
    mockPlatform({ fault: (what) => (what === `report:${EVENT.hotClick}` ? { status: 502, body: {} } : null) })
    let r = (await run(await seed())).results[0]
    expect(stepOf(r, "view").msg).toBe("查看热门失败：热门卡片点击上报返回 HTTP 502")
    expect(["share", "star", "claim"].map((k) => stepOf(r, k).state)).toEqual(["done", "done", "done"])

    mockPlatform({ confirmView: false })
    r = (await run(await seed())).results[0]
    expect(stepOf(r, "view")).toMatchObject({ state: "fail", msg: "查看热门失败：平台未确认完成" })
    expect(r.state).toBe("error")
  })

  it("首页不足 7 张卡片时取最后一张，页码与序号跟着变", async () => {
    const { fn } = mockPlatform({
      home: "<html>" + HOT_PATHS.slice(0, 4).map((path, i) => card(1, i, path)).join("") + "</html>",
      projectIds: { [HOT_PATHS[3]]: 222 },
    })
    const env = await seed()

    const r = (await run(env)).results[0]
    expect(stepOf(r, "view").state).toBe("done")
    const reports = fn.mock.calls.filter((c: any) => new URL(c[0]).searchParams.get("event_id") === EVENT.hotClick)
    expect(JSON.parse(reports[0][1].body)).toMatchObject({ repo_id: 222, page: 1, repo_index: 3 })
  })
})

describe("AtomGit Star 固定项目", () => {
  const stars = (fn: any) => sent(fn).filter((p) => p === EP.star || p === EP.unstar)

  it("项目尚未收藏：收藏一次即完成；收藏是无正文的 POST", async () => {
    const { w, fn } = mockPlatform({ starred: false })
    const env = await seed()

    const r = (await run(env)).results[0]
    expect(stepOf(r, "star")).toMatchObject({ state: "done", msg: "Star 完成" })
    expect(w.starred).toBe(true)
    expect(stars(fn)).toEqual([EP.star])
    const init = fn.mock.calls.find((c: any) => new URL(c[0]).pathname === EP.star)![1]
    expect(init.body).toBeUndefined()
    expect(new Headers(init.headers).get("content-type")).toBeNull()
    expect(init.method.toUpperCase()).toBe("POST")
  })

  it("项目已经收藏：直接再收藏一次完成当天的任务，不取消收藏", async () => {
    const { w, fn } = mockPlatform()
    const env = await seed()

    const r = (await run(env)).results[0]
    expect(stepOf(r, "star").state).toBe("done")
    expect(stars(fn)).toEqual([EP.star])
    expect(w.starred).toBe(true)
  })

  it("收藏后任务仍未完成：取消收藏再重新收藏一次，再查一次任务状态", async () => {
    const { w, fn } = mockPlatform({ starCompletesOn: 2 })
    const env = await seed()

    const r = (await run(env)).results[0]
    const all = sent(fn)
    // star → 复核 → unstar → star → 再复核 → （领取前）profile → claim → profile
    expect(all.slice(all.indexOf(EP.star))).toEqual([EP.star, EP.tasks, EP.unstar, EP.star, EP.tasks, EP.profile, EP.claimAll, EP.profile])
    expect(stepOf(r, "star")).toMatchObject({ state: "done", msg: "Star 完成" })
    expect(w.starred).toBe(true)
  })

  it("重新收藏后平台仍未确认：记为失败并说明原因，账号在该项目上保持已收藏", async () => {
    const { w } = mockPlatform({ starCompletesOn: Infinity })
    const env = await seed()

    const r = (await run(env)).results[0]
    expect(stepOf(r, "star")).toMatchObject({ state: "fail", msg: "Star 失败：平台未确认完成" })
    expect(r.state).toBe("error")
    expect(w.starred).toBe(true)
  })

  it("兜底里重新收藏失败一次会再试一次；两次都不成功才提示收藏可能已被取消", async () => {
    // 第 1 次收藏（正常路径）成功但任务没完成；第 2 次（兜底）失败；第 3 次成功
    const { w, fn } = mockPlatform({
      starCompletesOn: 3,
      fault: (what, nth) => (what === "star" && nth === 2 ? { status: 500, body: {} } : null),
    })
    const env = await seed()

    const r = (await run(env)).results[0]
    expect(stepOf(r, "star")).toMatchObject({ state: "done", msg: "Star 完成" })
    expect(stars(fn)).toEqual([EP.star, EP.unstar, EP.star, EP.star])
    expect(w.starred).toBe(true)

    const dead = mockPlatform({
      starCompletesOn: Infinity,
      fault: (what, nth) => (what === "star" && nth >= 2 ? { status: 500, body: {} } : null),
    })
    const r2 = (await run(await seed())).results[0]
    expect(stepOf(r2, "star").msg).toContain(`账号在 ${STAR_PROJECT.path} 上可能已被取消收藏`)
    expect(r2.state).toBe("error")
    expect(dead.w.starred).toBe(false)
  })
})

describe("AtomGit 领取任务积分", () => {
  /** 平台侧任务都完成了，Star 的积分还等着领 */
  const CLAIMABLE = { ...ALL_DONE, unclaimed: 10, tasks: { ...ALL_DONE.tasks, [STAR]: 0 } }

  it("有待领取的积分：领取一次，记下领取到的积分数与领取后的余额", async () => {
    const { w, fn } = mockPlatform(CLAIMABLE)
    const env = await seed()

    const r = (await run(env)).results[0]
    expect(stepOf(r, "claim")).toMatchObject({ state: "done", msg: "领取 +10" })
    expect(r).toMatchObject({ state: "checked", msg: "+10 积分 · 余额 1120", gainedToday: 10 })
    expect(w.credits).toBe(1120)
    // 本轮没有签到：领取前的余额直接用快照里的，只多一次领取与一次领取后的余额
    expect(sent(fn)).toEqual([EP.profile, EP.signStatus, EP.tasks, EP.unclaimedTotal, EP.claimAll, EP.profile])
  })

  it("没有待领取的积分时不调用领取，该步不产生失败", async () => {
    const { fn } = mockPlatform(ALL_DONE)
    const env = await seed()

    const r = (await run(env)).results[0]
    expect(stepOf(r, "claim")).toMatchObject({ state: "none", msg: "没有待领取的积分" })
    expect(sent(fn)).not.toContain(EP.claimAll)
    expect(r.state).toBe("skipped")
  })

  it("领取请求失败时记为领取失败，已完成任务的记录不受影响", async () => {
    mockPlatform({ ...CLAIMABLE, fault: (what) => (what === "claim" ? { status: 500, body: {} } : null) })
    const env = await seed()

    const r = (await run(env)).results[0]
    expect(stepOf(r, "claim")).toMatchObject({ state: "fail", msg: "领取失败：领取接口返回 HTTP 500" })
    expect(r.state).toBe("error")
    expect((await list(env))[0]).toMatchObject({ signedToday: true, lastState: "error" })
  })

  it("同一天较晚的一轮：平台对之前完成的任务还有积分待领取时照常领取，已完成的动作不重复", async () => {
    const { w, fn } = mockPlatform({ confirmShare: false })
    const env = await seed()
    expect((await run(env)).results[0].state).toBe("error")

    // 之后平台把分享判定为完成了（状态变为已完成待领取）
    w.tasks[SHARE] = 0
    const before = fn.mock.calls.length
    const later = await run(env)
    expect(stepOf(later.results[0], "claim")).toMatchObject({ state: "done", msg: "领取 +10" })
    expect(stepOf(later.results[0], "share")).toMatchObject({ state: "already" })
    expect(sent(fn).slice(before)).not.toContain(EP.qrcode)
    expect((await list(env))[0]).toMatchObject({ signedToday: true, credits: 1147, gainedToday: 37 })
  })

  it("待领取总额接口回空正文时照样调一次领取，以平台的回答为准", async () => {
    const { fn } = mockPlatform({ unclaimed: null })
    const env = await seed()

    const r = (await run(env)).results[0]
    expect(sent(fn)).toContain(EP.claimAll)
    expect(stepOf(r, "claim").state).toBe("done")
  })
})

describe("AtomGit 积分余额与今日所得", () => {
  it("结果说明只写今日所得的总数与当前余额（签到到账 + 领取到账），不逐项列各步骤", async () => {
    mockPlatform()
    const env = await seed()

    const r = (await run(env)).results[0]
    expect(r.msg).toBe(DONE_MSG)
    // 每一步到账多少仍在 steps 里；汇总那一行只有总数，不带「今日」也不带分项
    expect(r.steps.map((s: any) => s.msg)).toEqual(["签到 +7", "分享完成", "查看热门完成", "Star 完成", "领取 +30"])
    expect(await list(env)).toMatchObject([{ credits: 1147, gainedToday: 37 }])
    // 整句要装得进通知里 80 个字符的截断
    expect(DONE_MSG.length).toBeLessThanOrEqual(80)
  })

  it("今日所得按北京时间的自然日重新计", async () => {
    const env = await seed(makeEnv(), { gainedDate: "2000-01-01", gainedToday: 99 })
    expect((await list(env))[0].gainedToday).toBe(0)
  })

  it("平台没有返回余额时结果说明不写余额，也不出现估算的数字", async () => {
    mockPlatform({ credits: null })
    const env = await seed()

    const r = (await run(env)).results[0]
    expect(r.msg).toBe("+7 积分")
    expect(await list(env)).toMatchObject([{ credits: null, gainedToday: 7 }])
  })

  it("有步骤失败时：结果说明先点名失败的步骤与原因，再写总数与余额；成功的步骤不逐项列", async () => {
    mockPlatform({ fault: (what) => (what === "star" ? blocked() : null) })
    const env = await seed()

    const r = (await run(env)).results[0]
    expect(stepOf(r, "star")).toMatchObject({ state: "fail", msg: "Star 失败：收藏接口请求被平台拦截（HTTP 418）" })
    expect(r.msg).toBe(`Star 失败：收藏接口请求被平台拦截（HTTP 418） · +${r.gainedToday} 积分 · 余额 ${(await list(env))[0].credits}`)
    // 总数里不含没做成的 Star 那一份
    expect(r.gainedToday).toBe(27)
    for (const done of ["签到 +7", "分享完成", "查看热门完成", "Star 完成", "领取 +"]) expect(r.msg).not.toContain(done)
  })

  it("多个步骤失败时按执行顺序逐个点名", async () => {
    // 小程序码接口出错让分享这一步失败，领取接口出错让领取这一步失败
    mockPlatform({ fault: (what) => (what === "qrcode" || what === "claim" ? { status: 500, body: {} } : null) })

    const env = await seed()
    const r = (await run(env)).results[0]
    expect(stepOf(r, "share").state).toBe("fail")
    expect(stepOf(r, "claim").state).toBe("fail")
    expect(r.msg).toBe(
      `${stepOf(r, "share").msg} · ${stepOf(r, "claim").msg} · +${r.gainedToday} 积分 · 余额 ${(await list(env))[0].credits}`
    )
    // 只有签到到账
    expect(r.gainedToday).toBe(7)
  })

  it("结果里带余额与整行说明，通知照用：当天已完成的只带余额", async () => {
    mockPlatform()
    const env = await seed()

    const r = (await run(env)).results[0]
    expect(r).toMatchObject({ state: "checked", credits: 1147, text: DONE_MSG })
    // 今天已完成的那一轮：说明是「今日已完成」，通知按统一写法写成「已签 · 余额 X」
    const again = (await run(env)).results[0]
    expect(again).toMatchObject({ state: "skipped", msg: "今日已完成", credits: 1147 })
    expect(again.text).toBeUndefined()
    // 通知里：做完的那一轮照用结果说明，今天已完成的那一轮写「已签 · 余额 X」
    expect(outcomeLine(r)).toBe(DONE_MSG)
    expect(outcomeLine(again)).toBe("已签 · 余额 1147")
  })
})

describe("AtomGit 任务失败与平台拦截", () => {
  it("被平台拦截（HTTP 418 的 HTML）：该步记为失败并说明被拦截", async () => {
    const { fn } = mockPlatform({ fault: (what) => (what === "star" ? blocked() : null) })
    const env = await seed()

    const r = (await run(env)).results[0]
    expect(stepOf(r, "star")).toMatchObject({ state: "fail", msg: "Star 失败：收藏接口请求被平台拦截（HTTP 418）" })
    expect((await saved(env)).lastState).toBe("error")
    expect(sent(fn)).not.toContain(EP.refresh)
  })

  it("服务端错误或非预期的结构：该步记为失败并记录原因，不影响其他步骤与账号", async () => {
    mockPlatform({ fault: (what) => (what === "claim" ? ok({ unexpected: true }) : null) })
    const r = (await run(await seed())).results[0]
    expect(stepOf(r, "claim")).toMatchObject({ state: "fail", msg: "领取失败：领取接口返回的结构不对" })
    expect(["signin", "share", "view", "star"].map((k) => stepOf(r, k).state)).toEqual(["done", "done", "done", "done"])
  })

  it("请求超时或网络中断：该步记为失败并记录原因", async () => {
    const { w } = mockPlatform({ fault: (what) => (what === "signIn" ? aborted() : null) })
    const env = await seed()

    let r = (await run(env)).results[0]
    expect(stepOf(r, "signin")).toMatchObject({ state: "fail", msg: "签到失败：签到接口请求超时" })
    expect(["share", "star"].map((k) => stepOf(r, k).state)).toEqual(["done", "done"])

    // 读取任务状态时网络中断：整轮按失败结束，不执行任何动作
    w.fault = (what) => (what === "profile" ? { throw: new TypeError("fetch failed") } : null)
    r = (await run(await seed())).results[0]
    expect(r.state).toBe("error")
    expect(r.msg).toBe("运行失败：用户资料接口请求异常：fetch failed")
    expect(r.steps.every((s: any) => s.state === "pending")).toBe(true)
  })

  it("触发限流：账号进入 30 分钟冷却，结果标记为限流并说明原因", async () => {
    const { fn } = mockPlatform({ fault: (what) => (what === "qrcode" ? { status: 429, body: {} } : null) })
    const env = await seed()

    const data = await run(env)
    const r = data.results[0]
    expect(r).toMatchObject({ state: "rate", msg: "请求过于频繁（HTTP 429），30 分钟后重试" })
    expect(data.cooling).toBe(1)
    // 限流之后整轮立即结束：后面的步骤没有执行
    expect(["signin", "share", "view", "claim"].map((k) => stepOf(r, k).state)).toEqual(["done", "fail", "pending", "pending"])
    expect(stepOf(r, "share").msg).toContain("请求过于频繁")
    expect(sent(fn)).not.toContain(EP.star)
    const left = (await saved(env)).cooldownUntil - Date.now()
    expect(left).toBeLessThanOrEqual(30 * 60000)
    expect(left).toBeGreaterThan(29 * 60000)

    // 冷却期内的非强制运行直接跳过，不发请求
    const calls = fn.mock.calls.length
    const again = await run(env)
    expect(again.results[0]).toMatchObject({ state: "rate", msg: "限流冷却中，约 30 分钟" })
    expect(again.cooling).toBe(1)
    expect(fn.mock.calls.length).toBe(calls)

    // 强制运行无视冷却
    await run(env, "?force=1")
    expect(fn.mock.calls.length).toBeGreaterThan(calls)
  })
})

describe("AtomGit 访问令牌续期", () => {
  /**
   * 平台不再认可账号保存的访问令牌。EXPIRED 是访问令牌到期后的真实形态：签发过、已过期，平台回 401；
   * INVALID 是令牌验不过，平台回 400。两种都要续期——2026-12-07 之前实现只认后者，到期后从不续期。
   */
  const STRANGERS = new Set(["at-new"])
  const EXPIRED = { tokens: STRANGERS, expired: new Set([AT]) }
  const INVALID = { tokens: STRANGERS }

  it("哪些回应算令牌失效：401（过期的 NOT_LOGIN_ERROR、没带令牌的 UNAUTHORIZED）与 400 TOKEN_INVALID_ERROR；其余都不算", () => {
    const seen = (route: Route): ApiResult => ({ status: route.status ?? 200, json: route.body, text: "", response: new Response(null) })
    for (const route of [notLogin(), unauthorized(), tokenInvalid()]) expect(isTokenInvalid(seen(route)), String(route.body)).toBe(true)
    for (const route of [err(424, "USER_OFFLINE_ERROR", "用户已下线"), err(400, "BAD_REQUEST", "今日已签到"), err(403, "FORBIDDEN", "禁止"), err(404, "NOT_PATH", "没有")]) {
      expect(isTokenInvalid(seen(route)), String(route.body)).toBe(false)
    }
    expect(isTokenInvalid(seen(ok({})))).toBe(false)
  })

  it("访问令牌过期（HTTP 401 NOT_LOGIN_ERROR）后续期一次并重试原请求，新令牌立即保存", async () => {
    const { w, fn } = mockPlatform(EXPIRED)
    const env = await seed()

    const data = await run(env)
    expect(data.results[0].state).toBe("checked")
    expect(await saved(env)).toMatchObject({ accessToken: "at-new", refreshToken: "rt-new", tokenRefreshedAt: expect.any(Number) })

    // 账号保存的令牌整轮只被拒一次，而且是按「过期」被拒的：401 NOT_LOGIN_ERROR，不是 TOKEN_INVALID_ERROR
    expect(w.rejections).toEqual([`${AT}:NOT_LOGIN_ERROR`])

    // 请求顺序：被拒 → 续期 → 带新令牌重试；整轮只续期一次
    const all = sent(fn)
    const i = all.indexOf(EP.refresh)
    expect(all.slice(i - 1, i + 2)).toEqual([EP.profile, EP.refresh, EP.profile])
    expect(all.filter((p) => p === EP.refresh)).toHaveLength(1)

    // 续期请求：表单正文与表单类型，带的是旧访问令牌与账号保存的刷新令牌
    const init = fn.mock.calls[i][1]
    const h = new Headers(init.headers)
    expect(String(init.method).toUpperCase()).toBe("POST")
    expect(h.get("content-type")).toBe("application/x-www-form-urlencoded")
    expect(init.body).toBe(`refresh_token=${RT}`)
    expect(h.get("authorization")).toBe(`Bearer ${AT}`)
    expect(new Headers(fn.mock.calls[i + 1][1].headers).get("authorization")).toBe("Bearer at-new")
  })

  it("令牌验不过（HTTP 400 TOKEN_INVALID_ERROR）同样续期一次后重试", async () => {
    const { w, fn } = mockPlatform(INVALID)
    const env = await seed()

    expect((await run(env)).results[0].state).toBe("checked")
    expect(w.rejections).toEqual([`${AT}:TOKEN_INVALID_ERROR`])
    expect(sent(fn).filter((p) => p === EP.refresh)).toHaveLength(1)
    expect(await saved(env)).toMatchObject({ accessToken: "at-new", refreshToken: "rt-new" })
  })

  it("续期没有下发新的刷新令牌时继续用旧的", async () => {
    mockPlatform({ ...EXPIRED, renew: { access: "at-new" } })
    const env = await seed()

    expect((await run(env)).results[0].state).toBe("checked")
    expect(await saved(env)).toMatchObject({ accessToken: "at-new", refreshToken: RT })
  })

  it("续期被拒绝（刷新令牌无效或过期 400、用户下线 424）时账号变为令牌失效，提示重新登录", async () => {
    for (const renew of [refreshTokenError(), err(400, "BAD_REQUEST", "会话已过期"), err(424, "USER_OFFLINE_ERROR", "用户已下线")]) {
      const { fn } = mockPlatform({ ...EXPIRED, renew })
      const env = await seed()

      const data = await run(env)
      expect(data.results[0].state, String(renew.status)).toBe("token_dead")
      expect(data.results[0].msg).toContain("重新登录")
      expect(data.failed).toBe(1)
      expect((await saved(env)).lastState).toBe("token_dead")
      // 续期之后没有别的请求
      expect(sent(fn)).toEqual([EP.profile, EP.refresh])
    }
  })

  it("没有刷新令牌时访问令牌过期：不发起续期，直接标记令牌失效", async () => {
    const { fn } = mockPlatform(EXPIRED)
    const env = await seed(makeEnv(), { refreshToken: "" })

    const data = await run(env)
    expect(data.results[0].state).toBe("token_dead")
    expect(data.results[0].msg).toContain("没有刷新令牌")
    expect(sent(fn)).toEqual([EP.profile])
  })

  it("刷新令牌已被平台作废（400 REFRESH_TOKEN_ERROR）时账号变为令牌失效，提示重新登录", async () => {
    const { fn } = mockPlatform({ ...EXPIRED, refresh: new Set() })
    const env = await seed()

    const r = (await run(env)).results[0]
    expect(r.state).toBe("token_dead")
    expect(r.msg).toContain("刷新令牌已失效")
    // 账号记录里的令牌原样保留，没有被这一轮改写
    expect(await saved(env)).toMatchObject({ accessToken: AT, refreshToken: RT })
    expect(sent(fn)).toEqual([EP.profile, EP.refresh])
  })

  it("续期成功却没拿到新令牌时标记令牌失效", async () => {
    mockPlatform({ ...EXPIRED, renew: { access: "" } })
    const env = await seed()

    const r = (await run(env)).results[0]
    expect(r.state).toBe("token_dead")
    expect(r.msg).toContain("没拿到")
  })

  it("续期接口 5xx 或被拦截只是这一轮的失败，不算令牌失效", async () => {
    for (const renew of [{ status: 503, body: {} } as Route, blocked()]) {
      const { fn } = mockPlatform({ ...EXPIRED, renew })
      const env = await seed()

      const r = (await run(env)).results[0]
      expect(r.state, String(renew.status)).toBe("error")
      expect(r.msg).toContain("续期")
      expect(sent(fn)).not.toContain(EP.qrcode)
    }
  })

  it("运行中途访问令牌过期：续期成功就重试那一步并做完这一轮", async () => {
    const { w, fn } = mockPlatform()
    const env = await seed()

    w.fault = (what) => {
      if (what !== "qrcode") return null
      // 平台在运行中途不再认可旧令牌：之后带旧令牌的请求都按「过期」被拒
      w.tokens = new Set(["at-new"])
      w.expired = new Set([AT])
      return null
    }
    const r = (await run(env)).results[0]
    expect(r.state).toBe("checked")
    expect(r.msg).toBe(DONE_MSG)
    expect(await saved(env)).toMatchObject({ accessToken: "at-new", refreshToken: "rt-new" })

    // 顺序：小程序码被拒 → 续期 → 带新令牌重试小程序码；之后的请求都带新令牌
    const all = sent(fn)
    const i = all.indexOf(EP.refresh)
    expect(all.slice(i - 1, i + 2)).toEqual([EP.qrcode, EP.refresh, EP.qrcode])
    expect(all.filter((p) => p === EP.refresh)).toHaveLength(1)
    for (const c of fn.mock.calls.slice(i + 1)) {
      if (c[0] !== HOME_URL) expect(new Headers(c[1].headers).get("authorization"), String(c[0])).toBe("Bearer at-new")
    }
  })

  it("运行中途访问令牌过期且续期不了：整轮立即结束，已完成的步骤保留结果", async () => {
    const { w, fn } = mockPlatform({ renew: refreshTokenError() })
    const env = await seed()

    w.fault = (what) => (what === "qrcode" ? notLogin() : null)
    const r = (await run(env)).results[0]
    expect(r.state).toBe("token_dead")
    expect(["signin", "share", "view"].map((k) => stepOf(r, k).state)).toEqual(["done", "fail", "pending"])
    expect(r.msg).toContain("重新登录")
    // 续期被拒之后没有别的请求
    expect(sent(fn).slice(-1)[0]).toBe(EP.refresh)
  })

  it("添加时带了刷新令牌的账号，之后访问令牌到期也能自动续期", async () => {
    const { w, fn } = mockPlatform()
    const env = makeEnv()
    const added = await body(await post(env, "/api/add", { cookie: `${COOKIE.access}=${AT}; ${COOKIE.refresh}=${RT}` }))

    // 访问令牌到期：平台回 401，账号带着添加时解析出的刷新令牌续期
    w.tokens = new Set(["at-new"])
    w.expired = new Set([AT])
    expect((await run(env)).results[0].state).toBe("skipped")
    expect(sent(fn)).toContain(EP.refresh)
    expect(await saved(env, added.id)).toMatchObject({ accessToken: "at-new", refreshToken: "rt-new" })
  })
})

describe("AtomGit 停用的账号", () => {
  const setEnabled = (env: any, id: string, enabled: boolean) => vaultFor(env, "atomgit").setEnabled(id, enabled)
  /** 停用账号专用的访问令牌：与 AT 没有前缀包含关系，方便核对请求里带的是谁的 */
  const AT_OFF = "off.payload.sig-off"

  it("停用的账号不跑、不请求平台、不出现在结果里，强制模式也不例外；其余账号照常", async () => {
    const { fn } = mockPlatform()
    const env = await seed(makeEnv(), {}, "on", "启用中")
    await seed(env, { enabled: false, accessToken: AT_OFF }, "off", "已停用")

    const data = await run(env, "?force=1")
    expect(data.results.map((r: any) => r.id)).toEqual(["on"])
    expect(data.results[0].state).toBe("checked")
    expect(data).toMatchObject({ accounts: 1, checked: 1, disabled: 1 })
    const calls = JSON.stringify(fn.mock.calls)
    expect(calls).toContain(AT)
    expect(calls).not.toContain(AT_OFF)
  })

  it("账号全部停用时，这一轮不向平台发任何请求", async () => {
    const { fn } = mockPlatform()
    const env = await seed(makeEnv(), { enabled: false }, "off1", "一")
    await seed(env, { enabled: false }, "off2", "二")

    expect(await run(env)).toMatchObject({ accounts: 0, disabled: 2, results: [] })
    expect(fn).not.toHaveBeenCalled()
  })

  it("重新启用后照常执行，今日所得接着停用前已到账的数累计", async () => {
    mockPlatform()
    const env = await seed(makeEnv(), { enabled: false, gainedDate: bjDay(), gainedToday: 20 }, "off", "已停用")
    expect((await run(env)).disabled).toBe(1)

    await setEnabled(env, "off", true)
    const data = await run(env)
    expect(data.results[0]).toMatchObject({ id: "off", state: "checked", gainedToday: 57 })
    expect(data.disabled).toBe(0)
  })

  it("列表里的启用状态：停用的为 false，记录里没有这个字段时为 true", async () => {
    const env = await seed(makeEnv(), {}, "on", "启用中")
    await seed(env, { enabled: false }, "off", "已停用")

    const byId = Object.fromEntries((await list(env)).map((a: any) => [a.id, a.enabled]))
    expect(byId).toEqual({ on: true, off: false })
  })

  describe("诊断接口", () => {
    it("指定的账号停用时返回 400 并说明已停用，不请求平台", async () => {
      const { fn } = mockPlatform()
      const env = await seed(makeEnv(), { enabled: false })

      const res = await get(env, "/api/inspect?id=a1")
      expect(res.status).toBe(400)
      expect(await body(res)).toEqual({ error: "账号已停用：先启用再诊断" })
      expect(fn).not.toHaveBeenCalled()
    })

    it("不带 id 时取第一个启用中的账号，不碰停用的", async () => {
      const { fn } = mockPlatform()
      const env = await seed(makeEnv(), { enabled: false, accessToken: AT_OFF }, "off", "已停用")
      await seed(env, {}, "on", "启用中")

      const res = await get(env, "/api/inspect")
      expect(res.status).toBe(200)
      expect(await body(res)).toMatchObject({ label: "启用中" })
      const calls = JSON.stringify(fn.mock.calls)
      expect(calls).toContain(AT)
      expect(calls).not.toContain(AT_OFF)
    })

    it("不带 id 且账号全部停用时沿用「没有可诊断的账号」，不请求平台", async () => {
      const { fn } = mockPlatform()
      const env = await seed(makeEnv(), { enabled: false })

      const res = await get(env, "/api/inspect")
      expect(res.status).toBe(404)
      expect((await body(res)).error).toContain("没有可诊断的账号")
      expect(fn).not.toHaveBeenCalled()
    })
  })
})

describe("AtomGit 诊断接口", () => {
  it("返回每个每日任务的状态、签到状态、待领取积分、余额与积分流水，不含令牌与联系方式", async () => {
    const { w } = mockPlatform({ unclaimed: 10 })
    w.tasks[SHARE] = 0
    w.tasks[VIEW] = 1
    const env = await seed()

    const res = await get(env, "/api/inspect?id=a1")
    expect(res.status).toBe(200)
    const text = await res.text()
    const d = JSON.parse(text)
    expect(d).toMatchObject({ label: "主号", credits: 1110, unclaimed: 10 })
    expect(d.signin).toMatchObject({ signedIn: false, awardIndex: 0, scores: SCORES, award: 7 })
    expect(d.tasks.map((t: any) => [t.name, t.statusText])).toEqual([
      ["signin", "未完成"],
      [SHARE, "已完成，待领取"],
      [VIEW, "已领取"],
      [STAR, "未完成"],
      ["daily-update-project", "未完成"],
      ["month-use-atomcode", "未完成"],
    ])
    expect(d.scoreLog[0]).toMatchObject({ taskId: 1, scoreChange: 7, reason: "每日签到" })
    for (const leak of [AT, RT, "accessToken", "refreshToken", "example.com", "13800000000", COOKIE.access]) {
      expect(text, leak).not.toContain(leak)
    }
  })

  it("积分流水拿不到不影响诊断的其余部分", async () => {
    mockPlatform({ fault: (what) => (what === "scoreLog" ? { status: 500, body: {} } : null) })
    const env = await seed()

    const d = await body(await get(env, "/api/inspect?id=a1"))
    expect(d.credits).toBe(1110)
    expect(d.scoreLog).toEqual([])
  })

  it("没有可诊断的账号", async () => {
    const res = await get(makeEnv(), "/api/inspect")
    expect(res.status).toBe(404)
    expect((await body(res)).error).toContain("没有可诊断的账号")
  })

  it("诊断时访问令牌已过期：自动续期后照常返回诊断信息，新令牌保存进账号", async () => {
    mockPlatform({ tokens: new Set(["at-new"]), expired: new Set([AT]) })
    const env = await seed()

    const d = await body(await get(env, "/api/inspect?id=a1"))
    expect(d.credits).toBe(1110)
    expect(await saved(env)).toMatchObject({ accessToken: "at-new", refreshToken: "rt-new" })
  })

  it("诊断时令牌失效且续期被拒：返回令牌失效的说明，不返回任务与积分信息", async () => {
    // 访问令牌已过期（401），续期又被拒：刷新令牌也作废了
    mockPlatform({ tokens: new Set(["at-new"]), expired: new Set([AT]), renew: refreshTokenError() })
    const env = await seed()

    const res = await get(env, "/api/inspect?id=a1")
    // 平台的拒绝不能透传成 401，否则控制台会以为自己的登录失效
    expect(res.status).toBe(502)
    const d = await body(res)
    expect(d.tokenDead).toBe(true)
    expect(d.error).toContain("令牌失效")
    expect(d.credits).toBeUndefined()
    expect(d.tasks).toBeUndefined()
  })
})

describe("AtomGit 路由", () => {
  it("/api/run 接受 ADMIN_TOKEN 或 CRON_SECRET，其余接口只认 ADMIN_TOKEN", async () => {
    const env = await seed()
    mockPlatform(ALL_DONE)

    expect((await post(env, "/api/run", {}, { "X-Cron-Secret": "cron-secret" })).status).toBe(200)
    // 外壳驱动平台模块时只带 X-Admin-Token，值可能是 CRON_SECRET
    expect((await post(env, "/api/run", {}, { "X-Admin-Token": "cron-secret" })).status).toBe(200)
    expect((await post(env, "/api/run", {}, { "X-Admin-Token": "nope" })).status).toBe(401)
    expect((await post(env, "/api/run", {}, {})).status).toBe(401)

    expect((await get(env, "/api/list", { "X-Cron-Secret": "cron-secret" })).status).toBe(401)
    expect((await get(env, "/api/list")).status).toBe(200)
  })

  it("改名与删除", async () => {
    const env = await seed()

    expect((await post(env, "/api/rename", { id: "a1", label: "新名" })).status).toBe(200)
    expect((await list(env))[0].label).toBe("新名")
    expect((await post(env, "/api/rename", { id: "a1", label: "  " })).status).toBe(400)

    expect(await body(await post(env, "/api/remove", { id: "a1" }))).toMatchObject({ ok: true })
    expect(await list(env)).toEqual([])
    expect((await post(env, "/api/remove", { id: "a1" })).status).toBe(404)
  })

  it("未带口令、未知路径与非接口路径", async () => {
    const env = await seed()
    expect((await get(env, "/api/list", {})).status).toBe(401)
    expect((await get(env, "/api/nope")).status).toBe(404)
    expect((await get(env, "/")).status).toBe(404)
  })
})

describe("AtomGit 环境装配", () => {
  it("账号落在 atomgit: 前缀下，而不是双重前缀；KV 里不是明文", async () => {
    mockPlatform(ALL_DONE)
    const outer = makeEnv()

    const res = await call(atomgitEnv(outer), "/api/add", { method: "POST", headers: ADMIN, body: JSON.stringify({ cookie: AT }) })
    expect(res.status).toBe(200)

    const keys = [...outer.data.store.keys()].sort()
    expect(keys.some((k) => k.startsWith("atomgit:acct:"))).toBe(true)
    expect(keys).toContain("atomgit:index:accounts")
    expect(keys.filter((k) => k.startsWith("atomgit:atomgit:"))).toEqual([])
    expect([...outer.data.store.values()].join("\n")).not.toContain(AT)
  })
})
