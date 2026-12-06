/** Qoder 国内版接口与客户端常量：随客户端版本更新时集中修改这里 */

/* 只做国内版：qoder.com.cn，授权页与接口同构，
   差别只在域名、client_id、redirect_uri 和接口语言。 */
export const REGION = {
  key: "cn",
  name: "国内版",
  web: "https://qoder.com.cn",
  api: "https://openapi.qoder.com.cn",
  clientId: "",
  redirectUri: "",
  lang: "zh-CN",
}

export const EP = {
  devicePage: "/device/selectAccounts",
  poll: "/api/v1/deviceToken/poll",
  refresh: "/api/v1/deviceToken/refresh",
  campaigns: "/sash/api/v1/me/campaigns",
}

export const CLIENT_TYPE = "10"
export const UA = "Qoder"
export const LOGIN_TTL = 900 // 授权会话 15 分钟
export const COOLDOWN_MIN = 30 // 撞 429 后冷却多久

export const CLIENT_VERSION = "0.4.8"
export const MACHINE_OS = "x86_64_win32"
export const MACHINE_HOSTNAME = "DESKTOP"
