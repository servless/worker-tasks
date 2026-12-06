/** Trae 接口与客户端常量：随官网版本更新时集中修改这里 */
export const API = "https://api.trae.cn"

export const EP = {
  claim: "/trae/api/v2/ug/checkin_credits/claim",
  status: "/trae/api/v2/ug/checkin_credits/status",
  entitle: "/trae/api/v2/pay/user_current_entitlement_list",
  exchange: "/trae/api/v3/oauth/ExchangeToken",
  exchangeLegacy: "https://api.trae.com.cn/cloudide/api/v3/trae/oauth/ExchangeToken",
}

export const CLIENT_ID_IDE = "ono9krqynydwx5"
export const CLIENT_ID_OLD = "en1oxy7wnw8j9n"
export const IDE_VERSION = "1.107.1"
export const UA = "Trae/" + IDE_VERSION

/* 扫码登录（网页授权）用到的固定参数，随官网版本更新而变 */
export const AUTHORIZE_BASE = "https://www.trae.cn"
export const OAUTH_APP_ID = "6eefa01c-1036-4c7e-9ca5-d891f63bfcd8"
export const OAUTH_APP_VERSION = "3.3.100"
export const OAUTH_PLUGIN_VERSION = "2.3.83560"

/* 回调地址：官网只认 http://127.0.0.1:<端口>，换成域名（包括 localhost、https、无端口）
   都会让登录页立刻显示「登录失败 · 网络错误」，与扫码无关。
   所以固定指向本机一个没有服务的端口：登录完成后浏览器会停在一个打不开的页面，
   用户把地址栏里的整段链接粘回控制台即可完成绑定。 */
export const CALLBACK_LOCAL = "http://127.0.0.1:17388/authorize"
/* Trae 产品线的授权参数：client_id 与 platform 必须成对，随官网版本更新而变 */
export const TRAE_LINE = { authFrom: "trae", clientId: "ono9krqynydwx5", platform: "IDE_PC", label: "Trae" }
export const LOGIN_TTL = 900 // 登录会话 15 分钟
export const LOGIN_LATEST = "login:latest"

export const REQ_BODY = '{"req_source": 1}'
export const CODE_OK = 0
export const CODE_ALREADY = 9095
export const CODE_RATE = 9074
export const AUTH_FAIL_CODES = [1001, 1002, 401, 403]
export const COOLDOWN_MIN = 55
export const PEAK_COOLDOWN_MIN = 12
