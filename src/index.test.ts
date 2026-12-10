import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import worker from "./index"
import { Atomgit, Moss } from "./shell"
import { b64encode, randomBytes } from "./core/crypto"
import { vaultFor } from "./vault"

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

const ctx = { waitUntil() {} }

describe("Worker 入口", () => {
  it("根路径返回控制台 HTML", async () => {
    const res = await worker.fetch(new Request("http://x/"), makeEnv(), ctx)
    expect(res.status).toBe(200)
    expect(res.headers.get("Content-Type")).toContain("text/html")
    const text = await res.text()
    expect(text).toContain("任务控制台")
  })

  it("控制台标题上方的小字概括全部任务，不带写死的日期", async () => {
    const res = await worker.fetch(new Request("http://x/"), makeEnv(), ctx)
    const text = await res.text()
    // 登录页与顶栏各一处
    expect((text.match(/class="eyebrow">Automated Tasks</g) || []).length).toBe(2)
    expect(text).not.toContain("Daily Check-in")
    expect(text).not.toContain("2026-11-02")
  })

  it("控制台保留通知弹窗入口", async () => {
    const res = await worker.fetch(new Request("http://x/"), makeEnv(), ctx)
    const text = await res.text()
    expect(text).toContain('id="notifyOpen"')
    expect(text).toContain('id="nvModal"')
    expect(text).toContain('id="toast"')
    expect(text).toContain('id="nvChannel"')
    expect(text).toContain('data-enable="ntfy"')
    expect((text.match(/data-channel=/g) || []).length).toBe(7)
  })

  it("控制台包含备份入口与弹窗", async () => {
    const text = await (await worker.fetch(new Request("http://x/"), makeEnv(), ctx)).text()
    expect(text).toContain('id="backupOpen"')
    expect(text).toContain('id="bkModal"')
    expect(text).toContain('id="bkExport"')
    expect(text).toContain('id="bkImport"')
    expect(text).toContain('id="bkFile" type="file"')
    // 两个口令输入框：不回显、不让浏览器自动填充
    expect(text).toMatch(/<input id="bkExportPwd" type="password"[^>]*autocomplete="off"/)
    expect(text).toMatch(/<input id="bkImportPwd" type="password"[^>]*autocomplete="off"/)
    expect(text).not.toMatch(/<input id="bk\w*Pwd"[^>]*\svalue=/)
    // 模式单选，默认合并
    expect(text).toContain('<input type="radio" name="bkMode" value="merge" checked>')
    expect(text).toContain('<input type="radio" name="bkMode" value="replace">')
    expect((text.match(/<input type="radio" name="bkMode"/g) || []).length).toBe(2)
    // 说明文字：两种模式的语义，以及文件里有全部凭据
    expect(text).toContain("备份文件含全部凭据")
    expect(text).toContain("只追加当前没有的账号")
    expect(text).toContain("备份之后新增的账号会被删除")
  })

  it("控制台脚本接好了备份的导出与导入，且不把口令写进浏览器存储", async () => {
    const text = await (await worker.fetch(new Request("http://x/"), makeEnv(), ctx)).text()
    expect(text).toContain("'/api/backup/export'")
    expect(text).toContain("'/api/backup/import'")
    expect(text).toContain("URL.createObjectURL")
    expect(text).toContain("new Blob(")
    // 覆盖模式先在页面内确认，并且取消时不发请求（行为见「控制台的提示与确认」那组用例）
    expect(text).toContain("覆盖导入会用备份内容替换")
    expect(text).toContain("备份之后新增的账号会被删除")
    expect(text).toContain("askConfirm({ title:'覆盖导入', body:REPLACE_WARN, okText:'覆盖导入', danger:true })")
    expect(text).toContain("return ask.then(function(yes){")
    expect(text).toContain("if(!yes) return;")
    // 备份口令只在输入框里过一遍：脚本对 localStorage 的使用只有管理口令那一组读写
    const scripts = [...text.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((m) => m[1]).join("\n")
    expect(scripts.match(/localStorage\.\w+\([^)]*\)/g)).toEqual([
      "localStorage.setItem(PWD_KEY, v)",
      "localStorage.removeItem(PWD_KEY)",
      "localStorage.getItem(PWD_KEY)",
    ])
    expect(scripts).not.toMatch(/sessionStorage|document\.cookie/)
  })

  it("v2ex 旧接口已下线：带不带口令都返回 404", async () => {
    const h = { "X-Admin-Token": "admin-token", "Content-Type": "application/json" }
    const old = [
      ["/v2ex/api/cookie", "POST"],
      ["/v2ex/api/signin", "POST"],
      ["/v2ex/api/status", "GET"],
    ]
    for (const [path, method] of old) {
      for (const headers of [{}, h]) {
        const init: RequestInit = { method, headers }
        if (method === "POST") init.body = "{}"
        const res = await worker.fetch(new Request("http://x" + path, init), makeEnv(), ctx)
        expect(res.status, `${method} ${path}`).toBe(404)
        expect(await res.json()).toEqual({ error: "not found" })
      }
    }
  })

  it("v2ex 多账号接口：添加 / 改名 / 删除", async () => {
    const env = makeEnv()
    const h = { "X-Admin-Token": "admin-token", "Content-Type": "application/json" }
    const added: any = await (
      await worker.fetch(
        new Request("http://x/v2ex/api/add", {
          method: "POST",
          headers: h,
          body: JSON.stringify({ cookie: "a=1", label: "主号" }),
        }),
        env,
        ctx
      )
    ).json()
    expect(added).toMatchObject({ ok: true, label: "主号" })

    const list: any = await (
      await worker.fetch(new Request("http://x/v2ex/api/list", { headers: h }), env, ctx)
    ).json()
    expect(list.accounts).toHaveLength(1)

    const renamed: any = await (
      await worker.fetch(
        new Request("http://x/v2ex/api/rename", {
          method: "POST",
          headers: h,
          body: JSON.stringify({ id: added.id, label: "改名后" }),
        }),
        env,
        ctx
      )
    ).json()
    expect(renamed).toEqual({ ok: true })

    const removed: any = await (
      await worker.fetch(
        new Request("http://x/v2ex/api/remove", {
          method: "POST",
          headers: h,
          body: JSON.stringify({ id: added.id }),
        }),
        env,
        ctx
      )
    ).json()
    expect(removed).toEqual({ ok: true })

    const list2: any = await (
      await worker.fetch(new Request("http://x/v2ex/api/list", { headers: h }), env, ctx)
    ).json()
    expect(list2.accounts).toEqual([])
  })

  it("控制台包含 v2ex 标签页面板", async () => {
    const res = await worker.fetch(new Request("http://x/"), makeEnv(), ctx)
    const text = await res.text()
    expect(text).toContain('data-tab="v2ex"')
    expect(text).toContain('id="cntV2ex"')
    expect(text).toContain('id="panel-v2ex"')
    expect(text).toContain('id="v2exAdd"')
  })

  it("/domain 接口：整份替换与读取", async () => {
    const env = makeEnv()
    const h = { "X-Admin-Token": "admin-token", "Content-Type": "application/json" }

    const unauth = await worker.fetch(new Request("http://x/domain/api/list"), env, ctx)
    expect(unauth.status).toBe(401)

    const save: any = await (
      await worker.fetch(
        new Request("http://x/domain/api/save", {
          method: "POST",
          headers: h,
          body: JSON.stringify({ domains: ["a.com", "b.com"] }),
        }),
        env,
        ctx
      )
    ).json()
    expect(save.domains).toEqual(["a.com", "b.com"])

    const list: any = await (
      await worker.fetch(new Request("http://x/domain/api/list", { headers: h }), env, ctx)
    ).json()
    // 每一项带启用状态；没有检测过的结果为空
    expect(list.domains.map((d: any) => [d.name, d.enabled])).toEqual([
      ["a.com", true],
      ["b.com", true],
    ])
    expect(list.domains[0].available).toBe(null)

    // 请求不合法时拒绝，而不是按空清单把整个列表清空
    for (const body of ["{}", '{"domains":"a.com"}', '{"domains":{"0":"a.com"}}']) {
      const bad = await worker.fetch(new Request("http://x/domain/api/save", { method: "POST", headers: h, body }), env, ctx)
      expect(bad.status).toBe(400)
    }
    const after: any = await (await worker.fetch(new Request("http://x/domain/api/list", { headers: h }), env, ctx)).json()
    expect(after.domains).toHaveLength(2)
  })

  it("控制台包含域名标签页：逐个添加的入口，不再有整份编辑的文本域", async () => {
    const res = await worker.fetch(new Request("http://x/"), makeEnv(), ctx)
    const text = await res.text()
    expect(text).toContain('data-tab="domain"')
    expect(text).toContain('id="panel-domain"')
    expect(text).toContain('id="domainName"')
    expect(text).toContain('id="domainAdd"')
    expect(text).toContain('id="cntDomain"')
    expect(text).not.toContain('id="domainSave"')
    expect(text).not.toContain('id="domainList"')
    // 点按钮与在输入框里按回车都会添加
    expect(text).toContain("$('#domainAdd').onclick = function(){ addDomain(); };")
    expect(text).toContain("$('#domainName').addEventListener('keydown', function(ev){ if(ev.key === 'Enter') addDomain(); })")
  })

  it("控制台包含 MoSS 标签页面板与粘贴入口", async () => {
    const res = await worker.fetch(new Request("http://x/"), makeEnv(), ctx)
    const text = await res.text()
    expect(text).toContain('data-tab="moss"')
    expect(text).toContain('id="cntMoss"')
    expect(text).toContain('id="panel-moss"')
    expect(text).toContain('id="list-moss"')
    expect(text).toContain('data-run="moss"')
    expect(text).toContain('id="mossLabel"')
    expect(text).toContain('id="mossCookie"')
    expect(text).toContain('id="mossAdd"')
  })

  it("控制台脚本接好了 MoSS 的接口与平台遍历", async () => {
    const text = await (await worker.fetch(new Request("http://x/"), makeEnv(), ctx)).text()
    for (const path of ["/moss/api/list", "/moss/api/run?force=1", "/moss/api/rename", "/moss/api/remove", "/moss/api/add"]) {
      expect(text).toContain("'" + path + "'")
    }
    // 接口地址表、加载、顶栏合计、全部签到、标签切换五处都要带上 moss
    expect(text).toContain("[load('trae'), load('wb'), load('qoder'), load('moss'), load('atomgit'), load('codearts'), load('netease'), load('v2ex'), load('domain')]")
    expect(text).toContain("['trae','wb','qoder','moss','atomgit','codearts','netease'].filter")
    expect(text).toContain("['trae','wb','qoder','moss','atomgit','codearts','netease','v2ex'].forEach")
    expect(text).toContain("['trae','wb','qoder','moss','atomgit','codearts','netease','v2ex','domain'].forEach")
    expect(text).toContain("function renderMoss(d)")
    expect(text).toContain("else if(p === 'moss') renderMoss(d);")
    // 保存即签到：添加后的提示按签到结果分支；没带刷新令牌的提示在已签行也接在「+N」后面
    expect(text).toContain("已保存为「")
    expect(text).toContain("d.state === 'checked'")
    expect(text).toContain("main + '（' + noRefresh + '）'")
  })

  it("控制台 MoSS 列表：状态下方放当天签到得到的积分而不是余额，余额在余额列里", async () => {
    const text = await (await worker.fetch(new Request("http://x/"), makeEnv(), ctx)).text()
    const sourceOf = (name: string) => {
      const src = new RegExp(`function ${name}\\([^)]*\\)\\{[\\s\\S]*?\\n\\}\\n`).exec(text)?.[0]
      if (!src) throw new Error(`页面里找不到 ${name}`)
      return src
    }
    const msgMoss = new Function(sourceOf("creditText") + sourceOf("msgMoss") + "\nreturn msgMoss;")() as (a: any) => string

    // 当天已签：显示「+50 积分」（写法同 WorkBuddy），不再把余额重复一遍
    expect(msgMoss({ signedToday: true, lastState: "checked", lastCredit: 50, lastMsg: "+50 积分 · 余额 50.00", hasRefresh: true })).toBe("+50 积分")
    // 整数不带小数，有小数时才带
    expect(msgMoss({ signedToday: true, lastState: "checked", lastCredit: 12.5, hasRefresh: true })).toBe("+12.5 积分")
    // 平台没给出每日登录奖励的数额时不估算
    expect(msgMoss({ signedToday: true, lastState: "checked", lastCredit: null, lastMsg: "余额 50.00", hasRefresh: true })).toBe("")
    // 没带刷新令牌的提示照旧
    expect(msgMoss({ signedToday: true, lastState: "checked", lastCredit: 50, hasRefresh: false })).toBe(
      "+50 积分（未提供刷新令牌，访问令牌到期后需重新粘贴）",
    )
    // 当天还没签：令牌失效、出错、限流的原因照旧显示
    expect(msgMoss({ signedToday: false, lastState: "token_dead", lastMsg: "登录态已失效", hasRefresh: true })).toBe("登录态已失效")
    expect(msgMoss({ signedToday: false, lastState: "error", lastMsg: "钱包接口返回 HTTP 500", ranToday: true, hasRefresh: true })).toBe(
      "钱包接口返回 HTTP 500",
    )
    // 余额列：拿到过就显示，不再限定当天已签
    expect(text).toContain("var bal = a.credits!=null ? a.credits.toFixed(2) : '—';")
  })

  it("控制台各平台的到账数值都带单位「积分」", async () => {
    const text = await (await worker.fetch(new Request("http://x/"), makeEnv(), ctx)).text()
    // Trae 与 Qoder 的「本次」列：恰好两处，都是「+N 积分」
    const column = "? '+' + a.lastCredit + ' 积分' : '—';"
    expect(text.split(column).length - 1).toBe(2)
    // AtomGit 的今日所得
    // 「今日」列头已经说明了是什么，格子里的到账数值不再重复写「今日」
    expect(text).toContain("'<div class=\"gain\">+' + a.gainedToday + ' 积分</div>'")
    expect(text).not.toContain('<div class="gain">今日')
    // MoSS 的状态小字
    expect(text).toContain("'+' + creditText(a.lastCredit) + ' 积分'")
    // 带单位后数字列变长，不许折行（Qoder 的列多，会被挤成两行）
    expect(text).toMatch(/\.list \.num\{[^}]*white-space:nowrap/)
  })

  it("控制台 AtomGit 列表：状态下方只写需要注意的事，到账总数与余额在各自的列里，不再重复", async () => {
    const text = await (await worker.fetch(new Request("http://x/"), makeEnv(), ctx)).text()
    const src = /function msgAtomgit\(a\)\{[\s\S]*?\n\}\n/.exec(text)?.[0]
    if (!src) throw new Error("页面里找不到 msgAtomgit")
    const msgAtomgit = new Function(src + "\nreturn msgAtomgit;")() as (a: any) => string
    const step = (key: string, state: string, msg: string) => ({ key, state, msg })
    const done = [
      step("signin", "done", "签到 +7"),
      step("share", "done", "分享完成"),
      step("view", "done", "查看热门完成"),
      step("star", "done", "Star 完成"),
      step("claim", "done", "领取 +30"),
    ]
    const ran = { ranToday: true, hasRefresh: true }

    // 全部成功：状态下方留空（「+37 积分」在今日列里，「1147」在余额列里），旧记录里带分项的结果说明也不再翻出来
    expect(
      msgAtomgit({ ...ran, lastState: "checked", lastMsg: "签到 +7 · 分享完成 · 领取 +30 · 今日 +37 积分 · 余额 1147", steps: done, gainedToday: 37, credits: 1147 })
    ).toBe("")
    // 有步骤失败：点名失败的步骤，不带总数与余额
    expect(
      msgAtomgit({ ...ran, lastState: "error", lastMsg: "分享失败：平台未确认完成 · +27 积分 · 余额 1137", steps: [done[0], step("share", "fail", "分享失败：平台未确认完成"), ...done.slice(2)], gainedToday: 27 })
    ).toBe("分享失败：平台未确认完成")
    // 多个失败按顺序用「；」连起来
    expect(
      msgAtomgit({ ...ran, lastState: "error", lastMsg: "", steps: [step("signin", "fail", "签到失败：签到接口请求超时"), step("claim", "fail", "领取失败：领取接口返回 HTTP 500")] })
    ).toBe("签到失败：签到接口请求超时；领取失败：领取接口返回 HTTP 500")
    // 整轮没跑起来（没有哪一步执行到）：沿用结果说明
    expect(msgAtomgit({ ...ran, lastState: "error", lastMsg: "运行失败：用户资料接口请求超时", steps: [] })).toBe("运行失败：用户资料接口请求超时")
    // 令牌失效与限流即使不是今天跑的也照常提示
    expect(msgAtomgit({ ranToday: false, hasRefresh: true, lastState: "token_dead", lastMsg: "令牌失效：请重新粘贴", steps: [] })).toBe("令牌失效：请重新粘贴")
    expect(msgAtomgit({ ranToday: false, hasRefresh: true, lastState: "rate", lastMsg: "请求过于频繁（HTTP 429），30 分钟后重试", steps: [] })).toBe("请求过于频繁（HTTP 429），30 分钟后重试")
    // 没带刷新令牌的提示照旧：有更要紧的消息时接在后面
    expect(msgAtomgit({ ...ran, hasRefresh: false, lastState: "checked", lastMsg: "+37 积分 · 余额 1147", steps: done })).toBe("未提供刷新令牌，访问令牌到期后需重新粘贴")
    expect(
      msgAtomgit({ ...ran, hasRefresh: false, lastState: "error", lastMsg: "", steps: [step("share", "fail", "分享失败：平台未确认完成")] })
    ).toBe("分享失败：平台未确认完成（未提供刷新令牌，访问令牌到期后需重新粘贴）")
  })

  it("控制台添加 AtomGit 账号后的提示沿用这一轮的结果说明：先点名没成功的步骤，后面是今日所得的总数与余额", async () => {
    const text = await (await worker.fetch(new Request("http://x/"), makeEnv(), ctx)).text()
    const src = /api\('\/atomgit\/api\/add'[\s\S]*?\.then\((function\(d\)\{[\s\S]*?\n    \})\)/.exec(text)?.[1]
    if (!src) throw new Error("页面里找不到添加 AtomGit 账号后的提示")
    const said: string[] = []
    const added = new Function("$", "toast", "load", `return (${src});`)(
      () => ({ value: "" }),
      (message: string, bad: boolean) => said.push((bad ? "⚠ " : "") + message),
      () => Promise.resolve(),
    ) as (d: any) => Promise<void>
    // 有步骤没成功：点名将失败的那一步，后面照旧是今日所得的总数与余额
    await added({
      label: "主号",
      state: "error",
      msg: "Star 失败：收藏接口请求被平台拦截（HTTP 418） · +27 积分 · 余额 1137",
      steps: [{ key: "star", state: "fail", msg: "Star 失败：收藏接口请求被平台拦截（HTTP 418）" }],
    })
    expect(said).toEqual(["⚠ 已保存为「主号」，Star 失败：收藏接口请求被平台拦截（HTTP 418） · +27 积分 · 余额 1137"])
    // 全部成功：只有总数与余额；没带刷新令牌的提示接在后面
    await added({ label: "小号", state: "checked", msg: "+37 积分 · 余额 1147", steps: [], noRefresh: true })
    expect(said[1]).toBe("已保存为「小号」，+37 积分 · 余额 1147（未提供刷新令牌，访问令牌到期后需重新粘贴）")
    // 同一个平台账号重新添加：凭据落回原记录，提示说「已更新」
    await added({ label: "老号", updated: true, state: "checked", msg: "+37 积分 · 余额 1147", steps: [] })
    expect(said[2]).toBe("已更新「老号」的登录凭据，+37 积分 · 余额 1147")
    // 停用的账号只换凭据、不运行：照实说没有运行，不说成没成功
    await added({ label: "停用号", updated: true, disabled: true, state: "token_dead", msg: "旧说明" })
    expect(said[3]).toBe("已更新「停用号」的登录凭据，账号处于停用状态，没有运行")
  })

  it("控制台添加 MoSS 账号后的提示：新增说「已保存为」，认出同一个账号说「已更新」，停用的说明没有运行", async () => {
    const text = await (await worker.fetch(new Request("http://x/"), makeEnv(), ctx)).text()
    const src = /api\('\/moss\/api\/add'[\s\S]*?\.then\((function\(d\)\{[\s\S]*?\n    \})\)/.exec(text)?.[1]
    if (!src) throw new Error("页面里找不到添加 MoSS 账号后的提示")
    const said: string[] = []
    const added = new Function("$", "toast", "load", `return (${src});`)(
      () => ({ value: "" }),
      (message: string, bad: boolean) => said.push((bad ? "⚠ " : "") + message),
      () => Promise.resolve(),
    ) as (d: any) => Promise<void>
    await added({ label: "主号", state: "checked", msg: "+50 积分 · 余额 50" })
    await added({ label: "老号", updated: true, state: "error", msg: "钱包接口返回 HTTP 500" })
    await added({ label: "停用号", updated: true, disabled: true, state: "token_dead", msg: "旧说明" })
    expect(said).toEqual([
      "已保存为「主号」，+50 积分 · 余额 50",
      "⚠ 已更新「老号」的登录凭据，但签到没成功：钱包接口返回 HTTP 500",
      "已更新「停用号」的登录凭据，账号处于停用状态，没有运行",
    ])
  })

  it("控制台包含 AtomGit 标签页面板与粘贴入口", async () => {
    const res = await worker.fetch(new Request("http://x/"), makeEnv(), ctx)
    const text = await res.text()
    expect(text).toContain('data-tab="atomgit"')
    expect(text).toContain('id="cntAtomgit"')
    expect(text).toContain('id="panel-atomgit"')
    expect(text).toContain('id="list-atomgit"')
    expect(text).toContain('data-run="atomgit"')
    expect(text).toContain('id="atomgitLabel"')
    expect(text).toContain('id="atomgitCookie"')
    expect(text).toContain('id="atomgitAdd"')
  })

  it("控制台脚本接好了 AtomGit 的接口与平台遍历", async () => {
    const text = await (await worker.fetch(new Request("http://x/"), makeEnv(), ctx)).text()
    for (const path of [
      "/atomgit/api/list",
      "/atomgit/api/run?force=1",
      "/atomgit/api/rename",
      "/atomgit/api/remove",
      "/atomgit/api/add",
    ]) {
      expect(text).toContain("'" + path + "'")
    }
    // 接口地址表、加载、顶栏合计、全部签到、标签切换、退出登录、备份导入摘要，每一处平台遍历都要带上 atomgit
    expect(text).toContain("[load('trae'), load('wb'), load('qoder'), load('moss'), load('atomgit'), load('codearts'), load('netease'), load('v2ex'), load('domain')]")
    expect(text).toContain("['trae','wb','qoder','moss','atomgit','codearts','netease'].filter")
    expect(text).toContain("['trae','wb','qoder','moss','atomgit','codearts','netease','v2ex'].forEach")
    expect(text).toContain("['trae','wb','qoder','moss','atomgit','codearts','netease','v2ex','domain'].forEach")
    expect(text).toContain("function renderAtomgit(d)")
    expect(text).toContain("else if(p === 'atomgit') renderAtomgit(d);")
    expect(text).toContain("moss:null, atomgit:null, codearts:null, netease:null, v2ex:null }")
    expect(text).toContain("moss:'MoSS', atomgit:'AtomGit', codearts:'CodeArts', v2ex:'v2ex' }")
  })

  it("控制台 AtomGit 列表展示分步骤结果、今日所得与余额；添加后的提示按这一轮的结果分支", async () => {
    const text = await (await worker.fetch(new Request("http://x/"), makeEnv(), ctx)).text()
    // 四个任务步骤各一枚标记，外加今日所得
    expect(text).toContain("function stepsHtml(a)")
    for (const name of ["signin:'签到'", "share:'分享'", "view:'查看热门'", "star:'Star'"]) expect(text).toContain(name)
    // 「今日」列头已经说明了是什么，格子里的到账数值不再重复写「今日」
    expect(text).toContain("'<div class=\"gain\">+' + a.gainedToday + ' 积分</div>'")
    expect(text).not.toContain('<div class="gain">今日')
    expect(text).toContain("a.credits!=null ? a.credits")
    // 状态词：已完成、部分完成、签到失败、令牌失效、限流、今日未做
    for (const word of ["已完成", "部分完成", "签到失败", "令牌失效", "今日未做"]) {
      expect(text).toContain('<span class="tag t-') // 标签的写法没变
      expect(text).toMatch(new RegExp('>' + word + '</span>'))
    }
    // 今天还没跑过时，上一天的步骤标记不再显示成已完成
    expect(text).toContain("var stale = !a.ranToday;")
    // 没带刷新令牌的提示；添加后的提示沿用这一轮的结果说明（见下一个用例）
    expect(text).toContain("未提供刷新令牌，访问令牌到期后需重新粘贴")
    expect(text).toContain("toast(head + (d.msg || d.state) + tail, !ok)")
    // 四个步骤标记固定排成两列，不随列宽折成参差不齐的几行
    expect(text).toContain(".list .steps{display:grid;grid-template-columns:repeat(2,max-content)")
  })

  /* 把页面脚本里的 runOne 单独拿出来执行：给它一个按钮和几个桩，看按钮上的字怎么变 */
  function runButtonOf(text: string, platform: string, idle: string) {
    const src = /var RUN_BUSY = [^\n]*\nfunction runOne\(p\)\{[\s\S]*?\n\}\n/.exec(text)?.[0]
    if (!src) throw new Error("页面里找不到 runOne")
    const btn = { dataset: {} as Record<string, string>, disabled: false, textContent: idle }
    const fakeDoc = { querySelectorAll: (sel: string) => (sel === `[data-run="${platform}"]` ? [btn] : []) }
    let finish!: (value: unknown) => void
    const api = () => new Promise((resolve) => (finish = resolve))
    const runOne = new Function(
      "document",
      "api",
      "showErr",
      "load",
      "API_URL",
      src + "\nreturn runOne;",
    )(fakeDoc, api, () => {}, () => Promise.resolve(), { run: {} }) as (p: string) => Promise<void>
    return { btn, run: () => runOne(platform), finish: () => finish({ results: [] }) }
  }

  it.each([
    ["atomgit", "立即运行", "运行中…"],
    ["domain", "立即检测", "检测中…"],
    ["trae", "立即签到", "签到中…"],
  ])("控制台的运行按钮按平台说话，结束后恢复原样：%s", async (platform, idle, busy) => {
    const text = await (await worker.fetch(new Request("http://x/"), makeEnv(), ctx)).text()
    expect(text).toContain(`<button class="pri" data-run="${platform}">${idle}</button>`)
    const { btn, run, finish } = runButtonOf(text, platform, idle)
    const done = run()
    expect(btn).toMatchObject({ disabled: true, textContent: busy })
    finish()
    await done
    expect(btn).toMatchObject({ disabled: false, textContent: idle })
  })

  it("控制台各平台列表的表头对齐：含义相同的列同名同位，列表下方不再有改备注的提示", async () => {
    const text = await (await worker.fetch(new Request("http://x/"), makeEnv(), ctx)).text()
    // 取某个平台的渲染函数里的表头文字
    const head = (name: string) => {
      const m = new RegExp(`function render${name}\\([\\s\\S]*?<thead>([\\s\\S]*?)</thead>`).exec(text)
      if (!m) throw new Error(`找不到 render${name} 的表头`)
      return [...m[1].matchAll(/<th(?: [^>]*)?>([^<]*)<\/th>/g)].map((x) => x[1])
    }
    // 第 3、4 列只有「本次 / 今日 / 连签 / 累计 / 累计签到 / 余额」这几个词，各平台按自己有的数据取用；
    // 「累计签到」统一放在余额之后（Qoder 没有余额列，放在累计积分之后）
    expect(head("Trae")).toEqual(["备注", "状态", "本次", "余额", "累计签到", "上次运行", ""])
    expect(head("Wb")).toEqual(["备注", "状态", "连签", "余额", "累计签到", "上次运行", ""])
    expect(head("Qoder")).toEqual(["备注", "状态", "本次", "累计积分", "累计签到", "上次运行", ""])
    expect(head("Moss")).toEqual(["备注", "状态", "余额", "累计签到", "上次运行", ""])
    expect(head("Atomgit")).toEqual(["备注", "状态", "今日", "余额", "累计签到", "上次运行", ""])
    // v2ex 没有「本次 / 累计」数据，只有余额
    expect(head("V2ex")).toEqual(["备注", "状态", "余额", "累计签到", "上次运行", ""])
    expect(head("Codearts")).toEqual(["备注", "状态", "余额", "累计签到", "上次运行", ""])
    // 有余额的平台，余额都在第 4 列（v2ex 与 CodeArts 没有本次/连签列，余额在第 3 列）
    for (const name of ["Trae", "Wb", "Atomgit"]) expect(head(name).indexOf("余额"), name).toBe(3)
    for (const name of ["Moss", "V2ex", "Codearts"]) expect(head(name).indexOf("余额"), name).toBe(2)
    // 「本期」这种只在一个平台出现的叫法不再出现
    expect(text).not.toContain("<th>本期</th>")
    expect(text).not.toContain('data-label="本期"')
    // 窄屏下卡片里的字段名跟着表头走
    expect(text).toContain('data-label="累计签到"')
    // 改备注的入口还在（账号名与铅笔），只是不再有列表下方的那句提示
    expect(text).not.toContain("点账号名或右边的铅笔")
    expect(text).toContain('title="点击修改备注"')
    expect(text).toContain('title="修改备注"')
  })

  it("控制台内联脚本语法正确", async () => {
    const text = await (await worker.fetch(new Request("http://x/"), makeEnv(), ctx)).text()
    const scripts = [...text.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((m) => m[1])
    expect(scripts.length).toBeGreaterThan(0)
    // 只编译不执行：内联脚本没有单测，至少保证它写得出来、跑得起来
    for (const src of scripts) expect(() => new Function(src)).not.toThrow()
  })

  it("标签页的选择记进地址栏，刷新后从地址栏恢复", async () => {
    const text = await (await worker.fetch(new Request("http://x/"), makeEnv(), ctx)).text()
    // 切换时写入地址栏；加载时按地址栏恢复（默认仍是 Trae）
    expect(text).toContain("history.replaceState(null, '', '#' + p)")
    expect(text).toContain("location.hash")
    expect(text).toContain(".tab[data-tab=\"' + p + '\"]")
  })

  it("未知路径返回 404", async () => {
    const res = await worker.fetch(new Request("http://x/nope"), makeEnv(), ctx)
    expect(res.status).toBe(404)
    expect(await res.json()).toEqual({ error: "not found" })
  })

  it("/api/ping 未带口令返回 401", async () => {
    const res = await worker.fetch(new Request("http://x/api/ping"), makeEnv(), ctx)
    expect(res.status).toBe(401)
  })

  it("/api/ping 口令正确返回 ok", async () => {
    const res = await worker.fetch(
      new Request("http://x/api/ping", { headers: { "X-Admin-Token": "admin-token" } }),
      makeEnv(),
      ctx
    )
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ ok: true })
  })

  it("/cron 口令错误返回 401", async () => {
    const res = await worker.fetch(new Request("http://x/cron?key=wrong"), makeEnv(), ctx)
    expect(res.status).toBe(401)
  })

  it("/cron 口令正确时返回五平台汇总", async () => {
    const res = await worker.fetch(new Request("http://x/cron?key=cron-secret"), makeEnv(), ctx)
    expect(res.status).toBe(200)
    const data: any = await res.json()
    expect(data.at).toContain("+08:00")
    expect(data.trae.results).toEqual([])
    expect(data.wb.results).toEqual([])
    expect(data.qoder.results).toEqual([])
    expect(data.moss).toMatchObject({ accounts: 0, results: [] })
    expect(data.atomgit).toMatchObject({ accounts: 0, results: [] })
  })

  it("/api/run-all 无口令返回 401", async () => {
    const res = await worker.fetch(new Request("http://x/api/run-all", { method: "POST" }), makeEnv(), ctx)
    expect(res.status).toBe(401)
  })

  it("/api/run-all 正常返回五个平台", async () => {
    const res = await worker.fetch(
      new Request("http://x/api/run-all", { method: "POST", headers: { "X-Admin-Token": "admin-token" } }),
      makeEnv(),
      ctx
    )
    expect(res.status).toBe(200)
    const data: any = await res.json()
    expect(Object.keys(data)).toEqual(expect.arrayContaining(["trae", "wb", "qoder", "moss", "atomgit"]))
    expect(data.moss).toMatchObject({ accounts: 0, results: [] })
    expect(data.atomgit).toMatchObject({ accounts: 0, results: [] })
  })

  it("AtomGit 的 OAuth 配置经外壳透传：/atomgit/api/login/start 能拿到授权链接", async () => {
    const res = await worker.fetch(
      new Request("http://x/atomgit/api/login/start", {
        method: "POST",
        headers: { "X-Admin-Token": "admin-token" },
        body: "{}",
      }),
      makeEnv(),
      ctx
    )
    expect(res.status).toBe(200)
    const d: any = await res.json()
    expect(d.authUrl).toContain("client_id=test-client-id")
    expect(d.authUrl).toContain("redirect_uri=http%3A%2F%2F127.0.0.1%3A8790%2Fcallback")
  })

  it("CodeArts 经外壳的两个入口运行：/codearts/api/run 与 /cron 都能跑到", async () => {
    const env = makeEnv()
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ success: true }), { status: 200 })))
    try {
      const add = await worker.fetch(
        new Request("http://x/codearts/api/add", {
          method: "POST",
          headers: { "X-Admin-Token": "admin-token", "Content-Type": "application/json" },
          body: JSON.stringify({ cookie: "cbc-sid=c1; SessionID=s1; devclouddevuibjtcftk=k1", label: "云上" }),
        }),
        env,
        ctx
      )
      expect(add.status).toBe(200)
      expect(await add.json()).toMatchObject({ ok: true, state: "checked" })

      // 定时调度（不带 force）：当天已领取的账号跳过，结果里带 codearts
      const cron = await worker.fetch(new Request("http://x/cron?key=cron-secret"), env, ctx)
      const cronData: any = await cron.json()
      expect(cronData.codearts).toMatchObject({ accounts: 1, checked: 0, already: 1 })

      // 控制台的「立即运行」以强制模式再跑一轮
      const run = await worker.fetch(
        new Request("http://x/codearts/api/run?force=1", {
          method: "POST",
          headers: { "X-Admin-Token": "admin-token" },
          body: "{}",
        }),
        env,
        ctx
      )
      const runData: any = await run.json()
      expect(runData).toMatchObject({ accounts: 1, checked: 1 })
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it("MoSS 整体出错时，其余平台、v2ex 与域名检测照常返回", async () => {
    const spy = vi.spyOn(Moss, "fetch").mockRejectedValue(new Error("moss down"))
    try {
      const env: any = makeEnv()
      await env.data.put("domains", "a.com")
      vi.stubGlobal(
        "fetch",
        vi.fn(async () => new Response(JSON.stringify({ code: 200, regdate: "", expdate: "", status: "" }), { status: 200 }))
      )

      const data: any = await (
        await worker.fetch(new Request("http://x/cron?key=cron-secret"), env, ctx)
      ).json()

      expect(data.moss).toEqual({ error: "moss down" })
      expect(data.trae.results).toEqual([])
      expect(data.wb.results).toEqual([])
      expect(data.qoder.results).toEqual([])
      expect(data.v2ex).toBeTruthy()
      expect(data.domain).toBeTruthy()
    } finally {
      spy.mockRestore()
      vi.unstubAllGlobals()
    }
  })

  it("AtomGit 整体出错时，其余平台、v2ex 与域名检测照常返回", async () => {
    const spy = vi.spyOn(Atomgit, "fetch").mockRejectedValue(new Error("atomgit down"))
    try {
      const env: any = makeEnv()
      await env.data.put("domains", "a.com")
      vi.stubGlobal(
        "fetch",
        vi.fn(async () => new Response(JSON.stringify({ code: 200, regdate: "", expdate: "", status: "" }), { status: 200 }))
      )

      const data: any = await (
        await worker.fetch(new Request("http://x/cron?key=cron-secret"), env, ctx)
      ).json()

      expect(data.atomgit).toEqual({ error: "atomgit down" })
      expect(data.trae.results).toEqual([])
      expect(data.moss).toMatchObject({ accounts: 0, results: [] })
      expect(data.v2ex).toBeTruthy()
      expect(data.domain).toBeTruthy()
    } finally {
      spy.mockRestore()
      vi.unstubAllGlobals()
    }
  })

  it("/moss 重定向到根路径", async () => {
    const env = makeEnv()
    const res = await worker.fetch(new Request("http://x/moss"), env, ctx)
    expect(res.status).toBe(302)
    expect(res.headers.get("Location")).toBe("http://x/")
    // 带尾斜杠也算命名空间根路径
    expect((await worker.fetch(new Request("http://x/moss/"), env, ctx)).status).toBe(302)
  })

  it("/moss/api/list 透传到模块鉴权", async () => {
    const env = makeEnv()
    const unauth = await worker.fetch(new Request("http://x/moss/api/list"), env, ctx)
    expect(unauth.status).toBe(401)

    const res = await worker.fetch(new Request("http://x/moss/api/list", { headers: { "X-Admin-Token": "admin-token" } }), env, ctx)
    expect(res.status).toBe(200)
    expect(await res.json()).toMatchObject({ count: 0, accounts: [] })
  })

  it("/atomgit 重定向到根路径", async () => {
    const env = makeEnv()
    const res = await worker.fetch(new Request("http://x/atomgit"), env, ctx)
    expect(res.status).toBe(302)
    expect(res.headers.get("Location")).toBe("http://x/")
    expect((await worker.fetch(new Request("http://x/atomgit/"), env, ctx)).status).toBe(302)
  })

  it("/atomgit/api/list 透传到模块鉴权：未带口令 401，带口令返回账号列表", async () => {
    const env = makeEnv()
    expect((await worker.fetch(new Request("http://x/atomgit/api/list"), env, ctx)).status).toBe(401)

    // 直接往 atomgit: 前缀下写一条账号，模拟添加之后的样子
    const v = vaultFor(env, "atomgit")
    await v.put({
      id: "a1",
      label: "主号",
      createdAt: 1,
      accessToken: "at-secret-value",
      refreshToken: "",
      lastState: "new",
      lastMsg: "",
      lastRun: 0,
      lastOkDate: "",
      credits: null,
      cooldownUntil: 0,
    })
    await v.saveIndex([{ id: "a1", label: "主号", createdAt: 1 }])

    const res = await worker.fetch(
      new Request("http://x/atomgit/api/list", { headers: { "X-Admin-Token": "admin-token" } }),
      env,
      ctx
    )
    expect(res.status).toBe(200)
    const text = await res.text()
    expect(JSON.parse(text)).toMatchObject({ count: 1, accounts: [{ id: "a1", label: "主号", hasRefresh: false }] })
    expect(text).not.toContain("at-secret-value")
    // 键落在 atomgit: 前缀下，不是双重前缀
    const keys = [...env.data.store.keys()].sort()
    expect(keys).toEqual(["atomgit:acct:a1", "atomgit:index:accounts"])
  })

  it("/api/notify 未登录不可读", async () => {
    const res = await worker.fetch(new Request("http://x/api/notify"), makeEnv(), ctx)
    expect(res.status).toBe(401)
  })

  it("/api/notify 登录后可读且回显默认配置", async () => {
    const res = await worker.fetch(
      new Request("http://x/api/notify", { headers: { "X-Admin-Token": "admin-token" } }),
      makeEnv(),
      ctx
    )
    expect(res.status).toBe(200)
    const data: any = await res.json()
    expect(data.fromEnv).toBe(true)
    expect(data.telegram.enabled).toBe(true)
  })

  it("平台前缀路由透传到模块鉴权", async () => {
    const res = await worker.fetch(new Request("http://x/trae/api/list"), makeEnv(), ctx)
    expect(res.status).toBe(401)
  })

  it("/qq/openid-helper.mjs 返回脚本", async () => {
    const res = await worker.fetch(new Request("http://x/qq/openid-helper.mjs"), makeEnv(), ctx)
    expect(res.status).toBe(200)
    expect(await res.text()).toContain("user_openid")
  })

  it("定时任务会跑域名检测并写入状态", async () => {
    const env: any = makeEnv()
    await env.data.put("domains", "a.com")
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(JSON.stringify({ code: 200, regdate: "", expdate: "", status: "" }), { status: 200 }))
    )
    const pending: Promise<any>[] = []
    await worker.scheduled({}, env, { waitUntil: (p: Promise<any>) => pending.push(p) })
    await Promise.allSettled(pending)

    const state = env.data.store.get("domain:state")
    expect(state).toBeTruthy()
    expect(Object.keys(JSON.parse(state!))).toContain("a.com")
    vi.unstubAllGlobals()
  })

  it("控制台域名表格有 EPP 状态与预删除标记", async () => {
    const res = await worker.fetch(new Request("http://x/"), makeEnv(), ctx)
    const text = await res.text()
    expect(text).toContain("EPP 状态")
    expect(text).toContain("预删除")
  })

  describe("域名的逐个管理", () => {
    const h = { "X-Admin-Token": "admin-token", "Content-Type": "application/json" }
    const post = (path: string, env: any, body: unknown, headers: Record<string, string> = h) =>
      worker.fetch(new Request("http://x" + path, { method: "POST", headers, body: JSON.stringify(body) }), env, ctx)
    const bodyOf = async (res: Response) => (await res.json()) as any
    const list = async (env: any) => (await bodyOf(await worker.fetch(new Request("http://x/domain/api/list", { headers: h }), env, ctx))).domains
    /** whois 桩：free 里的域名回「可注册」，其余都按已注册回 */
    const stubWhois = (free: string[] = []) =>
      vi.fn(
        async (url: any) =>
          new Response(
            JSON.stringify({ code: 200, regdate: free.some((n) => String(url).includes(`domain=${encodeURIComponent(n)}&`)) ? "" : "2020-01-01", expdate: "2028-01-01", status: "ok" }),
            { status: 200 }
          )
      )

    afterEach(() => vi.unstubAllGlobals())

    it("添加一个域名：保存后立即检测，列表里出现它", async () => {
      const env = makeEnv()
      const fetchMock = stubWhois(["free.com"])
      vi.stubGlobal("fetch", fetchMock)
      const res = await post("/domain/api/add", env, { name: "https://Free.COM./x" })
      expect(res.status).toBe(200)
      expect(await bodyOf(res)).toMatchObject({ ok: true, added: true, domain: { name: "free.com", available: true } })
      expect(await list(env)).toMatchObject([{ name: "free.com", enabled: true, available: true }])
      expect(fetchMock).toHaveBeenCalledTimes(1)
    })

    it("重复添加返回 409，不合法返回 400，都不保存", async () => {
      const env = makeEnv()
      vi.stubGlobal("fetch", stubWhois())
      await post("/domain/api/add", env, { name: "a.com" })
      const dup = await post("/domain/api/add", env, { name: "A.COM." })
      expect(dup.status).toBe(409)
      expect((await bodyOf(dup)).error).toBe("a.com 已经在域名列表里")
      const bad = await post("/domain/api/add", env, { name: "not a domain" })
      expect(bad.status).toBe(400)
      expect((await bodyOf(bad)).error).toBe("域名格式不正确")
      expect((await list(env)).map((d: any) => d.name)).toEqual(["a.com"])
    })

    it("移除一个域名；它不存在时返回 404", async () => {
      const env = makeEnv()
      await post("/domain/api/save", env, { domains: ["a.com", "b.com"] })
      expect((await post("/domain/api/remove", env, { name: "a.com" })).status).toBe(200)
      expect((await list(env)).map((d: any) => d.name)).toEqual(["b.com"])
      expect((await post("/domain/api/remove", env, { name: "a.com" })).status).toBe(404)
    })

    it("停用后不参与检测：「立即检测」、/cron 与定时任务都跳过它", async () => {
      const env: any = makeEnv()
      await post("/domain/api/save", env, { domains: ["a.com", "b.com"] })
      const off = await post("/domain/api/enabled", env, { name: "a.com", enabled: false })
      expect(await bodyOf(off)).toMatchObject({ ok: true, name: "a.com", enabled: false })
      expect((await list(env)).map((d: any) => [d.name, d.enabled])).toEqual([
        ["a.com", false],
        ["b.com", true],
      ])

      const fetchMock = stubWhois()
      vi.stubGlobal("fetch", fetchMock)
      // 控制台的「立即检测」
      const run = await bodyOf(await post("/domain/api/run", env, {}))
      expect(run.results.map((r: any) => r.name)).toEqual(["b.com"])
      expect(run.disabled).toBe(1)
      // 外部调度
      const cron = await bodyOf(await post("/cron", env, {}, { "X-Cron-Secret": "cron-secret", "Content-Type": "application/json" }))
      expect(cron.domain.results.map((r: any) => r.name)).toEqual(["b.com"])
      expect(cron.domain.disabled).toBe(1)
      // 定时任务
      const pending: Promise<any>[] = []
      await worker.scheduled({}, env, { waitUntil: (p: Promise<any>) => pending.push(p) })
      await Promise.allSettled(pending)
      expect(fetchMock.mock.calls.every((c: any[]) => !String(c[0]).includes("a.com"))).toBe(true)
    })

    it("全部停用时检测结果为空并注明跳过的数量，一个 whois 请求都不发", async () => {
      const env: any = makeEnv()
      await post("/domain/api/save", env, { domains: ["a.com", "b.com"] })
      for (const name of ["a.com", "b.com"]) await post("/domain/api/enabled", env, { name, enabled: false })
      const fetchMock = stubWhois()
      vi.stubGlobal("fetch", fetchMock)
      const run = await bodyOf(await post("/domain/api/run", env, {}))
      expect(run).toEqual({ results: [], disabled: 2 })
      const pending: Promise<any>[] = []
      await worker.scheduled({}, env, { waitUntil: (p: Promise<any>) => pending.push(p) })
      await Promise.allSettled(pending)
      expect(fetchMock).not.toHaveBeenCalled()
    })

    it("重新启用后恢复检测", async () => {
      const env = makeEnv()
      await post("/domain/api/save", env, { domains: ["a.com"] })
      await post("/domain/api/enabled", env, { name: "a.com", enabled: false })
      const back = await post("/domain/api/enabled", env, { name: "a.com", enabled: true })
      expect(await bodyOf(back)).toMatchObject({ ok: true, name: "a.com", enabled: true })
      const fetchMock = stubWhois()
      vi.stubGlobal("fetch", fetchMock)
      expect((await bodyOf(await post("/domain/api/run", env, {}))).results).toHaveLength(1)
      expect(fetchMock).toHaveBeenCalledTimes(1)
    })

    it("校验有先后：先验口令，再看请求是否合法，最后看域名在不在", async () => {
      const env = makeEnv()
      const noAuth = { "Content-Type": "application/json" }
      for (const [path, body] of [
        ["/domain/api/add", { name: "a.com" }],
        ["/domain/api/remove", { name: "a.com" }],
        ["/domain/api/enabled", { name: "a.com", enabled: false }],
      ] as const) {
        expect((await post(path, env, body, noAuth)).status).toBe(401)
        expect((await post(path, env, body, { ...noAuth, "X-Admin-Token": "wrong" })).status).toBe(401)
      }
      // 只带调度口令也不行：这三个接口只认管理口令
      expect((await post("/domain/api/add", env, { name: "a.com" }, { "X-Cron-Secret": "cron-secret", "Content-Type": "application/json" })).status).toBe(401)
      expect((await post("/domain/api/enabled", env, { name: "a.com", enabled: "no" })).status).toBe(400)
      expect((await post("/domain/api/remove", env, {})).status).toBe(400)
      expect((await post("/domain/api/enabled", env, { name: "a.com", enabled: false })).status).toBe(404)
    })

    it("整份替换：已有的域名保留启用状态，不在清单里的被移除", async () => {
      const env = makeEnv()
      await post("/domain/api/save", env, { domains: ["a.com", "b.com"] })
      await post("/domain/api/enabled", env, { name: "a.com", enabled: false })
      await post("/domain/api/save", env, { domains: ["a.com", "c.com"] })
      expect((await list(env)).map((d: any) => [d.name, d.enabled])).toEqual([
        ["a.com", false],
        ["c.com", true],
      ])
    })
  })

  it("scheduled 在无账号时跑完且不抛错", async () => {
    const pending: Promise<any>[] = []
    await worker.scheduled({}, makeEnv(), { waitUntil: (p: Promise<any>) => pending.push(p) })
    const results = await Promise.allSettled(pending)
    expect(results.every((r) => r.status === "fulfilled")).toBe(true)
  })
})

