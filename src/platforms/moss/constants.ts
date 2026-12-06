/** MoSS Create 接口与常量：随站点改版时集中修改这里 */

export const BASE = "https://create.moss.cn"

/** profile 用来校验登录态并取用户名；wallet 即签到动作（触发每日登录奖励）；refresh 凭 refresh cookie 换新令牌 */
export const EP = {
  profile: "/api/v1/user/profile",
  wallet: "/api/v1/wallet",
  refresh: "/api/v1/auth/token/refresh",
}

/** 与浏览器实际请求一致的 UA */
export const UA =
  "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/155.0.0.0 Safari/537.36"

export const TIMEOUT_MS = 20000 // 单次请求超时
export const COOLDOWN_MIN = 30 // 撞 429 后冷却多久
/** 加载列表时刷新余额用的超时：刷新只是顺带的事，不能拖慢列表 */
export const CREDIT_TIMEOUT_MS = 8000
/** 列表里的余额在这么久之内不重复向平台查询 */
export const CREDIT_FRESH_MS = 60 * 1000

/** 认证 cookie：站点本域与 moss.cn 跨子域各一套（值相同），scope 是固定的会话作用域标记 */
export const COOKIE = {
  access: "access_token",
  refresh: "refresh_token",
  sharedAccess: "moss_studio_prod_access_token",
  sharedRefresh: "moss_studio_prod_refresh_token",
  scope: "moss_studio_prod_session_scope",
  scopeValue: "v1",
} as const

/** 积分的最小单位是 0.01：接口里的 5000 即 50.00 积分 */
export const CREDIT_UNIT = 100

/**
 * 「每日登录奖励」在钱包里的来源标识（实测为 log_in_daily_0811）。后面的数字是活动编号，
 * 平台换活动时会变，所以按前缀认；这个来源当前的剩余积分就是当天签到得到的
 */
export const DAILY_SOURCE_PREFIX = "log_in_daily"
