/** CodeArts（华为云 DevCloud）接口与常量：随站点改版时集中修改这里 */

/** 接口域名；页面地址只出现在请求头里 */
export const BASE = "https://devcloud.cn-north-4.huaweicloud.com"
/** 控制台首页：请求的 referer/origin 与它一致 */
export const HOME_URL = `${BASE}/chat/home`

export const EP = {
  /** 活动奖励领取：每日签到的实际动作 */
  claim: "/chat/PromptCenterService/v1/ops/claim",
  /** 权益包概览：积分余额在这里查 */
  overview: "/chat/snap-manager/v1/package/overview",
} as const

/** 概览接口带毫秒时间戳防缓存，与页面请求一致 */
export const overviewUrl = () => `${EP.overview}?_=${Date.now()}`

/** 活动编号：平台活动更替时改这里 */
export const CAMPAIGN_ID = "34"
/** 领取体：幂等键按天固定（北京时间），同一天的重试与补跑不会重复领取 */
export const claimBody = (day: string) => ({
  campaignId: CAMPAIGN_ID,
  idempotentKey: `claim_${CAMPAIGN_ID}_${day}`,
  channel: "WEB",
})

/** cftk 令牌在 Cookie 里的字段名；请求头 cftk 与它同值 */
export const COOKIE_CFTK = "devclouddevuibjtcftk"
/** 判断粘贴文本里有没有会话字段时的候选；命中任意一个才算像登录态 */
export const SESSION_COOKIES = ["cbc-sid", "SessionID", "devclouddevuibjJ_SESSION_ID"]

/** 与浏览器请求一致的 UA */
export const UA =
  "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/155.0.0.0 Safari/537.36"

/** 静态请求头：凭据类（Cookie、cftk）由调用方按账号带上 */
export function baseHeaders(): Record<string, string> {
  return {
    accept: "application/json, text/plain, */*",
    "accept-language": "zh-CN,zh;q=0.9",
    "agent-type": "PromptCenter",
    "x-codearts-doer-scenario-type": "web",
    "x-language": "zh-cn",
    language: "zh-cn",
    "x-requested-with": "XMLHttpRequest",
    origin: BASE,
    referer: HOME_URL,
    "user-agent": UA,
  }
}

export const TIMEOUT_MS = 20000 // 单次请求超时