describe("备份接口", () => {
  const PASSWORD = "backup-password"
  const h = { "X-Admin-Token": "admin-token", "Content-Type": "application/json" }
  const BACKUP_PATHS = ["/api/backup/export", "/api/backup/import"]

  const post = (path: string, env: any, body: unknown, headers: Record<string, string> = h) =>
    worker.fetch(
      new Request("http://x" + path, { method: "POST", headers, body: JSON.stringify(body) }),
      env,
      ctx
    )
  const get = (path: string, env: any) =>
    worker.fetch(new Request("http://x" + path, { headers: h }), env, ctx).then((r) => r.json())

  /** 备份接口会打派生耗时日志，收起来免得刷屏 */
  async function quiet<T>(fn: () => Promise<T>): Promise<T> {
    const log = vi.spyOn(console, "log").mockImplementation(() => {})
    try {
      return await fn()
    } finally {
      log.mockRestore()
    }
  }

  it("只认管理口令：不带口令或只带调度口令都是 401", async () =>
    quiet(async () => {
      for (const path of BACKUP_PATHS) {
        const anonymous = await post(path, makeEnv(), { password: PASSWORD }, { "Content-Type": "application/json" })
        expect(anonymous.status, path).toBe(401)
        const cronOnly = await post(path, makeEnv(), { password: PASSWORD }, {
          "X-Cron-Secret": "cron-secret",
          "Content-Type": "application/json",
        })
        expect(cronOnly.status, path).toBe(401)
      }
      // 带管理口令就进入处理：导出成功，导入因为没给备份文件而返回 400
      expect((await post("/api/backup/export", makeEnv(), { password: PASSWORD })).status).toBe(200)
      expect((await post("/api/backup/import", makeEnv(), { password: PASSWORD })).status).toBe(400)
    }))

  it("导出按附件下载、不缓存；口令过短返回 400", async () =>
    quiet(async () => {
      const res = await post("/api/backup/export", makeEnv(), { password: PASSWORD })
      expect(res.status).toBe(200)
      expect(res.headers.get("Content-Type")).toBe("application/json; charset=utf-8")
      expect(res.headers.get("Cache-Control")).toBe("no-store")
      expect(res.headers.get("Content-Disposition")).toMatch(/^attachment; filename="tasks-backup-\d{8}-\d{4}\.json"$/)
      expect(await res.json()).toMatchObject({ format: "worker-tasks-backup", version: 1 })

      for (const path of BACKUP_PATHS) {
        const short = await post(path, makeEnv(), { password: "short" })
        expect(short.status, path).toBe(400)
        expect(await short.json(), path).toEqual({ error: "备份口令至少 8 个字符" })
      }
    }))

  it("未配置主密钥：导出与导入都返回 500 并说明原因", async () =>
    quiet(async () => {
      const env = { ...makeEnv(), MASTER_KEY: "" }
      for (const path of BACKUP_PATHS) {
        const res = await post(path, env, { password: PASSWORD, backup: {} })
        expect(res.status, path).toBe(500)
        expect(await res.json(), path).toEqual({ error: "缺少 MASTER_KEY" })
      }
    }))

  it("口令、文件格式之类的问题返回 400，不会落成 500", async () =>
    quiet(async () => {
      const env = makeEnv()
      const backup = await (await post("/api/backup/export", env, { password: PASSWORD })).json()

      const wrongPassword = await post("/api/backup/import", env, { backup, password: "wrong-password-xx" })
      expect(wrongPassword.status).toBe(400)
      expect(await wrongPassword.json()).toEqual({ error: "备份口令不正确或文件已损坏" })

      const notBackup = await post("/api/backup/import", env, { backup: { hello: 1 }, password: PASSWORD })
      expect(notBackup.status).toBe(400)
      expect(await notBackup.json()).toEqual({ error: "不是有效的备份文件" })

      // 备份文件的原文直接放进去也行
      const asText = await post("/api/backup/import", env, { backup: JSON.stringify(backup), password: PASSWORD })
      expect(asText.status).toBe(200)
      expect(await asText.json()).toMatchObject({ ok: true, mode: "merge" })
    }))

  it("导出 → 导入往返：换一把主密钥的部署读到的数据与原部署一致", async () =>
    quiet(async () => {
      // 部署 A：一个 v2ex 账号、一份通知配置、一份域名清单
      const a = makeEnv()
      await post("/v2ex/api/add", a, { cookie: "a=1", label: "主号" })
      await post("/api/notify", a, { telegram: { enabled: true, token: "tg-token", chatId: "1" } })
      await post("/domain/api/save", a, { domains: ["a.com", "b.com"] })
      const backup = await (await post("/api/backup/export", a, { password: PASSWORD })).json()

      // 部署 B：另一个 KV、另一把主密钥
      const b = makeEnv()
      expect(b.MASTER_KEY).not.toBe(a.MASTER_KEY)
      expect(await b.data.get("v2ex:index:accounts")).toBeNull()
      const none = { added: 0, skipped: 0, removed: 0 }

      const merged = await post("/api/backup/import", b, { backup, password: PASSWORD })
      expect(merged.status).toBe(200)
      expect(await merged.json()).toEqual({
        ok: true,
        mode: "merge",
        accounts: { trae: none, wb: none, qoder: none, moss: none, v2ex: { added: 1, skipped: 0, removed: 0 }, atomgit: none, codearts: none, netease: none },
        notify: "imported",
        domains: { imported: 2, added: 2, replaced: false },
      })
      const read = ["/v2ex/api/list", "/api/notify", "/domain/api/list"]
      for (const path of read) expect(await get(path, b), path).toEqual(await get(path, a))

      // 再以覆盖模式导入一次：各接口的返回结果不变
      const replaced = await post("/api/backup/import", b, { backup, password: PASSWORD, mode: "replace" })
      expect(await replaced.json()).toMatchObject({ ok: true, mode: "replace", notify: "replaced" })
      for (const path of read) expect(await get(path, b), path).toEqual(await get(path, a))
    }))
})

