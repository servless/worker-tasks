import { addV2ex, listV2ex, previewV2exTotp, removeV2ex, renameV2ex, runV2exAll, setV2exTotp } from "./platforms/v2ex/index"
import { BackupError } from "./backup/envelope"
import { exportBackup } from "./backup/export"
import { importBackup } from "./backup/restore"
import { addDomain, listDomains, removeDomain, runDomainCheck, saveDomainNames, setDomainEnabled } from "./find/domain"
import { htmlResponse, json, readBody, textResponse } from "./core/http"
import { requireAdmin, requireCron, requireRun } from "./core/auth"
import { bjIso } from "./core/time"
import { PAGE } from "./console/page"
import { loadState, stepRun } from "./runner"
import { PLATFORMS, vaultFor, type Platform } from "./vault"
import {
  Atomgit,
  Codearts,
  Moss,
  Netease,
  Qoder,
  Trae,
  WorkBuddy,
  atomgitEnv,
  codeartsEnv,
  dispatchStep,
  errorResponse,
  executeUnit,
  hasSelfBinding,
  localExecutor,
  mossEnv,
  neteaseEnv,
  qoderEnv,
  remoteExecutor,
  repath,
  runAll,
  traeEnv,
  wbEnv,
} from "./shell"
import {
  QQ_OPENID_HELPER,
  loadNotifyConfig,
  notifyChannels,
  notifyConfigForUi,
  notifyRun,
  saveNotifyConfig,
} from "./notify/report"

/** 平台模块的 fetch 可能不返回响应（内部提前 return），统一兜底成 502 */
async function relay(p: Promise<Response | undefined>): Promise<Response> {
  return (await p) ?? json({ error: "platform returned no response" }, 502)
}

/** 备份接口的错误：口令、文件格式之类的问题返回 400，其余按 500 */
function backupError(e: any): Response {
  return json({ error: e?.message || String(e) }, e instanceof BackupError ? e.status : 500)
}

