/** AtomGit 接口与常量：随站点改版时集中修改这里 */

/** 接口域名；页面地址只出现在上报请求的头里 */
export const BASE = "https://web-api.atomgit.com"
export const SITE = "https://atomgit.com"
/** 成长中心：任务卡「去完成」上报所在的页面，也是之后各个页面的来源页 */
export const POINTS_URL = `${SITE}/setting/points`
/** 成长中心里的邀请页：分享任务跳转过去的地方 */
export const INVITE_URL = `${POINTS_URL}?type=invite`
/** 任务卡「查看热门项目」跳转到的首页地址 */
export const HOME_URL = `${SITE}/?p=seo`

/** 上报头里的页面标题：邀请页是成长中心的一个标签，标题相同 */
export const PAGE_TITLE = { points: "成长中心", home: "AtomGit" } as const

/** Star 的目标：公开项目 MindSpore/mindspore */
export const STAR_PROJECT = { id: "8513439", path: "mindspore/mindspore" } as const

export const EP = {
  profile: "/uc/api/v1/user/oauth/userInfo",
  signStatus: "/uc/api/v1/task/v2/sign_status",
  signIn: "/uc/api/v1/task/sign-in",
  /** 任务目录；limit 必填 */
  tasks: "/uc/api/v1/task/v2/uncompleted",
  unclaimedTotal: "/uc/api/v1/task/total-unclaimed-rewards",
  claimAll: "/uc/api/v1/task/claim-all",
  scoreLog: "/uc/api/v1/score-log",
  /** 分享任务里生成邀请小程序码 */
  qrcode: "/uc/api/v1/invite/miniprogram/qrcode",
  /** 前端埋点的上报入口，事件名放在查询串的 event_id 里 */
  report: "/api/v1/report",
  star: `/api/v2/projects/${STAR_PROJECT.id}/star`,
  unstar: `/api/v2/projects/${STAR_PROJECT.id}/unstar`,
  refresh: "/uc/api/v1/user/token/refresh",
} as const

/** 项目简要信息：用项目的完整路径换项目 id */
export const projectSimple = (path: string) => `/api/v2/projects/${encodeURIComponent(path)}/simple`
export const reportUrl = (eventId: string) => `${EP.report}?event_id=${encodeURIComponent(eventId)}`
export const tasksUrl = `${EP.tasks}?limit=20`

/**
 * 四个任务在任务目录里的 name 与 task_id。步骤按 name 匹配目录，task_id 只用在上报里；
 * 平台调整 id 时只改这里。
 */
export const TASK = {
  signin: { name: "signin", id: 1 },
  share: { name: "daily-invite-share", id: 77 },
  view: { name: "daily-view-recommended", id: 59 },
  star: { name: "daily-star-project", id: 62 },
} as const
/** 任务目录里的 status：2 未完成，0 已完成待领取，1 已领取 */
export const TASK_TODO = 2

/** 前端埋点的事件名 */
export const EVENT = {
  /** 任务卡「去完成」按钮 */
  goComplete: "score_task_go_to_complete",
  inviteShow: "page_show",
  inviteClick: "page_click",
  pageview: "pageview",
  hotClick: "PC_PageClick",
} as const

/** 分享：邀请页展示与点击上报的载荷，以及小程序码的请求体，照前端的写法 */
export const INVITE_SHOW = { module_name: "常规邀请_PC" }
export const INVITE_CLICK = { button_name: "常规邀请_生成邀请图片_PC" }
export const QRCODE_BODY = { custom_params: "utm_source=ic_p", page: "pages/index/index", env: "release" }

/** 查看热门项目：点击上报里标识首页热门板块的模块名 */
export const HOT_MODULE = "推荐_今日热门"
/** 首页热门板块每页几张卡片；卡片在板块里的序号 repo_index 由页码与页内序号算出 */
export const HOT_PER_PAGE = 6
/** 点第 2 页的第 1 张：与实测通过的那次点击一致 */
export const HOT_TARGET = { page: 2, idx: 0 }

/** 与浏览器请求一致的 UA */
export const UA =
  "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/155.0.0.0 Safari/537.36"

export const TIMEOUT_MS = 20000 // 单次请求超时
export const COOLDOWN_MIN = 30 // 撞 429 后冷却多久

/** 动作发出后等一会儿再复核任务状态：平台把任务标记为已完成需要一点时间（实测 3 秒内） */
export const timing = { confirmDelayMs: 1500 }

/** 认证 cookie 的名字；站点与 GitCode 同源，沿用了同样的命名 */
export const COOKIE = {
  access: "GITCODE_ACCESS_TOKEN",
  refresh: "GITCODE_REFRESH_TOKEN",
} as const

/**
 * OAuth 授权（参考 atomcode 的公开授权参数）。应用需要自己在 AtomGit 开放平台注册：
 * 环境变量 ATOMGIT_OAUTH_CLIENT_ID / ATOMGIT_OAUTH_CLIENT_SECRET / ATOMGIT_OAUTH_REDIRECT_URI
 * 分别填注册得到的 client_id、client_secret 与回调地址（要与注册时填的一致，
 * 可以是 http://127.0.0.1:<端口>/... 或部署域名）。scope 沿用 user_info projects。
 */
export const OAUTH = {
  authorize: "https://atomgit.com/oauth/authorize",
  token: "https://atomgit.com/oauth/token",
  clientId: "85a8b0099b4144a19a7542d5cc90fdcc",
  redirectUri: "https://acs.atomgit.com/callback",
  scope: "user_info projects",
} as const

/** 从环境变量取 OAuth 应用配置；没有配置 client_secret 时视为未启用 */
export function oauthConfig(env: any) {
  const clientId = String(env?.ATOMGIT_OAUTH_CLIENT_ID || OAUTH.clientId)
  const clientSecret = String(env?.ATOMGIT_OAUTH_CLIENT_SECRET || "")
  const redirectUri = String(env?.ATOMGIT_OAUTH_REDIRECT_URI || OAUTH.redirectUri)
  const scope = String(env?.ATOMGIT_OAUTH_SCOPE || OAUTH.scope)
  return { clientId, clientSecret, redirectUri, scope, enabled: !!clientSecret }
}

/** 发起授权的链接；force_login 与官方写法一致 */
export const authorizeUrl = (cfg: { clientId: string; redirectUri: string; scope: string }, state: string) =>
  `${OAUTH.authorize}?${new URLSearchParams({
    client_id: cfg.clientId,
    redirect_uri: cfg.redirectUri,
    response_type: "code",
    state,
    scope: cfg.scope,
    force_login: "true",
  }).toString()}`