describe("账号启用与停用", () => {
  const H = { "X-Admin-Token": "admin-token", "Content-Type": "application/json" }
  const PLATFORM_LIST: [string, string][] = [
    ["trae", "/trae/api/list"],
    ["wb", "/wb/api/list"],
    ["qoder", "/qoder/api/list"],
    ["moss", "/moss/api/list"],
    ["atomgit", "/atomgit/api/list"],
    ["v2ex", "/v2ex/api/list"],
  ]
  const accountId = (platform: string) => `x-${platform}`

  const toggle = (env: any, body: unknown, headers: any = H) =>
    worker.fetch(
      new Request("http://x/api/account/enabled", { method: "POST", headers, body: JSON.stringify(body) }),
      env,
      ctx
    )
  /** KV 的全部键值快照：用来证明一次失败的请求什么都没改 */
  const snapshot = (env: any) => [...env.data.store.entries()].sort()

  /** 六个平台各放一个启用中的账号（当天都没签过，加载列表不会去碰平台） */
  async function seeded() {
    const env = makeEnv()
    for (const [platform] of PLATFORM_LIST) {
      const v = vaultFor(env, platform as any)
      await v.put({
        id: accountId(platform),
        label: "主号",
        createdAt: 1,
        accessToken: "at-secret",
        refreshToken: "rt-secret",
        totalSigned: 3,
      })
      await v.saveIndex([{ id: accountId(platform), label: "主号", createdAt: 1 }])
    }
    return env
  }

  /** 六个平台的列表接口里，这个账号的那一项 */
  const listed = async (env: any) =>
    Promise.all(
      PLATFORM_LIST.map(async ([platform, path]) => {
        const list: any = await (await worker.fetch(new Request("http://x" + path, { headers: H }), env, ctx)).json()
        return [platform, list.accounts.find((a: any) => a.id === accountId(platform))] as const
      })
    )

  it("停用一个账号：保存停用状态并返回成功，账号仍在列表里且标为停用", async () => {
    const env = await seeded()
    const before = Object.fromEntries(
      await Promise.all(PLATFORM_LIST.map(async ([p]) => [p, await vaultFor(env, p as any).get(accountId(p))] as const))
    )
    for (const [platform] of PLATFORM_LIST) {
      const res = await toggle(env, { platform, id: accountId(platform), enabled: false })
      expect(res.status, platform).toBe(200)
      expect(await res.json(), platform).toEqual({ ok: true, platform, id: accountId(platform), enabled: false })
      // 只改了启用状态：令牌、备注与累计数据原样保留，索引也不动
      expect(await vaultFor(env, platform as any).get(accountId(platform)), platform).toEqual({
        ...before[platform],
        enabled: false,
      })
      expect(await vaultFor(env, platform as any).list(), platform).toEqual([
        { id: accountId(platform), label: "主号", createdAt: 1 },
      ])
    }
    for (const [platform, row] of await listed(env)) expect(row, platform).toMatchObject({ label: "主号", enabled: false })
  })

  it("重新启用：保存启用状态，列表里变回启用", async () => {
    const env = await seeded()
    for (const [platform] of PLATFORM_LIST) await toggle(env, { platform, id: accountId(platform), enabled: false })
    for (const [platform] of PLATFORM_LIST) {
      const res = await toggle(env, { platform, id: accountId(platform), enabled: true })
      expect(await res.json(), platform).toEqual({ ok: true, platform, id: accountId(platform), enabled: true })
    }
    for (const [platform, row] of await listed(env)) expect(row, platform).toMatchObject({ enabled: true })
  })

  it("账号不存在返回 404，不改变任何账号", async () => {
    const env = await seeded()
    const before = snapshot(env)
    const res = await toggle(env, { platform: "trae", id: "ghost", enabled: false })
    expect(res.status).toBe(404)
    expect(await res.json()).toEqual({ error: "账号不存在" })
    expect(snapshot(env)).toEqual(before)
  })

  it("请求不合法返回 400 并说明原因，不改变任何账号", async () => {
    const env = await seeded()
    const before = snapshot(env)
    const cases: [string, unknown, string][] = [
      ["平台不正确", { platform: "github", id: "x-trae", enabled: false }, "平台不正确"],
      ["平台缺失", { id: "x-trae", enabled: false }, "平台不正确"],
      ["缺少 id", { platform: "trae", enabled: false }, "缺少 id"],
      ["id 只有空格", { platform: "trae", id: "   ", enabled: false }, "缺少 id"],
      ["enabled 是字符串", { platform: "trae", id: "x-trae", enabled: "false" }, "enabled 必须是 true 或 false"],
      ["enabled 缺失", { platform: "trae", id: "x-trae" }, "enabled 必须是 true 或 false"],
      ["enabled 是数字", { platform: "trae", id: "x-trae", enabled: 0 }, "enabled 必须是 true 或 false"],
      // 请求不合法先于账号不存在
      ["请求不合法且账号不存在", { platform: "trae", id: "ghost", enabled: "yes" }, "enabled 必须是 true 或 false"],
      ["平台不正确且账号不存在", { platform: "github", id: "ghost", enabled: true }, "平台不正确"],
    ]
    for (const [name, body, error] of cases) {
      const res = await toggle(env, body)
      expect(res.status, name).toBe(400)
      expect(await res.json(), name).toEqual({ error })
    }
    expect(snapshot(env)).toEqual(before)
  })

  it("未带口令或口令不正确返回 401：先于请求是否合法与账号是否存在", async () => {
    const env = await seeded()
    const before = snapshot(env)
    // 管理接口只认 ADMIN_TOKEN：调度口令不算数
    for (const headers of [{}, { "X-Admin-Token": "wrong" }, { "X-Cron-Secret": "cron-secret" }]) {
      const res = await toggle(env, { platform: "github", id: "ghost" }, { ...headers, "Content-Type": "application/json" })
      expect(res.status, JSON.stringify(headers)).toBe(401)
    }
    expect(snapshot(env)).toEqual(before)
  })

  it("经外壳的两个入口运行时同样跳过停用的账号：「全部签到」与定时调度都不请求平台", async () => {
    const env = makeEnv()
    const fetchMock = vi.fn(async () => new Response("每日登录奖励已领取", { status: 200 }))
    vi.stubGlobal("fetch", fetchMock)
    try {
      // v2ex 的添加接口不访问平台
      const added: any = await (
        await worker.fetch(
          new Request("http://x/v2ex/api/add", {
            method: "POST",
            headers: H,
            body: JSON.stringify({ cookie: "a=1", label: "停用的" }),
          }),
          env,
          ctx
        )
      ).json()
      const off = await worker.fetch(
        new Request("http://x/api/account/enabled", {
          method: "POST",
          headers: H,
          body: JSON.stringify({ platform: "v2ex", id: added.id, enabled: false }),
        }),
        env,
        ctx
      )
      expect(off.status).toBe(200)

      const entries: [string, Record<string, string>][] = [
        ["/api/run-all?force=1", H],
        ["/cron", { "X-Cron-Secret": "cron-secret" }],
      ]
      for (const [path, headers] of entries) {
        const res = await worker.fetch(
          new Request("http://x" + path, { method: "POST", headers, body: "{}" }),
          env,
          ctx
        )
        expect(res.status, path).toBe(200)
        const data: any = await res.json()
        expect(data.v2ex, path).toEqual({ results: [], disabled: 1 })
        // 其余平台没有账号
        expect(data.trae, path).toMatchObject({ results: [], disabled: 0 })
      }
      expect(fetchMock).not.toHaveBeenCalled()
    } finally {
      vi.unstubAllGlobals()
    }
  })
})