export default {
  async fetch(request: Request, env: any, ctx: any): Promise<Response> {
    const url = new URL(request.url)
    const path = url.pathname.replace(/\/+$/, "") || "/"
    const method = request.method.toUpperCase()

    try {
      if (path === "/" || path === "/index.html") return htmlResponse(PAGE)

      if (path === "/cron") {
        const c = requireCron(request, env)
        if (!c.ok) return c.res!
        return json(await runAll(env, url.origin, false, true, ctx))
      }

      // Trae 的授权链接里回调地址写死为 <origin>/oauth/callback，必须留在根路径
      // /authorize 是同一个回调的别名：本地用 --port 17388 起 dev 时，
      // 浏览器会被送到 127.0.0.1:17388/authorize，直接接住即可免去复制粘贴
      if ((path === "/oauth/callback" || path === "/authorize") && method === "GET") {
        return relay(Trae.fetch(repath(request, "/oauth/callback"), traeEnv(env), ctx))
      }
      if (path === "/oauth/probe") return textResponse("ok")

      if (path === "/api/ping" && method === "GET") {
        const a = requireAdmin(request, env)
        return a.ok ? json({ ok: true }) : a.res!
      }

      if (path === "/api/run-all" && method === "POST") {
        const a = requireAdmin(request, env)
        if (!a.ok) return a.res!
        const force = url.searchParams.get("force") === "1"
        return json(await runAll(env, url.origin, force, false, ctx))
      }

      // 调度用的内部接口：推进一批任务与执行单个任务单元。只认执行口令
      if (path === "/internal/run/step" && method === "POST") {
        const a = requireRun(request, env)
        if (!a.ok) return a.res!
        const remote = hasSelfBinding(env)
        const state = await stepRun(
          env,
          url.searchParams.get("runId") || "",
          remote ? remoteExecutor(url.origin) : localExecutor(url.origin),
          remote ? (e: any, id: string, c: any) => dispatchStep(e, url.origin, id, c) : undefined,
          ctx
        )
        return json({ ok: true, next: state.next, done: state.done })
      }

      if (path === "/internal/run/unit" && method === "POST") {
        const a = requireRun(request, env)
        if (!a.ok) return a.res!
        const state = await loadState(env, url.searchParams.get("runId") || "")
        const task = state?.tasks?.[Number(url.searchParams.get("index"))]
        if (!state || !task) return json({ error: "任务不存在" }, 404)
        try {
          return json(await executeUnit(env, task, state.force, url.origin))
        } catch (e: any) {
          return json({ error: e?.message || String(e) }, 500)
        }
      }

      // 账号启用 / 停用：六个平台共用一条，开关状态存在加密的账号记录里。
      // 校验有先后：先验口令，再看请求本身是否合法，最后才看账号在不在
      if (path === "/api/account/enabled" && method === "POST") {
        const a = requireAdmin(request, env)
        if (!a.ok) return a.res!
        const body = await readBody(request)
        const platform = String(body?.platform ?? "")
        const id = String(body?.id ?? "").trim()
        if (!(PLATFORMS as readonly string[]).includes(platform)) return json({ error: "平台不正确" }, 400)
        if (!id) return json({ error: "缺少 id" }, 400)
        if (typeof body?.enabled !== "boolean") return json({ error: "enabled 必须是 true 或 false" }, 400)
        const acct = await vaultFor(env, platform as Platform).setEnabled(id, body.enabled)
        return acct ? json({ ok: true, platform, id, enabled: body.enabled }) : json({ error: "账号不存在" }, 404)
      }

      // 备份：导出 / 导入全部持久数据。导出能把凭据带出 Worker，所以只认管理口令
      if (path === "/api/backup/export" && method === "POST") {
        const a = requireAdmin(request, env)
        if (!a.ok) return a.res!
        const body = await readBody(request)
        try {
          return await exportBackup(env, String(body?.password ?? ""))
        } catch (e) {
          return backupError(e)
        }
      }

      if (path === "/api/backup/import" && method === "POST") {
        const a = requireAdmin(request, env)
        if (!a.ok) return a.res!
        const body = await readBody(request)
        try {
          return json(await importBackup(env, body?.backup, String(body?.password ?? ""), body?.mode))
        } catch (e) {
          return backupError(e)
        }
      }

      // 本机脚本：用 WebSocket 抓 user_openid（不需要域名/备案）
      if (path === "/qq/openid-helper.mjs" && method === "GET") {
        return textResponse(QQ_OPENID_HELPER, "text/javascript; charset=utf-8")
      }

      // 通知配置：读 / 写
      if (path === "/api/notify" && method === "GET") {
        const a = requireAdmin(request, env)
        if (!a.ok) return a.res!
        return json(await notifyConfigForUi(env))
      }

      if (path === "/api/notify" && method === "POST") {
        const a = requireAdmin(request, env)
        if (!a.ok) return a.res!
        const body = await readBody(request)
        const prev: any = await loadNotifyConfig(env)

        // 普通字段：空值即清空；密码字段：空值沿用上一次保存的，避免「没改就丢」
        const merge = (prevCh: any, nextCh: any, plain: string[] = [], secret: string[] = [], bool: string[] = []) => {
          // 整个渠道没传就原样保留，避免只更新一个渠道时把别的清空
          if (!nextCh) return prevCh || { enabled: false }
          const out: any = { enabled: nextCh.enabled !== false }
          for (const k of plain) out[k] = String(nextCh?.[k] ?? "").trim()
          for (const k of secret) out[k] = String(nextCh?.[k] ?? "").trim() || String(prevCh?.[k] ?? "")
          for (const k of bool) out[k] = !!nextCh?.[k]
          return out
        }

        const cfg = {
          telegram: merge(prev.telegram, body.telegram, ["chatId"], ["token"]),
          qq: merge(prev.qq, body.qq, ["appId", "openid"], ["secret"], ["sandbox"]),
          bark: merge(prev.bark, body.bark, ["server"], ["token"]),
          lark: merge(prev.lark, body.lark, [], ["token", "secret"]),
          feishu: merge(prev.feishu, body.feishu, [], ["token", "secret"]),
          dingtalk: merge(prev.dingtalk, body.dingtalk, [], ["token", "secret"]),
          ntfy: merge(prev.ntfy, body.ntfy, ["server"], ["token", "auth"]),
        }
        await saveNotifyConfig(env, cfg)

        const ch = await notifyChannels(env)
        return json({ ok: true, channels: Object.keys(ch) })
      }

      // 按当前配置发一条示例通知，用来验证配置对不对
      if (path === "/api/notify/test" && method === "POST") {
        const a = requireAdmin(request, env)
        if (!a.ok) return a.res!
        const ch = await notifyChannels(env)
        if (!Object.keys(ch).length) {
          return json({ error: "还没有配置通知渠道：先在页面的「通知」里填好至少一个渠道" }, 400)
        }
        const demo = {
          at: bjIso(),
          trae: { results: [{ label: "示例账号", state: "checked", msg: "+50 积分" }] },
          wb: { results: [{ label: "示例主号", state: "skipped", msg: "今日已完成" }] },
          qoder: { results: [{ label: "示例号", state: "checked", msg: "领取成功 +100 credits" }] },
        }
        const r = await notifyRun(env, demo)
        return json({ ...r, channels: Object.keys(ch) })
      }

      // v2ex：多账号管理（与三个主平台同款）
      if (path === "/v2ex/api/list" && method === "GET") {
        const a = requireAdmin(request, env)
        if (!a.ok) return a.res!
        return json(await listV2ex(env))
      }

      if (path === "/v2ex/api/add" && method === "POST") {
        const a = requireAdmin(request, env)
        if (!a.ok) return a.res!
        const body = await readBody(request)
        const r: any = await addV2ex(env, body?.cookie, body?.label, body?.totpSecret)
        return json(r, r.error ? 400 : 200)
      }

      if (path === "/v2ex/api/rename" && method === "POST") {
        const a = requireAdmin(request, env)
        if (!a.ok) return a.res!
        const body = await readBody(request)
        const r: any = await renameV2ex(env, String(body?.id || ""), String(body?.label || ""))
        return json(r, r.error ? 400 : 200)
      }

      if (path === "/v2ex/api/remove" && method === "POST") {
        const a = requireAdmin(request, env)
        if (!a.ok) return a.res!
        const body = await readBody(request)
        const r: any = await removeV2ex(env, String(body?.id || ""))
        return json(r, r.error ? 400 : 200)
      }

      // 给已有账号补、改或清除 TOTP 密钥：密钥留空表示清除
      if (path === "/v2ex/api/totp" && method === "POST") {
        const a = requireAdmin(request, env)
        if (!a.ok) return a.res!
        const body = await readBody(request)
        const r: any = await setV2exTotp(env, String(body?.id || ""), String(body?.totpSecret || ""))
        return json(r, r.error ? 400 : 200)
      }

      // 两步验证诊断：当前与相邻时间窗的动态码，和手机验证器比对定位时间偏差或密钥错误
      if (path === "/v2ex/api/totp-preview" && method === "GET") {
        const a = requireAdmin(request, env)
        if (!a.ok) return a.res!
        const r: any = await previewV2exTotp(env, url.searchParams.get("id") || "")
        return json(r, r.error ? 400 : 200)
      }

      if (path === "/v2ex/api/run" && method === "POST") {
        const a = requireAdmin(request, env)
        if (!a.ok) return a.res!
        const body = await readBody(request)
        const force = body?.force === true || url.searchParams.get("force") === "1"
        return json(await runV2exAll(env, force, url.searchParams.get("id") || ""))
      }

      // 域名可注册状态：读取、逐个添加、移除、停用与启用、整份替换、检测
      if (path === "/domain/api/list" && method === "GET") {
        const a = requireAdmin(request, env)
        if (!a.ok) return a.res!
        return json(await listDomains(env))
      }

      if (path === "/domain/api/add" && method === "POST") {
        const a = requireAdmin(request, env)
        if (!a.ok) return a.res!
        const body = await readBody(request)
        const r: any = await addDomain(env, body?.name)
        return json(r, r.ok ? 200 : r.status)
      }

      if (path === "/domain/api/remove" && method === "POST") {
        const a = requireAdmin(request, env)
        if (!a.ok) return a.res!
        const body = await readBody(request)
        const r: any = await removeDomain(env, body?.name)
        return json(r, r.ok ? 200 : r.status)
      }

      if (path === "/domain/api/enabled" && method === "POST") {
        const a = requireAdmin(request, env)
        if (!a.ok) return a.res!
        const body = await readBody(request)
        const r: any = await setDomainEnabled(env, body?.name, body?.enabled)
        return json(r, r.ok ? 200 : r.status)
      }

      if (path === "/domain/api/save" && method === "POST") {
        const a = requireAdmin(request, env)
        if (!a.ok) return a.res!
        const body = await readBody(request)
        // 请求不合法时明确拒绝：按空清单处理会把整个列表清空
        if (!Array.isArray(body?.domains)) return json({ error: "domains 必须是域名数组" }, 400)
        const names = await saveDomainNames(env, body.domains)
        return json({ ok: true, domains: names })
      }

      if (path === "/domain/api/run" && method === "POST") {
        const a = requireAdmin(request, env)
        if (!a.ok) return a.res!
        return json(await runDomainCheck(env))
      }

      // 平台命名空间：/trae/api/* → 模块内的 /api/*
      if (
        path === "/trae" ||
        path === "/wb" ||
        path === "/qoder" ||
        path === "/moss" ||
        path === "/atomgit" ||
        path === "/codearts" ||
        path === "/netease"
      ) {
        return Response.redirect(url.origin + "/", 302)
      }
      if (path.startsWith("/trae/")) {
        return relay(Trae.fetch(repath(request, path.slice(5) || "/"), traeEnv(env), ctx))
      }
      if (path.startsWith("/wb/")) {
        return relay(WorkBuddy.fetch(repath(request, path.slice(3) || "/"), wbEnv(env), ctx))
      }
      if (path.startsWith("/qoder/")) {
        return relay(Qoder.fetch(repath(request, path.slice(6) || "/"), qoderEnv(env), ctx))
      }
      if (path.startsWith("/moss/")) {
        return relay(Moss.fetch(repath(request, path.slice(5) || "/"), mossEnv(env), ctx))
      }
      if (path.startsWith("/atomgit/")) {
        return relay(Atomgit.fetch(repath(request, path.slice(8) || "/"), atomgitEnv(env), ctx))
      }
      if (path.startsWith("/codearts/")) {
        return relay(Codearts.fetch(repath(request, path.slice(9) || "/"), codeartsEnv(env), ctx))
      }
      if (path.startsWith("/netease/")) {
        return relay(Netease.fetch(repath(request, path.slice(8) || "/"), neteaseEnv(env), ctx))
      }

      return json({ error: "not found" }, 404)
    } catch (e) {
      return errorResponse(e)
    }
  },

  /**
   * Cloudflare Cron Trigger：平台清单（`PLATFORMS`，含 v2ex）上的全部平台 + 域名检测跑一轮，最后发一条汇总通知。
   * 域名出现「可注册 / 预删除」时会额外再推一条提醒。
   */
  async scheduled(event: any, env: any, ctx: any) {
    ctx.waitUntil(
      (async () => {
        try {
          // 内部占位域名：平台模块只看 path，这里只是拼个完整 URL
          await runAll(env, "https://internal.invalid", false, true, ctx)
        } catch (err: any) {
          console.error("scheduled failed", err)
        }
      })()
    )
  },
}