describe("控制台里的启用与停用", () => {
  const page = async () => (await worker.fetch(new Request("http://x/"), makeEnv(), ctx)).text()
  /** 从页面脚本里取出一个顶层函数的源码（到行首的 } 为止） */
  const sourceOf = (text: string, name: string) => {
    const src = new RegExp(`function ${name}\\([^)]*\\)\\{[\\s\\S]*?\\n\\}\\n`).exec(text)?.[0]
    if (!src) throw new Error(`页面里找不到 ${name}`)
    return src
  }
  /** 开关相关的几个函数没有模块化，只能把源码拼起来求值后直接调用 */
  const fns = (text: string) => {
    const tag = /var TAG_OFF = [^\n]+\n/.exec(text)?.[0]
    if (!tag) throw new Error("页面里找不到 TAG_OFF")
    const names = ["esc", "isOff", "isOn", "rowOpen", "stateCellHtml", "opsHtml", "signedOf", "ratioOf"]
    const src = names.map((n) => sourceOf(text, n)).join("\n")
    return new Function(tag + "\n" + src + `\nreturn { ${names.slice(1).join(", ")} };`)() as Record<string, any>
  }

  it("启用中的账号：操作列是「停用」加「删除」，状态列照常显示今日状态", async () => {
    const f = fns(await page())
    // 列表响应里没有 enabled 字段（旧记录）的账号同样按启用处理
    for (const a of [{ id: "t1", enabled: true }, { id: "t2" }]) {
      const ops = f.opsHtml("trae", a)
      expect(ops).toContain(`data-toggle="trae|${a.id}|0"`)
      expect(ops).toMatch(/class="tg"[^>]*>停用<\/button>/)
      expect(ops).toContain(`data-del="trae|${a.id}">删除</button>`)
      expect(f.rowOpen(a)).toBe("<tr>")
    }
    expect(f.isOff({})).toBe(false)
    expect(f.isOff({ enabled: false })).toBe(true)
    const cell = f.stateCellHtml({ enabled: true }, '<span class="tag t-ok">已签</span>', "+50 积分")
    expect(cell).toContain('<span class="tag t-ok">已签</span>')
    expect(cell).toContain("+50 积分")
  })

  it("已停用的账号：操作列是「启用」，状态列只写「已停用」、不带原因，整行带置灰的类", async () => {
    const f = fns(await page())
    const a = { id: "m1", enabled: false, lastState: "token_dead", lastMsg: "登录态已失效，请重新粘贴" }
    const ops = f.opsHtml("moss", a)
    expect(ops).toContain('data-toggle="moss|m1|1"')
    expect(ops).toMatch(/class="tg"[^>]*>启用<\/button>/)
    expect(ops).toContain('data-del="moss|m1">删除</button>')
    expect(f.rowOpen(a)).toBe('<tr class="off">')
    // 旧的原因（令牌失效）不再出现在停用的账号旁边，免得像现在需要处理
    const cell = f.stateCellHtml(a, '<span class="tag t-bad">令牌失效</span>', a.lastMsg)
    expect(cell).toContain(">已停用</span>")
    expect(cell).not.toContain("令牌失效")
    expect(cell).not.toContain("登录态已失效")
  })

  it("六个平台的列表都接上了开关；按钮的悬停不沿用「删除」的红色，停用行淡化的是备注与数字列", async () => {
    const text = await page()
    for (const name of ["renderTrae", "renderWb", "renderQoder", "renderMoss", "renderAtomgit", "renderV2ex"]) {
      const body = sourceOf(text, name)
      expect(body, name).toContain("rowOpen(a)")
      expect(body, name).toContain("stateCellHtml(a,")
      expect(body, name).toContain("opsHtml(")
      expect(body, name).toContain("ratioOf(")
    }
    const hover = /\.list table button\.tg:hover\{[^}]*\}/.exec(text)?.[0]
    expect(hover).toContain("var(--pri)")
    expect(hover).not.toContain("var(--bad)")
    expect(text).toContain(".list tbody tr.off td{opacity:.5}")
    expect(text).toContain(".list tbody tr.off td.st,.list tbody tr.off td.ops{opacity:1}")
  })

  it("点击开关：调用切换接口，成功后重新加载该平台的列表；失败时显示原因并让按钮恢复可点；不弹确认", async () => {
    const text = await page()
    const body = /document\.querySelectorAll\('\[data-toggle\]'\)\.forEach\(function\(b\)\{\n([\s\S]*?)\n  \}\);\n/.exec(text)?.[1]
    if (!body) throw new Error("页面里找不到开关的点击处理")
    expect(body).not.toContain("confirm(")
    expect(body).not.toContain("askConfirm(")

    const click = async (outcome: Promise<unknown>, toggle = "wb|w1|1") => {
      const btn: any = { dataset: { toggle }, disabled: false }
      const api = vi.fn(() => outcome)
      const load = vi.fn(() => Promise.resolve())
      const showErr = vi.fn()
      new Function("b", "api", "load", "showErr", body)(btn, api, load, showErr)
      btn.onclick()
      // 等接口的 Promise 链走完
      await new Promise((resolve) => setTimeout(resolve, 0))
      return { btn, api, load, showErr }
    }
    const request = { method: "POST", body: JSON.stringify({ platform: "wb", id: "w1", enabled: true }) }

    // 切换后的刷新
    const ok = await click(Promise.resolve({ ok: true }))
    expect(ok.api.mock.calls).toEqual([["/api/account/enabled", request]])
    expect(ok.load.mock.calls).toEqual([["wb"]])
    expect(ok.showErr).not.toHaveBeenCalled()

    // 切换失败
    const bad = await click(Promise.reject(new Error("账号不存在")))
    expect(bad.api.mock.calls).toEqual([["/api/account/enabled", request]])
    expect(bad.load).not.toHaveBeenCalled()
    expect(bad.showErr.mock.calls).toEqual([["wb", expect.any(Error)]])
    expect(bad.btn.disabled).toBe(false)

    // 停用：目标状态是 false
    const off = await click(Promise.resolve({ ok: true }), "moss|m9|0")
    expect(JSON.parse((off.api.mock.calls as any[])[0][1].body)).toEqual({ platform: "moss", id: "m9", enabled: false })
    expect(off.load.mock.calls).toEqual([["moss"]])
  })

  it("计数只算启用中的账号：8 个账号停用 1 个其余已签时是 7/7，全部停用时是 0/0，顶栏合计同理", async () => {
    const text = await page()
    const f = fns(text)
    const acct = (i: number, extra: Record<string, unknown> = {}) => ({ id: "a" + i, signedToday: true, ...extra })
    const eight = Array.from({ length: 8 }, (_, i) => acct(i, i === 0 ? { enabled: false } : {}))
    expect(f.ratioOf(eight)).toBe("7/7")
    expect(f.ratioOf(eight.map((a) => ({ ...a, enabled: false })))).toBe("0/0")
    // 列表响应里没有 enabled 字段时按启用计
    expect(f.ratioOf([acct(1), acct(2)])).toBe("2/2")
    // 停用的账号即使今天签过也不进分子；启用中没签的进分母
    expect(f.signedOf([acct(1, { enabled: false }), acct(2, { signedToday: false })])).toEqual([0, 1])

    /** 顶栏合计：把页面里的 renderStat 求值后执行，返回它写进顶栏的文字 */
    const topbar = (data: Record<string, any>) => {
      const el = { textContent: "" }
      const render = new Function("state", "$", "signedOf", sourceOf(text, "renderStat") + "\nreturn renderStat;")(
        { data },
        () => el,
        f.signedOf
      ) as () => void
      render()
      return el.textContent
    }
    expect(topbar({ moss: { accounts: eight }, wb: { accounts: [acct(9), acct(10, { enabled: false })] } })).toBe("8 / 8")
    expect(topbar({ moss: { accounts: eight.map((a) => ({ ...a, enabled: false })) } })).toBe("0 / 0")
    // 一个平台都没加载出来时保持原样
    expect(topbar({})).toBe("—")
  })
})

describe("控制台里的 CodeArts 列表", () => {
  const page = async () => (await worker.fetch(new Request("http://x/"), makeEnv(), ctx)).text()
  const sourceOf = (text: string, name: string) => {
    const src = new RegExp(`function ${name}\\([^)]*\\)\\{[\\s\\S]*?\\n\\}\\n`).exec(text)?.[0]
    if (!src) throw new Error(`页面里找不到 ${name}`)
    return src
  }

  /** CodeArts 列表用到的页面函数：把源码拼起来求值，$、state 与 bindDel 换成桩 */
  function load(text: string) {
    const tag = /var TAG_OFF = [^\n]+\n/.exec(text)?.[0]
    if (!tag) throw new Error("页面里找不到 TAG_OFF")
    const names = [
      "esc",
      "isOff",
      "isOn",
      "rowOpen",
      "stateCellHtml",
      "labCellHtml",
      "opsHtml",
      "signedOf",
      "lastRunOf",
      "ratioOf",
      "tagCodearts",
      "renderCodearts",
    ]
    const src = names.map((n) => sourceOf(text, n)).join("\n")
    const els: Record<string, any> = {}
    const $ = (sel: string) => (els[sel] ??= { textContent: "", innerHTML: "", value: "", disabled: false })
    for (const sel of ["#list-codearts", "#cntCodearts", "#lastRun-codearts"]) $(sel)
    const state = { data: {} as Record<string, any> }
    const tagValue = /var TAG_OFF = '(.*)';/.exec(tag)?.[1] ?? ""
    const factory = new Function("state", "$", "bindDel", "TAG_OFF", src + "\nreturn { renderCodearts, tagCodearts };")
    const fns = factory(state, $, () => {}, tagValue)
    return { els, state, ...fns }
  }

  const acct = (id: string, extra: Record<string, any> = {}) => ({
    id,
    label: id,
    lastState: "new",
    lastMsg: "",
    lastRun: 0,
    lastOkDate: "",
    today: "2026-12-06",
    signedToday: false,
    enabled: true,
    ...extra,
  })

  it("空列表提示添加；有账号时渲染行、计数与最近运行，凭据不出现在列表里", async () => {
    const text = await page()
    const t = load(text)

    t.renderCodearts({ accounts: [] })
    expect(t.els["#list-codearts"].innerHTML).toContain("还没有账号")
    expect(t.els["#cntCodearts"].textContent).toBe("0/0")
    expect(t.els["#lastRun-codearts"].textContent).toBe("暂无账号")

    t.renderCodearts({
      accounts: [
        acct("c1", {
          label: "云上",
          lastState: "checked",
          lastMsg: "已领取今日奖励",
          lastRun: "2026-12-06T09:10:00 +08:00",
          lastOkDate: "2026-12-06",
          signedToday: true,
          credits: 100,
        }),
        acct("c2", {
          label: "备用",
          lastState: "token_dead",
          lastMsg: "Cookie 已失效：请重新登录 DevCloud 后粘贴新的 Cookie",
        }),
      ],
    })
    const html = t.els["#list-codearts"].innerHTML
    expect(html).toContain("<th>余额</th>")
    expect(html).toContain('data-label="余额">100</td>')
    expect(html).toContain("云上")
    expect(html).toContain("已签")
    expect(html).toContain("已领取今日奖励")
    expect(html).toContain("Cookie 失效")
    expect(html).toContain("Cookie 已失效：请重新登录 DevCloud 后粘贴新的 Cookie")
    expect(html).toContain("09:10")
    // 列表里永远不出现凭据
    expect(html).not.toContain("sess-111")
    expect(html).not.toContain("cftk-999")
    // 启用中的 2 个、今天已签的 1 个
    expect(t.els["#cntCodearts"].textContent).toBe("1/2")
    expect(t.els["#lastRun-codearts"].textContent).toContain("09:10")

    // 停用的账号整行置灰，状态格只写「已停用」
    t.renderCodearts({ accounts: [acct("c3", { label: "停用的", enabled: false })] })
    expect(t.els["#list-codearts"].innerHTML).toContain("已停用")
  })

  it("tagCodearts 按服务端状态挑词", async () => {
    const text = await page()
    const t = load(text)
    expect(t.tagCodearts(acct("a", { signedToday: true }))).toContain("已签")
    expect(t.tagCodearts(acct("a", { lastState: "token_dead" }))).toContain("Cookie 失效")
    expect(t.tagCodearts(acct("a", { lastState: "error" }))).toContain("失败")
    expect(t.tagCodearts(acct("a", { lastState: "skipped" }))).toContain("今日已完成")
    expect(t.tagCodearts(acct("a"))).toContain("今日未做")
  })
})

describe("控制台里的域名列表", () => {
  const page = async () => (await worker.fetch(new Request("http://x/"), makeEnv(), ctx)).text()
  const sourceOf = (text: string, name: string) => {
    const src = new RegExp(`function ${name}\\([^)]*\\)\\{[\\s\\S]*?\\n\\}\\n`).exec(text)?.[0]
    if (!src) throw new Error(`页面里找不到 ${name}`)
    return src
  }
  const row = (name: string, extra: Record<string, any> = {}) => ({
    name,
    enabled: true,
    available: null,
    preDelete: false,
    status: "",
    regdate: "",
    expdate: "",
    checkedAt: "",
    error: "",
    ...extra,
  })

  /** 域名列表用到的页面函数：把源码拼起来求值。页面里的 $、state、document 与几个全局函数换成桩 */
  function load(text: string, buttons: Record<string, any[]> = {}) {
    const tag = /var TAG_OFF = [^\n]+\n/.exec(text)?.[0]
    if (!tag) throw new Error("页面里找不到 TAG_OFF")
    const names = [
      "esc",
      "isOff",
      "isOn",
      "rowOpen",
      "stateCellHtml",
      "bjClock",
      "domTimeMs",
      "domTimeText",
      "domOpsHtml",
      "addDomain",
      "bindDomainOps",
      "renderDomain",
    ]
    const src = names.map((n) => sourceOf(text, n)).join("\n")
    const els: Record<string, any> = {}
    const $ = (sel: string) => (els[sel] ??= { textContent: "", innerHTML: "", value: "", disabled: false })
    for (const sel of ["#domainName", "#domainAdd", "#domainErr", "#list-domain", "#cntDomain", "#lastRun-domain", "#err-domain"]) $(sel)
    const state = { data: {} as Record<string, any> }
    const calls: { path: string; body: any }[] = []
    const toasts: string[] = []
    const errs: Record<string, string> = {}
    let loads = 0
    let respond: (path: string, body: any) => Promise<any> = () => Promise.resolve({ ok: true })
    let answer = () => true
    const asked: any[] = []
    const api = (path: string, opts: any) => {
      const body = JSON.parse(opts.body)
      calls.push({ path, body })
      return respond(path, body)
    }
    const f = new Function(
      "$",
      "state",
      "document",
      "api",
      "load",
      "toast",
      "showErr",
      "askConfirm",
      tag + "\n" + src + `\nreturn { ${names.slice(1).join(", ")} };`
    )(
      $,
      state,
      { querySelectorAll: (sel: string) => buttons[sel] ?? [] },
      api,
      () => {
        loads++
        return Promise.resolve()
      },
      (m: string) => {
        toasts.push(m)
      },
      (p: string, e: any) => {
        // 与页面里真实的 showErr 一致：写进该面板的错误区，没有内容就清空
        const text = e ? String(e.message || e) : ""
        errs[p] = text
        $("#err-" + p).textContent = text
      },
      // 页面内的确认框：记下问的是什么，按设定的答案回答
      (opt: any) => {
        asked.push(opt)
        return Promise.resolve(answer())
      }
    ) as Record<string, any>
    return {
      els,
      state,
      calls,
      toasts,
      errs,
      f,
      asked,
      loads: () => loads,
      reply: (r: (path: string, body: any) => Promise<any>) => (respond = r),
      confirmWith: (v: boolean) => (answer = () => v),
    }
  }

  it("启用中的域名：状态列照常显示检测结果，操作列是「停用」加「移除」", async () => {
    const { els, f } = load(await page())
    f.renderDomain({
      domains: [
        row("free.com", { available: true }),
        row("pre.com", { preDelete: true }),
        row("taken.com", { available: false }),
        row("bad.com", { error: "whois 超时" }),
        row("new.com"),
      ],
    })
    const html = els["#list-domain"].innerHTML
    expect(html).toContain('<tr><td class="labcell" data-label="域名">free.com</td><td class="st" data-label="状态"><span class="tag t-ok">可注册</span></td>')
    expect(html).toContain('<span class="tag t-warn">预删除</span><div class="hint" style="margin:2px 0 0">即将被释放，可抢注</div>')
    expect(html).toContain('<span class="tag t-idle">已注册</span>')
    expect(html).toContain('<span class="tag t-bad">检测失败</span><div class="hint" style="margin:2px 0 0">whois 超时</div>')
    expect(html).toContain('<span class="tag t-warn">未检测</span>')
    for (const name of ["free.com", "pre.com", "taken.com", "bad.com", "new.com"]) {
      expect(html).toContain(`<button class="tg" data-dom-toggle="${name}" data-next="0"`)
      expect(html).toContain(`>停用</button><button data-del-dom="${name}">移除</button>`)
    }
    expect(html).not.toContain('class="off"')
  })

  it("停用的域名：状态列只写「已停用」，整行置灰，操作列是「启用」加「移除」；其余几列照旧", async () => {
    const { els, f } = load(await page())
    f.renderDomain({
      domains: [
        row("old.com", {
          enabled: false,
          available: false,
          preDelete: true,
          status: "redemptionPeriod https://icann.org/epp#redemptionPeriod",
          expdate: "2026-12-20",
          checkedAt: "2026-12-05T10:20:00.000Z",
        }),
        row("bad.com", { enabled: false, error: "whois 超时", checkedAt: "2026-12-05T10:20:00.000Z" }),
      ],
    })
    const html = els["#list-domain"].innerHTML
    expect(html).toContain('<tr class="off"><td class="labcell" data-label="域名">old.com</td><td class="st" data-label="状态"><span class="tag t-idle">已停用</span></td>')
    expect(html).toContain('<td class="labcell" data-label="域名">bad.com</td><td class="st" data-label="状态"><span class="tag t-idle">已停用</span></td>')
    // 不再显示可注册状态与检测失败的原因
    expect(html).not.toContain("预删除")
    expect(html).not.toContain("检测失败")
    expect(html).not.toContain("whois 超时")
    // EPP 状态、到期时间与上次检测时间保留；早期以 UTC 存放的检测时间按北京时间显示（10:20 UTC → 18:20）
    expect(html).toContain("redemptionPeriod")
    expect(html).toContain("2026-12-20")
    expect(html).toContain("12-05 18:20")
    expect(html).not.toContain("12-05 10:20")
    for (const name of ["old.com", "bad.com"]) {
      expect(html).toContain(`data-dom-toggle="${name}" data-next="1"`)
      expect(html).toContain(`>启用</button><button data-del-dom="${name}">移除</button>`)
    }
  })

  it("标签页上的数字只算启用中的域名：可注册数 / 启用中的个数", async () => {
    const { els, f } = load(await page())
    // 5 个域名里 1 个可注册、2 个停用
    f.renderDomain({
      domains: [row("a.com", { available: true }), row("b.com", { available: true, enabled: false }), row("c.com", { enabled: false }), row("d.com"), row("e.com")],
    })
    expect(els["#cntDomain"].textContent).toBe("1/3")
    // 列表响应里没有 enabled 字段的按启用计
    f.renderDomain({ domains: [{ name: "a.com", available: true }] })
    expect(els["#cntDomain"].textContent).toBe("1/1")
    // 全部停用时是 0/0，域名仍然列出来
    f.renderDomain({ domains: [row("a.com", { enabled: false }), row("b.com", { enabled: false })] })
    expect(els["#cntDomain"].textContent).toBe("0/0")
    expect(els["#list-domain"].innerHTML).toContain("a.com")
  })

  it("还没有域名时提示到右侧添加", async () => {
    const { els, f } = load(await page())
    f.renderDomain({ domains: [] })
    expect(els["#list-domain"].innerHTML).toContain("还没有域名，在右侧添加一个")
    expect(els["#cntDomain"].textContent).toBe("0/0")
  })

  it("添加：成功后清空输入、刷新列表并提示；请求进行中按钮是进行中的样子", async () => {
    const m = load(await page())
    m.els["#domainName"].value = "  Example.COM. "
    m.reply(() => Promise.resolve({ ok: true, added: true, domain: { name: "example.com" } }))
    const p = m.f.addDomain()
    // 请求还没回来：按钮禁用，不能重复点
    expect(m.els["#domainAdd"]).toMatchObject({ disabled: true, textContent: "添加中…" })
    await p
    expect(m.calls).toEqual([{ path: "/domain/api/add", body: { name: "Example.COM." } }])
    expect(m.els["#domainName"].value).toBe("")
    expect(m.els["#domainAdd"]).toMatchObject({ disabled: false, textContent: "添加域名" })
    expect(m.loads()).toBe(1)
    expect(m.toasts).toEqual(["已添加 example.com"])
    expect(m.els["#domainErr"].textContent).toBe("")
  })

  it("添加失败（重复或格式不正确）：原因显示在输入框下方，输入保留，不刷新列表", async () => {
    const m = load(await page())
    m.els["#domainName"].value = "a.com"
    m.reply(() => Promise.reject(new Error("a.com 已经在域名列表里")))
    await m.f.addDomain()
    expect(m.els["#domainErr"].textContent).toBe("a.com 已经在域名列表里")
    expect(m.els["#domainName"].value).toBe("a.com")
    expect(m.loads()).toBe(0)
    expect(m.toasts).toEqual([])
    expect(m.els["#domainAdd"]).toMatchObject({ disabled: false, textContent: "添加域名" })
  })

  it("输入为空时不发请求", async () => {
    const m = load(await page())
    m.els["#domainName"].value = "   "
    await m.f.addDomain()
    expect(m.calls).toEqual([])
    expect(m.els["#domainErr"].textContent).toBe("请填写域名")
  })

  it("点击「停用」或「启用」：调用切换接口，成功后重新加载列表；失败时显示原因并让按钮恢复可点；不弹确认", async () => {
    const btn: { dataset: { domToggle: string; next: string }; disabled: boolean; onclick: () => Promise<void> } = {
      dataset: { domToggle: "a.com", next: "1" },
      disabled: false,
      onclick: async () => {},
    }
    const m = load(await page(), { "[data-dom-toggle]": [btn] })
    m.f.bindDomainOps()
    m.reply(() => Promise.resolve({ ok: true, name: "a.com", enabled: true }))
    await btn.onclick()
    expect(m.calls).toEqual([{ path: "/domain/api/enabled", body: { name: "a.com", enabled: true } }])
    expect(m.loads()).toBe(1)
    // 请求进行中按钮禁用，结束后恢复可点
    m.calls.length = 0
    let release!: () => void
    m.reply(() => new Promise<void>((resolve) => (release = resolve)))
    const again = btn.onclick()
    expect(btn.disabled).toBe(true)
    release()
    await again
    expect(btn.disabled).toBe(false)
    const loadsBefore = m.loads()

    // 失败：显示原因，按钮恢复，不刷新
    m.calls.length = 0
    m.reply(() => Promise.reject(new Error("域名不在列表里")))
    await btn.onclick()
    expect(m.errs.domain).toBe("域名不在列表里")
    expect(btn.disabled).toBe(false)
    expect(m.loads()).toBe(loadsBefore)
  })

  it("点击「移除」：确认后只移除这一个域名；取消时不发请求", async () => {
    const btn: { dataset: { delDom: string }; onclick: () => Promise<void> } = { dataset: { delDom: "a.com" }, onclick: async () => {} }
    const m = load(await page(), { "[data-del-dom]": [btn] })
    m.f.bindDomainOps()
    m.confirmWith(false)
    await btn.onclick()
    expect(m.calls).toEqual([])
    m.confirmWith(true)
    m.reply(() => Promise.resolve({ ok: true, name: "a.com" }))
    await btn.onclick()
    expect(m.calls).toEqual([{ path: "/domain/api/remove", body: { name: "a.com" } }])
    expect(m.loads()).toBe(1)
  })

  it("点「移除」问的是页面内的确认框：说明后果、点名这个域名、确认按钮是危险样式", async () => {
    const btn: { dataset: { delDom: string }; onclick: () => Promise<void> } = { dataset: { delDom: "a.com" }, onclick: async () => {} }
    const m = load(await page(), { "[data-del-dom]": [btn] })
    m.f.bindDomainOps()
    m.confirmWith(false)
    await btn.onclick()
    expect(m.asked).toEqual([
      {
        title: "移除域名",
        body: "移除后不再检测这个域名，它的检测结果会一并清除。",
        note: "域名：a.com",
        okText: "移除",
        danger: true,
      },
    ])
  })

  it("移除成功后，按钮下方属于这个域名的检测失败提示一并去掉；其它域名的提示保留，取消移除时不动", async () => {
    const btn: { dataset: { delDom: string }; onclick: () => Promise<void> } = { dataset: { delDom: "down.com" }, onclick: async () => {} }
    const m = load(await page(), { "[data-del-dom]": [btn] })
    m.f.bindDomainOps()
    const err = m.els["#err-domain"]
    // 「立即检测」之后按钮下方挂着两个检测失败的域名
    err.textContent = "down.com: 上游不可达\nother.com: 代理请求失败"
    m.confirmWith(false)
    await btn.onclick()
    expect(err.textContent).toBe("down.com: 上游不可达\nother.com: 代理请求失败")

    // 移除其中一个：它那一行去掉，别的域名那一行留着
    m.confirmWith(true)
    m.reply(() => Promise.resolve({ ok: true, name: "down.com" }))
    await btn.onclick()
    expect(err.textContent).toBe("other.com: 代理请求失败")

    // 失败的域名移除请求出错时，提示换成出错的原因
    m.reply(() => Promise.reject(new Error("域名不在列表里")))
    await btn.onclick()
    expect(err.textContent).toBe("域名不在列表里")
  })

  it("全部出错的域名都移除后，按钮下方的提示清空", async () => {
    const btn: { dataset: { delDom: string }; onclick: () => Promise<void> } = { dataset: { delDom: "down.com" }, onclick: async () => {} }
    const m = load(await page(), { "[data-del-dom]": [btn] })
    m.f.bindDomainOps()
    m.confirmWith(true)
    m.reply(() => Promise.resolve({ ok: true, name: "down.com" }))
    m.els["#err-domain"].textContent = "down.com: 上游不可达"
    await btn.onclick()
    expect(m.els["#err-domain"].textContent).toBe("")
  })

  it("检测时间按北京时间显示：新记录直接截取，早期以 UTC 存放的记录加上 8 小时", async () => {
    const text = await page()
    const domTimeText = new Function(sourceOf(text, "bjClock") + sourceOf(text, "domTimeMs") + sourceOf(text, "domTimeText") + "\nreturn domTimeText;")() as (
      s: unknown
    ) => string
    // 与其它平台的运行时间同一写法：带 +08:00 的北京时间文本
    expect(domTimeText("2026-12-06T03:50:12.345 +08:00")).toBe("12-06 03:50")
    // 早期记录是以 Z 结尾的 UTC：同一个时刻，显示应当一致
    expect(domTimeText("2026-12-05T19:50:12.345Z")).toBe("12-06 03:50")
    expect(domTimeText("2026-12-05T19:50:12Z")).toBe("12-06 03:50")
    // 没有检测过，或者内容看不懂
    expect(domTimeText("")).toBe("—")
    expect(domTimeText(undefined)).toBe("—")
    expect(domTimeText("刚才")).toBe("—")

    // 卡片右上角取最近一次检测：两种写法混在一起时按换算后的时刻比较，不按字符串比较
    const { els, f } = load(text)
    f.renderDomain({
      domains: [
        // 字符串比较会把它排在前面，实际上它是最晚的一次
        { name: "new.com", enabled: true, checkedAt: "2026-12-06T03:50:00.000 +08:00" },
        { name: "old.com", enabled: true, checkedAt: "2026-12-05T19:49:00.000Z" },
      ],
    })
    expect(els["#lastRun-domain"].textContent).toBe("12-06 03:50")
    expect(els["#list-domain"].innerHTML).toContain('<td class="time" data-label="上次检测">12-06 03:50</td>')
    f.renderDomain({ domains: [{ name: "new.com", enabled: true, checkedAt: "2026-12-05T19:49:00.000Z" }] })
    expect(els["#lastRun-domain"].textContent).toBe("12-06 03:49")
  })
})

describe("控制台的刷新按钮", () => {
  const page = async () => (await worker.fetch(new Request("http://x/"), makeEnv(), ctx)).text()
  const sourceOf = (text: string, name: string) => {
    const src = new RegExp(`function ${name}\\([^)]*\\)\\{[\\s\\S]*?\\n\\}\\n`).exec(text)?.[0]
    if (!src) throw new Error(`页面里找不到 ${name}`)
    return src
  }

  /** 把页面里的 refreshOne 拿出来执行：给它一个按钮和一个由测试决定何时返回的 load */
  function refreshButtonOf(text: string, platform = "trae") {
    const src = /var REFRESH_BUSY_MS = [^\n]*\n[\s\S]*?function refreshOne\(p\)\{[\s\S]*?\n\}\n/.exec(text)?.[0]
    if (!src) throw new Error("页面里找不到 refreshOne")
    const btn = { dataset: {} as Record<string, string>, className: "", disabled: false, textContent: "刷新" }
    const loads: string[] = []
    let finish!: (ok: boolean) => void
    const load = (p: string) => {
      loads.push(p)
      return new Promise<boolean>((resolve) => (finish = resolve))
    }
    const refreshOne = new Function("document", "load", src + "\nreturn refreshOne;")(
      { querySelectorAll: (sel: string) => (sel === `[data-refresh="${platform}"]` ? [btn] : []) },
      load
    ) as (p: string) => Promise<boolean>
    return { btn, loads, start: () => refreshOne(platform), finish: (ok: boolean) => finish(ok) }
  }

  beforeEach(() => vi.useFakeTimers())
  afterEach(() => vi.useRealTimers())

  it("点下去立即是「刷新中…」且禁用；请求没回来之前不重复发起", async () => {
    const { btn, loads, start, finish } = refreshButtonOf(await page())
    const first = start()
    expect(btn).toMatchObject({ disabled: true, textContent: "刷新中…", className: "" })
    // 进行中又调了一次处理函数：不重复请求（禁用的按钮本来也点不到）
    expect(await start()).toBe(false)
    expect(loads).toEqual(["trae"])
    finish(true)
    await vi.advanceTimersByTimeAsync(350)
    expect(await first).toBe(true)
  })

  it("请求很快就返回时，「刷新中…」也至少停留约三分之一秒，不会一闪而过", async () => {
    const { btn, start, finish } = refreshButtonOf(await page())
    const p = start()
    finish(true)
    await vi.advanceTimersByTimeAsync(349)
    expect(btn).toMatchObject({ disabled: true, textContent: "刷新中…" })
    await vi.advanceTimersByTimeAsync(1)
    expect(btn).toMatchObject({ disabled: false, textContent: "已刷新", className: "done" })
    expect(await p).toBe(true)
  })

  it("请求慢的时候不去额外等待：一回来就显示「已刷新」", async () => {
    const { btn, start, finish } = refreshButtonOf(await page())
    const p = start()
    await vi.advanceTimersByTimeAsync(2000)
    expect(btn).toMatchObject({ disabled: true, textContent: "刷新中…" })
    finish(true)
    await vi.advanceTimersByTimeAsync(0)
    expect(btn).toMatchObject({ disabled: false, textContent: "已刷新" })
    await p
  })

  it("「已刷新」约一秒多后恢复为「刷新」", async () => {
    const { btn, start, finish } = refreshButtonOf(await page())
    const p = start()
    finish(true)
    await vi.advanceTimersByTimeAsync(350)
    expect(btn).toMatchObject({ disabled: false, textContent: "已刷新", className: "done" })
    await vi.advanceTimersByTimeAsync(1399)
    expect(btn.textContent).toBe("已刷新")
    await vi.advanceTimersByTimeAsync(1)
    expect(btn).toMatchObject({ disabled: false, textContent: "刷新", className: "" })
    await p
  })

  it("刷新失败：按钮恢复为「刷新」且可以再点，不显示「已刷新」", async () => {
    const { btn, loads, start, finish } = refreshButtonOf(await page())
    const p = start()
    finish(false)
    await vi.advanceTimersByTimeAsync(350)
    expect(await p).toBe(false)
    expect(btn).toMatchObject({ disabled: false, textContent: "刷新", className: "" })
    // 之后也不会突然变成「已刷新」
    await vi.advanceTimersByTimeAsync(5000)
    expect(btn.textContent).toBe("刷新")
    // 可以再点
    const again = start()
    expect(loads).toHaveLength(2)
    expect(btn).toMatchObject({ disabled: true, textContent: "刷新中…" })
    finish(true)
    await vi.advanceTimersByTimeAsync(350)
    await again
  })

  it("「已刷新」还在时又点了一次：立即开始新一轮，上一轮留下的收尾不再生效", async () => {
    const { btn, loads, start, finish } = refreshButtonOf(await page())
    const first = start()
    finish(true)
    await vi.advanceTimersByTimeAsync(350)
    expect(btn.textContent).toBe("已刷新")
    // 上一轮的收尾定在此刻之后约 1400 毫秒；在那之前再点一次
    await vi.advanceTimersByTimeAsync(500)
    const second = start()
    expect(loads).toHaveLength(2)
    expect(btn).toMatchObject({ disabled: true, textContent: "刷新中…", className: "" })
    finish(true)
    await vi.advanceTimersByTimeAsync(350)
    expect(btn.textContent).toBe("已刷新")
    // 上一轮收尾的原定时间点（350 + 1400）到了：它已经被取消，不能把这一轮的状态改掉
    await vi.advanceTimersByTimeAsync(550)
    expect(btn).toMatchObject({ disabled: false, textContent: "已刷新", className: "done" })
    // 这一轮自己的 1400 毫秒到了才恢复
    await vi.advanceTimersByTimeAsync(900)
    expect(btn).toMatchObject({ disabled: false, textContent: "刷新", className: "" })
    expect(await first).toBe(true)
    expect(await second).toBe(true)
  })

  it("只动被点的那个标签页的按钮", async () => {
    const text = await page()
    const src = /var REFRESH_BUSY_MS = [^\n]*\n[\s\S]*?function refreshOne\(p\)\{[\s\S]*?\n\}\n/.exec(text)?.[0]
    if (!src) throw new Error("页面里找不到 refreshOne")
    const btns: Record<string, any> = {}
    for (const p of ["trae", "domain"]) btns[p] = { dataset: {}, className: "", disabled: false, textContent: "刷新" }
    const loads: string[] = []
    let finish!: (ok: boolean) => void
    const refreshOne = new Function("document", "load", src + "\nreturn refreshOne;")(
      {
        querySelectorAll: (sel: string) => {
          const p = /\[data-refresh="(\w+)"\]/.exec(sel)?.[1]
          return p && btns[p] ? [btns[p]] : []
        },
      },
      (p: string) => {
        loads.push(p)
        return new Promise<boolean>((resolve) => (finish = resolve))
      }
    ) as (p: string) => Promise<boolean>
    const p = refreshOne("domain")
    expect(btns.domain).toMatchObject({ disabled: true, textContent: "刷新中…" })
    expect(btns.trae).toMatchObject({ disabled: false, textContent: "刷新" })
    finish(true)
    await vi.advanceTimersByTimeAsync(350)
    await p
    expect(loads).toEqual(["domain"])
    expect(btns.domain.textContent).toBe("已刷新")
    expect(btns.trae.textContent).toBe("刷新")
  })

  it("load 成功返回 true 并渲染该平台，失败返回 false、把原因写进错误区，两种情况都不抛出", async () => {
    const src = sourceOf(await page(), "load")
    const make = (api: () => Promise<any>) => {
      const calls: string[] = []
      const render = (name: string) => () => {
        calls.push(name)
      }
      const load = new Function(
        "API_URL",
        "renderTrae",
        "renderWb",
        "renderMoss",
        "renderAtomgit",
        "renderV2ex",
        "renderDomain",
        "renderQoder",
        "renderStat",
        "showErr",
        "api",
        src + "\nreturn load;"
      )(
        { list: { trae: "/trae/api/list", domain: "/domain/api/list", qoder: "/qoder/api/list" } },
        render("trae"),
        render("wb"),
        render("moss"),
        render("atomgit"),
        render("v2ex"),
        render("domain"),
        render("qoder"),
        () => {
          calls.push("stat")
        },
        (p: string, e: any) => {
          calls.push(`err:${p}:${String(e.message || e)}`)
        },
        api
      ) as (p: string) => Promise<boolean>
      return { calls, load }
    }
    const ok = make(() => Promise.resolve({ accounts: [] }))
    expect(await ok.load("trae")).toBe(true)
    expect(await ok.load("domain")).toBe(true)
    expect(await ok.load("qoder")).toBe(true)
    expect(ok.calls).toEqual(["trae", "stat", "domain", "stat", "qoder", "stat"])
    const bad = make(() => Promise.reject(new Error("网络不可达")))
    expect(await bad.load("v2ex")).toBe(false)
    expect(bad.calls).toEqual(["err:v2ex:网络不可达", "stat"])
  })

  it("七个标签页的「刷新」都接到 refreshOne，样式里有「已刷新」的状态", async () => {
    const text = await page()
    expect(text).toContain("b.onclick = function(){ refreshOne(b.dataset.refresh); };")
    expect(text).not.toContain("b.onclick = function(){ load(b.dataset.refresh); };")
    for (const p of ["trae", "wb", "qoder", "moss", "atomgit", "v2ex", "domain"]) {
      expect(text).toContain(`<button data-refresh="${p}">刷新</button>`)
    }
    expect(text).toContain("button.done{color:var(--pri);border-color:var(--pri);background:var(--ok-bg)}")
  })
})

describe("控制台的提示与确认", () => {
  const page = async () => (await worker.fetch(new Request("http://x/"), makeEnv(), ctx)).text()
  const sourceOf = (text: string, name: string) => {
    const src = new RegExp(`function ${name}\\([^)]*\\)\\{[\\s\\S]*?\\n\\}\\n`).exec(text)?.[0]
    if (!src) throw new Error(`页面里找不到 ${name}`)
    return src
  }
  /** 写在某个弹窗的绑定里、缩进两格的函数：按缩进截到它自己的结尾 */
  const innerOf = (text: string, name: string) => {
    const src = new RegExp(`\\n  function ${name}\\(\\)\\{[\\s\\S]*?\\n  \\}\\n`).exec(text)?.[0]
    if (!src) throw new Error(`页面里找不到 ${name}`)
    return src
  }
  const scriptsOf = (text: string) => [...text.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((m) => m[1])

  /** 手写的元素桩：文本、子节点、类名、监听器与焦点 */
  function node(owner: any) {
    const el: any = {
      children: [] as any[], className: "", hidden: true, attrs: {} as Record<string, string>, raw: "",
      listeners: {} as Record<string, Function[]>, onclick: null as null | (() => void),
      appendChild(child: any) {
        el.children.push(child)
      },
      setAttribute(k: string, v: string) {
        el.attrs[k] = v
      },
      addEventListener(type: string, fn: Function) {
        ;(el.listeners[type] ??= []).push(fn)
      },
      focus() {
        owner.activeElement = el
      },
    }
    // 写 textContent 就是替换全部内容；读的时候把子节点的文字拼起来
    Object.defineProperty(el, "textContent", {
      get: () => (el.children.length ? el.children.map((c: any) => c.textContent).join("") : el.raw),
      set: (v: string) => {
        el.raw = String(v)
        el.children = []
      },
    })
    return el
  }

  /** 手写的文档桩：按 id 取元素、建元素、记监听器、记焦点 */
  function dom() {
    const doc: any = { activeElement: null, els: {} as Record<string, any>, listeners: {} as Record<string, Function[]> }
    doc.getElementById = (id: string) => (doc.els[id] ??= node(doc))
    doc.createElement = () => node(doc)
    doc.addEventListener = (type: string, fn: Function) => {
      ;(doc.listeners[type] ??= []).push(fn)
    }
    return doc
  }

  it("控制台有页面内的确认对话框；整段脚本里不再调用浏览器原生的弹窗", async () => {
    const text = await page()
    for (const part of [
      'class="nv-mask cf-mask" id="cfMask" hidden',
      'role="alertdialog" aria-modal="true" aria-labelledby="cfTitle" aria-describedby="cfBody"',
      '<h3 id="cfTitle">',
      'class="nv-body cf-body" id="cfBody"',
      '<button type="button" id="cfCancel">',
      '<button type="button" class="pri" id="cfOk">',
    ]) {
      expect(text, part).toContain(part)
    }
    // 危险按钮与 Toast 四种类型的样式
    expect(text).toContain("button#cfOk.danger{background:var(--bad-bg);border-color:var(--bad);color:var(--bad)}")
    for (const cls of [".toast.err .t-ico", ".toast.warn .t-ico", ".toast .t-ico.busy"]) expect(text).toContain(cls)
    // 提示按内容定宽、由 max-width 封顶：靠 left:50% 定位又不写宽度的话，窄屏上只有半屏宽
    expect(text).toContain("gap:10px;width:max-content;\n    max-width:min(560px,calc(100vw - 32px));")

    const scripts = scriptsOf(text).join("\n")
    // 没有 alert(、confirm(、prompt(；askConfirm( 不算
    expect(scripts).not.toMatch(/(^|[^\w.])(alert|confirm|prompt)\(/)
    // 四处确认都改走页面内的确认框
    expect(scripts).toContain("askConfirm({\n          title:'删除账号'")
    expect(scripts).toContain("askConfirm({\n          title:'移除域名'")
    expect(scripts).toContain("askConfirm({ title:'退出登录'")
    expect(scripts).toContain("askConfirm({ title:'覆盖导入'")
    // 提示与确认的文字都按纯文本写入
    expect(sourceOf(text, "toast")).not.toContain("innerHTML")
    expect(sourceOf(text, "askConfirm")).not.toContain("innerHTML")
  })

  it("Toast 分四种类型各带标记；多行时一行一条；内容按纯文本写入", async () => {
    const text = await page()
    const decl = /var toastTimer = null;\n/.exec(text)?.[0]
    if (!decl) throw new Error("页面里找不到 toastTimer")
    const doc = dom()
    const host = doc.getElementById("toast")
    const timers: number[] = []
    const toast = new Function("$", "document", "setTimeout", "clearTimeout", decl + sourceOf(text, "toast") + "\nreturn toast;")(
      () => host,
      doc,
      (_fn: Function, ms: number) => {
        timers.push(ms)
      },
      () => {}
    ) as (msg: unknown, kind?: unknown) => void
    const shown = () => ({
      cls: host.className,
      ico: host.children[0].className,
      mark: host.children[0].raw,
      lines: host.children[1].children.map((p: any) => p.raw),
    })

    toast("已添加 a.com")
    expect(shown()).toEqual({ cls: "toast on ok", ico: "t-ico", mark: "✓", lines: ["已添加 a.com"] })
    expect(timers.at(-1)).toBe(3200)

    toast("出错了", true)
    expect(shown()).toMatchObject({ cls: "toast on err", mark: "✕" })
    expect(timers.at(-1)).toBe(7000)

    toast("MoSS：1 条记录无法解密，已跳过", "warn")
    expect(shown()).toMatchObject({ cls: "toast on warn", mark: "!" })
    expect(timers.at(-1)).toBe(7000)

    // 进行中的停到被结果替换为止
    toast("保存中…", "busy")
    expect(shown()).toMatchObject({ cls: "toast on busy", ico: "t-ico busy", mark: "" })
    expect(timers.at(-1)).toBe(60000)

    // 多行：一行一条，每多一行多停一会儿
    const lines = ["已导出 tasks-backup.json：文件含全部凭据，请妥善保管", "MoSS：1 条记录无法解密，已跳过", "AtomGit：2 条记录无法解密，已跳过"]
    toast(lines, "warn")
    expect(shown().lines).toEqual(lines)
    expect(timers.at(-1)).toBe(7000 + 2 * 900)

    // 后一条替换前一条，不累加
    toast("又一条")
    expect(shown().lines).toEqual(["又一条"])

    // 备注里带了标记也只是文字
    const tricky = '<img src=x onerror="x()">的主号'
    toast(tricky)
    expect(host.children[1].children).toHaveLength(1)
    expect(host.children[1].children[0].raw).toBe(tricky)
  })

  /** 把确认对话框那一段脚本整段求值：函数与事件绑定都是页面里的 */
  function confirmBox(text: string) {
    const script = scriptsOf(text).find((s) => s.includes("function askConfirm("))
    if (!script) throw new Error("页面里找不到确认对话框的脚本")
    const doc = dom()
    const win: any = { logout: vi.fn() }
    const rawLogout = win.logout
    const box = new Function("document", "window", script + "\nreturn { askConfirm, finishConfirm };")(doc, win)
    const fire = (el: any, type: string, ev: Record<string, any> = {}) => {
      // 页面里有「点在遮罩自己身上才关」的判断，靠的是 this：调用时要把 this 绑到元素上
      for (const fn of el.listeners[type] ?? []) fn.call(el, { preventDefault() {}, ...ev })
    }
    return {
      doc, win, rawLogout, fire,
      mask: doc.getElementById("cfMask"), title: doc.getElementById("cfTitle"), body: doc.getElementById("cfBody"),
      ok: doc.getElementById("cfOk"), cancel: doc.getElementById("cfCancel"),
      askConfirm: box.askConfirm as (opt: Record<string, any>) => Promise<boolean>,
      finishConfirm: box.finishConfirm as (yes: boolean) => void,
    }
  }

  it("确认对话框：写明标题、说明与要点名的对象；破坏性操作用危险按钮，焦点先落在「取消」上", async () => {
    const c = confirmBox(await page())
    const opener = c.doc.getElementById("deleteBtn")
    opener.focus()
    const answer = c.askConfirm({ title: "删除账号", body: "删除后凭据与签到记录会一并清除。", note: "MoSS：主号", okText: "删除", danger: true })
    expect(c.mask.hidden).toBe(false)
    expect(c.title.textContent).toBe("删除账号")
    expect(c.body.children.map((p: any) => [p.className, p.textContent])).toEqual([
      ["", "删除后凭据与签到记录会一并清除。"],
      ["cf-note", "MoSS：主号"],
    ])
    expect([c.ok.textContent, c.ok.className]).toEqual(["删除", "danger"])
    expect(c.cancel.textContent).toBe("取消")
    expect(c.doc.activeElement).toBe(c.cancel)

    c.finishConfirm(true)
    await expect(answer).resolves.toBe(true)
    expect(c.mask.hidden).toBe(true)
    // 关掉后焦点回到原来的地方
    expect(c.doc.activeElement).toBe(opener)
  })

  it("确认对话框：说明可以分几段；不危险的操作用主按钮、焦点落在确认上；文案有默认值", async () => {
    const c = confirmBox(await page())
    const answer = c.askConfirm({ body: ["第一段", "第二段"] })
    expect(c.title.textContent).toBe("请确认")
    expect(c.body.children.map((p: any) => p.textContent)).toEqual(["第一段", "第二段"])
    expect([c.ok.textContent, c.ok.className, c.cancel.textContent]).toEqual(["确定", "pri", "取消"])
    expect(c.doc.activeElement).toBe(c.ok)
    c.finishConfirm(false)
    await expect(answer).resolves.toBe(false)
  })

  it("确认对话框：点确认才算确认；点「取消」、按 Esc、点遮罩都是取消，点在卡片里面不关", async () => {
    const c = confirmBox(await page())
    const ask = () => c.askConfirm({ title: "退出登录", okText: "退出" })

    let answer = ask()
    c.ok.onclick!()
    await expect(answer).resolves.toBe(true)

    for (const cancelBy of ["按钮", "Esc", "遮罩"]) {
      answer = ask()
      if (cancelBy === "按钮") c.cancel.onclick!()
      else if (cancelBy === "Esc") c.fire(c.doc, "keydown", { key: "Escape" })
      else c.fire(c.mask, "click", { target: c.mask })
      await expect(answer, cancelBy).resolves.toBe(false)
      expect(c.mask.hidden, cancelBy).toBe(true)
    }

    answer = ask()
    c.fire(c.mask, "click", { target: c.ok })
    expect(c.mask.hidden).toBe(false)
    c.finishConfirm(false)
    await answer
  })

  it("确认对话框：Tab 只在两个按钮之间转，不会跑到后面的页面上", async () => {
    const c = confirmBox(await page())
    const answer = c.askConfirm({ title: "删除账号", danger: true })
    expect(c.doc.activeElement).toBe(c.cancel)
    c.fire(c.mask, "keydown", { key: "Tab" })
    expect(c.doc.activeElement).toBe(c.ok)
    c.fire(c.mask, "keydown", { key: "Tab" })
    expect(c.doc.activeElement).toBe(c.cancel)
    c.fire(c.mask, "keydown", { key: "Tab", shiftKey: true })
    expect(c.doc.activeElement).toBe(c.ok)
    c.finishConfirm(false)
    await answer
  })

  it("确认对话框：同一时刻只留一个，前一个按取消；登录失效回到登录页时顺手关掉", async () => {
    const c = confirmBox(await page())
    const first = c.askConfirm({ title: "第一个" })
    const second = c.askConfirm({ title: "第二个" })
    await expect(first).resolves.toBe(false)
    expect(c.title.textContent).toBe("第二个")
    expect(c.mask.hidden).toBe(false)

    // 页面包装过的 logout：先关确认框，再回到登录页
    c.win.logout("登录已失效")
    await expect(second).resolves.toBe(false)
    expect(c.mask.hidden).toBe(true)
    expect(c.rawLogout).toHaveBeenCalledTimes(1)
    expect(c.rawLogout).toHaveBeenCalledWith("登录已失效")

    // 没有确认框开着时照常退出
    c.win.logout("")
    expect(c.rawLogout).toHaveBeenCalledTimes(2)
  })

  it("点「删除」：页面内确认并点名平台与备注；取消不发请求，确认后才删除，失败时显示原因", async () => {
    const text = await page()
    const btn: any = {
      dataset: { del: "moss|m1" },
      closest: (sel: string) => (sel === "tr" ? { querySelector: () => ({ textContent: "主号" }) } : null),
    }
    const asked: any[] = []
    const calls: { path: string; body: any }[] = []
    const errs: string[] = []
    let loads = 0
    let answer = false
    let respond: () => Promise<any> = () => Promise.resolve({ ok: true })
    const bindDel = new Function(
      "document", "askConfirm", "API_URL", "api", "load", "showErr",
      sourceOf(text, "bindDel") + "\nreturn bindDel;"
    )(
      { querySelectorAll: (sel: string) => (sel === "[data-del]" ? [btn] : []) },
      (opt: any) => {
        asked.push(opt)
        return Promise.resolve(answer)
      },
      { name: { moss: "MoSS" }, remove: { moss: "/moss/api/remove" } },
      (path: string, opts: any) => {
        calls.push({ path, body: JSON.parse(opts.body) })
        return respond()
      },
      () => {
        loads++
        return Promise.resolve()
      },
      (_p: string, e: unknown) => {
        errs.push(String((e as Error)?.message || e))
      }
    ) as () => void
    bindDel()
    expect(typeof btn.onclick).toBe("function")

    await btn.onclick()
    expect(asked).toEqual([
      {
        title: "删除账号",
        body: "删除后这个账号的登录凭据与签到记录会一并清除，之后要重新添加。",
        note: "MoSS：主号",
        okText: "删除",
        danger: true,
      },
    ])
    expect(calls).toEqual([])
    expect(loads).toBe(0)

    answer = true
    await btn.onclick()
    expect(calls).toEqual([{ path: "/moss/api/remove", body: { id: "m1" } }])
    expect(loads).toBe(1)

    respond = () => Promise.reject(new Error("账号不存在"))
    await btn.onclick()
    expect(errs).toEqual(["账号不存在"])
  })

  it("点「退出登录」：页面内确认；取消保持登录，确认后才退出", async () => {
    const text = await page()
    const src = /\$\('#logout'\)\.onclick = function\(\)\{[\s\S]*?\n\};\n/.exec(text)?.[0]
    if (!src) throw new Error("页面里找不到退出登录的点击处理")
    const asked: any[] = []
    const logged: string[] = []
    let answer = false
    const button: any = {}
    new Function("$", "askConfirm", "logout", src)(
      () => button,
      (opt: any) => {
        asked.push(opt)
        return Promise.resolve(answer)
      },
      (msg: string) => {
        logged.push(msg)
      }
    )

    await button.onclick()
    expect(asked).toEqual([{ title: "退出登录", body: "退出后要重新输入登录密码才能进入控制台。", okText: "退出" }])
    expect(logged).toEqual([])

    answer = true
    await button.onclick()
    expect(logged).toEqual([""])
  })

  /** 跑一次备份弹窗里的 doImport：页面里的函数配上手写的桩 */
  async function runImport(text: string, mode: "merge" | "replace", answer: boolean, withFile = true) {
    const decl = /\n  var REPLACE_WARN = \[[\s\S]*?\n  \];\n/.exec(text)?.[0]
    if (!decl) throw new Error("页面里找不到覆盖导入的确认说明")
    const out = {
      asked: [] as any[], calls: [] as { path: string; body: any }[], toasts: [] as any[], loads: 0,
      btn: { disabled: false, textContent: "导入" },
      importErr: { textContent: "x" }, result: { textContent: "x" },
    }
    const doImport = new Function(
      "document", "importErr", "result", "fileInput", "importPwd", "askConfirm", "call", "NAME", "NOTIFY", "toast", "loadAll",
      decl + innerOf(text, "doImport") + "\nreturn doImport;"
    )(
      {
        getElementById: () => out.btn,
        querySelector: () => ({ value: mode }),
      },
      out.importErr,
      out.result,
      { files: withFile ? [{ text: () => Promise.resolve('{"format":"worker-tasks-backup"}') }] : [] },
      { value: "backup-pass" },
      (opt: any) => {
        out.asked.push(opt)
        return Promise.resolve(answer)
      },
      (path: string, body: any) => {
        out.calls.push({ path, body })
        return Promise.resolve({
          data: { accounts: { trae: { added: 1, skipped: 0, removed: 2 } }, domains: { imported: 3, added: 3 }, notify: "replaced" },
        })
      },
      { trae: "Trae" },
      { replaced: "已换成备份里的配置" },
      (...a: any[]) => {
        out.toasts.push(a)
      },
      () => {
        out.loads++
        return Promise.resolve()
      }
    ) as () => Promise<void>
    await doImport()
    return out
  }

  it("覆盖导入先在页面内确认：取消时不发请求、按钮不动；确认后才导入", async () => {
    const text = await page()
    const cancelled = await runImport(text, "replace", false)
    expect(cancelled.asked).toEqual([
      {
        title: "覆盖导入",
        body: ["覆盖导入会用备份内容替换当前的账号、通知配置与域名列表。", "备份之后新增的账号会被删除。", "确定继续吗？"],
        okText: "覆盖导入",
        danger: true,
      },
    ])
    expect(cancelled.calls).toEqual([])
    expect(cancelled.toasts).toEqual([])
    expect(cancelled.loads).toBe(0)
    expect([cancelled.btn.disabled, cancelled.btn.textContent]).toEqual([false, "导入"])
    expect(cancelled.result.textContent).toBe("")

    const done = await runImport(text, "replace", true)
    expect(done.calls).toEqual([
      { path: "/api/backup/import", body: { backup: { format: "worker-tasks-backup" }, password: "backup-pass", mode: "replace" } },
    ])
    expect(done.result.textContent.split("\n")).toEqual(["Trae：写入 1，移除 2", "域名：已换成备份里的 3 个", "通知配置：已换成备份里的配置"])
    expect(done.toasts).toEqual([["覆盖导入完成", "ok"]])
    expect(done.loads).toBe(1)
    expect([done.btn.disabled, done.btn.textContent]).toEqual([false, "导入"])
  })

  it("合并导入不询问，直接导入；没选文件时提示先选，不询问", async () => {
    const text = await page()
    const merged = await runImport(text, "merge", false)
    expect(merged.asked).toEqual([])
    expect(merged.calls.map((c) => c.body.mode)).toEqual(["merge"])
    expect(merged.toasts).toEqual([["合并导入完成", "ok"]])

    const noFile = await runImport(text, "replace", true, false)
    expect(noFile.asked).toEqual([])
    expect(noFile.calls).toEqual([])
    expect(noFile.importErr.textContent).toBe("请先选择备份文件")
  })

  it("导出完成后的提示：一行导出结果，被跳过的记录各占一行，按「注意」显示而不是出错", async () => {
    const text = await page()
    const toasts: any[] = []
    let warnings: string[] = []
    const anchor: any = { click() {}, remove() {} }
    const exportErr = { textContent: "" }
    const exportPwd = { value: "backup-pass" }
    const doc: any = { getElementById: () => ({}), createElement: () => anchor, body: { appendChild() {} } }
    const doExport = new Function(
      "document", "exportErr", "exportPwd", "call", "URL", "Blob", "setTimeout", "toast",
      innerOf(text, "doExport") + "\nreturn doExport;"
    )(
      doc,
      exportErr,
      exportPwd,
      () => Promise.resolve({ res: { headers: { get: () => 'attachment; filename="tasks-backup-20261207-0155.json"' } }, data: { warnings }, text: "{}" }),
      { createObjectURL: () => "blob:x", revokeObjectURL() {} },
      class {
        constructor(_parts: any, _opts: any) {}
      },
      () => {},
      (...a: any[]) => {
        toasts.push(a)
      }
    ) as () => Promise<void>

    const exported = "已导出 tasks-backup-20261207-0155.json：文件含全部凭据，请妥善保管"
    await doExport()
    expect(exportErr.textContent).toBe("")
    expect(anchor.download).toBe("tasks-backup-20261207-0155.json")
    expect(toasts).toEqual([[[exported], "ok"]])
    // 导出后口令框是清空的
    expect(exportPwd.value).toBe("")

    warnings = ["MoSS：1 条记录无法解密，已跳过", "AtomGit：2 条记录无法解密，已跳过"]
    exportPwd.value = "backup-pass"
    await doExport()
    expect(toasts.at(-1)).toEqual([
      [exported, "MoSS：1 条记录无法解密，已跳过", "AtomGit：2 条记录无法解密，已跳过"],
      "warn",
    ])
  })

  it("通知弹窗里：保存与发送的进行中提示、保存结果与「读的是环境变量」的提示各归各的类型", async () => {
    const text = await page()
    expect(text).toContain("toast('保存中…', 'busy');")
    expect(text).toContain("toast('发送中…', 'busy');")
    expect(text).toContain("'已保存，但还没有填完整启用的渠道', d.channels && d.channels.length ? 'ok' : 'warn');")
    expect(text).toContain("toast('当前读的是环境变量，保存后会改存到 KV', 'warn');")
  })
})

describe("拆分调用执行", () => {
  it("/internal/run/step 与 /internal/run/unit 无口令返回 401", async () => {
    const env = makeEnv()
    for (const path of ["/internal/run/step", "/internal/run/unit"]) {
      const res = await worker.fetch(new Request("http://x" + path, { method: "POST" }), env, ctx)
      expect(res.status).toBe(401)
    }
  })

  it("配置自绑定时每个任务单元各走一次独立调用，入口等汇总", async () => {
    const env: any = makeEnv()
    const paths: string[] = []
    env.self = {
      fetch: async (req: Request) => {
        paths.push(new URL(req.url).pathname)
        return worker.fetch(req, env, ctx)
      },
    }
    await env.data.put(
      "domains",
      JSON.stringify(Array.from({ length: 12 }, (_, i) => ({ name: `d${i}.com`, enabled: true })))
    )
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(JSON.stringify({ code: 200, regdate: "", expdate: "", status: "" }), { status: 200 }))
    )
    try {
      const res = await worker.fetch(new Request("http://x/cron?key=cron-secret"), env, ctx)
      expect(res.status).toBe(200)
      const data: any = await res.json()
      expect(data.domain.results).toHaveLength(12)
      // 平台清单上每个平台一个任务（没有账号的走探测）+ 两批域名
      expect(paths.filter((p) => p === "/internal/run/unit")).toHaveLength(10)
      // 任务多于一批：入口触发一次，中间再续一次
      expect(paths.filter((p) => p === "/internal/run/step").length).toBeGreaterThanOrEqual(2)
    } finally {
      vi.unstubAllGlobals()
    }
  })
})
