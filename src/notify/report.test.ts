import { afterEach, describe, expect, it, vi } from "vitest"
import { b64encode, hmacSha256Base64, randomBytes } from "../core/crypto"
import { formatReport, hasSavedNotifyConfig, loadNotifyConfig, notifyChannels, notifyRun, pickAlerts, saveNotifyConfig } from "./report"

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
  return { data: fakeKV(), MASTER_KEY: b64encode(randomBytes(32)) }
}

afterEach(() => vi.unstubAllGlobals())

describe("汇总文本", () => {
  it("包含三个平台与失败摘要", () => {
    const text = formatReport({
      at: "2026-12-05T08:10:00 +08:00",
      trae: { results: [{ label: "主号", state: "checked", msg: "+50 积分" }] },
      wb: { results: [{ label: "备用", state: "skipped", msg: "今日已完成" }] },
      qoder: { results: [{ label: "小号", state: "error", msg: "凭证失效" }] },
    })
    expect(text).toContain("Trae")
    expect(text).toContain("WorkBuddy")
    expect(text).toContain("Qoder")
    expect(text).toContain("失败 1")
    expect(text).toContain("需要处理")
  })

  it("没有账号的平台单独标注", () => {
    const text = formatReport({ at: "2026-12-05T08:10:00 +08:00", trae: { results: [] } })
    expect(text).toContain("没有账号")
  })

  it("平台整体异常时显示错误而不是统计", () => {
    const text = formatReport({ at: "x", trae: { error: "网络不可达" } })
    expect(text).toContain("网络不可达")
  })
})

describe("汇总格式：MoSS", () => {
  it("签到成功时出现 MoSS 行，账号行写本轮到账与余额", () => {
    const text = formatReport({
      at: "2026-12-05T08:10:00 +08:00",
      moss: { results: [{ label: "主号", state: "checked", msg: "+50 积分 · 余额 50", credit: 50, credits: 50 }] },
    })
    expect(text).toContain("MoSS  ✅ 1/1")
    expect(text).toContain("   · 主号 +50 积分 · 余额 50")
    expect(text).not.toContain("需要处理")
  })

  it("强制重跑的账号今天早已签过：平台行计成「已签」，明细写「已签 · 余额 X」，不说成本轮又到账", () => {
    // MoSS 以强制模式重跑时，今天早已签过的账号结果状态是「当天已签」
    const text = formatReport({
      at: "x",
      moss: { results: [{ label: "主号", state: "already", msg: "+50 积分 · 余额 30", credit: null, credits: 30 }] },
    })
    expect(text.split("\n")[1]).toBe("MoSS  ✅ 1/1 · 已签 1")
    expect(text).toContain("   · 主号 已签 · 余额 30")
    expect(text).not.toContain("+50 积分")
    expect(text).not.toContain("需要处理")
  })

  it("「全部签到」重跑 MoSS：8 个今天早已签过的账号，平台行写「已签 8」，明细 8 行都在", () => {
    const results = Array.from({ length: 8 }, (_, i) => ({
      label: `jetsung.${i + 1}`,
      state: "already",
      msg: "+50 积分 · 余额 50",
      credit: null,
      credits: 50,
    }))
    const lines = formatReport({ at: "x", moss: { results } }).split("\n")
    // 标题、平台行、8 行明细；没有「还有 N 个」，也没有「需要处理」
    expect(lines).toHaveLength(10)
    expect(lines[1]).toBe("MoSS  ✅ 8/8 · 已签 8")
    expect(lines.slice(2)).toEqual(results.map((r) => `   · ${r.label} 已签 · 余额 50`))
  })

  it("没有账号时显示「没有账号」", () => {
    const text = formatReport({ at: "x", moss: { results: [] } })
    expect(text).toContain("MoSS  — 没有账号")
  })

  it("MoSS 整体出错时显示错误而不是统计", () => {
    const text = formatReport({ at: "x", moss: { error: "moss down" } })
    expect(text).toContain("MoSS  ❌ moss down")
    expect(text).toContain("需要处理")
  })

  it("令牌失效计入失败并带警告标记", () => {
    const text = formatReport({
      at: "x",
      moss: {
        results: [
          { label: "主号", state: "checked", msg: "+50 积分 · 余额 50", credit: 50, credits: 50 },
          { label: "备用", state: "token_dead", msg: "访问令牌已失效，请重新登录并粘贴新的 Cookie" },
        ],
      },
    })
    expect(text).toContain("MoSS  ⚠️ 1/2")
    expect(text).toContain("失败 1")
    expect(text).toContain("备用 访问令牌已失效")
  })

  it("今日已签显示为已处理而不是失败，也单列一行带上此刻的余额", () => {
    const text = formatReport({
      at: "x",
      moss: { results: [{ label: "主号", state: "skipped", msg: "今日已完成", credits: 55 }] },
    })
    expect(text).toContain("MoSS  ✅ 1/1 · 已签 1")
    expect(text).toContain("   · 主号 已签 · 余额 55")
  })
})

describe("汇总格式：AtomGit", () => {
  // 与平台模块的 summarize 一致：只写今日所得的总数与余额，不逐项列各步骤
  const MSG = "+37 积分 · 余额 1147";

  it("账号完成任务时出现 AtomGit 行，并列出账号名称、今日所得与余额", () => {
    const text = formatReport({
      at: "x",
      atomgit: { results: [{ label: "主号", state: "checked", msg: MSG, text: MSG, gainedToday: 37 }] },
    });
    expect(text).toContain("AtomGit  ✅ 1/1");
    expect(text).toContain("主号 " + MSG);
    expect(text).not.toContain("需要处理");
  });

  it("部分步骤失败时带警告标记，并列出账号名称、失败的步骤与今日所得", () => {
    const msg = "分享失败：平台未确认完成 · +27 积分 · 余额 1137";
    const text = formatReport({ at: "x", atomgit: { results: [{ label: "主号", state: "error", msg, text: msg }] } });
    // 失败的账号不计入「已处理」
    expect(text).toContain("AtomGit  ⚠️ 0/1 · 失败 1");
    expect(text).toContain("主号 " + msg);
    expect(text).toContain("需要处理");
  });

  it("AtomGit 整体出错时显示错误而不是统计", () => {
    const text = formatReport({ at: "x", atomgit: { error: "atomgit down" } });
    expect(text).toContain("AtomGit  ❌ atomgit down");
    expect(text).toContain("需要处理");
  });

  it("没有账号时显示「没有账号」；今日已完成显示为已处理，账号行写「已签 · 余额 X」", () => {
    expect(formatReport({ at: "x", atomgit: { results: [] } })).toContain("AtomGit  — 没有账号");
    const text = formatReport({
      at: "x",
      atomgit: { results: [{ label: "主号", state: "skipped", msg: "今日已完成", credits: 1147 }] },
    });
    expect(text).toContain("AtomGit  ✅ 1/1 · 已签 1");
    expect(text).toContain("   · 主号 已签 · 余额 1147");
  });
});

describe("汇总格式：CodeArts", () => {
  it("账号领取成功时出现 CodeArts 行：平台不返回每次领到多少，账号行写「已领取 · 余额 X」", () => {
    const text = formatReport({
      at: "x",
      codearts: { results: [{ label: "云上", state: "checked", msg: "已领取今日奖励", credits: 1200 }] },
    });
    expect(text).toContain("CodeArts  ✅ 1/1");
    expect(text).toContain("   · 云上 已领取 · 余额 1200");
    expect(text).not.toContain("+0");
    expect(text).not.toContain("需要处理");
  });

  it("账号失败或 Cookie 失效时带警告标记与原因", () => {
    const text = formatReport({
      at: "x",
      codearts: {
        results: [{ label: "云上", state: "token_dead", msg: "Cookie 已失效：请重新登录 DevCloud 后粘贴新的 Cookie" }],
      },
    });
    expect(text).toContain("CodeArts  ⚠️ 0/1 · 失败 1");
    expect(text).toContain("云上 Cookie 已失效");
    expect(text).toContain("需要处理");
  });

  it("CodeArts 整体出错时显示错误而不是统计", () => {
    const text = formatReport({ at: "x", codearts: { error: "codearts down" } });
    expect(text).toContain("CodeArts  ❌ codearts down");
    expect(text).toContain("需要处理");
  });

  it("没有账号时显示「没有账号」；今日已完成显示为已处理", () => {
    expect(formatReport({ at: "x", codearts: { results: [] } })).toContain("CodeArts  — 没有账号");
    const text = formatReport({
      at: "x",
      codearts: { results: [{ label: "云上", state: "skipped", msg: "今日已完成", credits: 1200 }] },
    });
    expect(text).toContain("CodeArts  ✅ 1/1 · 已签 1");
    expect(text).toContain("   · 云上 已签 · 余额 1200");
  });
});

describe("汇总格式：账号行的统一写法", () => {
  it("七个平台一个写法：本轮签成「+N 积分 · 余额 X」，当天已签「已签 · 余额 X」，失败或还在等平台的直接写原因", () => {
    const text = formatReport({
      at: "x",
      trae: {
        results: [
          { label: "新签", state: "checked", msg: "+30 积分", credit: 30, credits: 1250 },
          { label: "已签", state: "already", msg: "今日已签", credits: 980 },
          { label: "跳过", state: "skipped", msg: "今日已完成", credits: 980 },
        ],
      },
      wb: { results: [{ label: "乙", state: "checked", msg: "+100 积分", credit: 100, credits: 1500 }] },
      qoder: { results: [{ label: "丙", state: "checked", msg: "领取成功 +50 credits", credit: 50 }] },
      moss: { results: [{ label: "丁", state: "token_dead", msg: "访问令牌已失效，请重新登录 create.moss.cn 并粘贴新的 Cookie" }] },
      codearts: { results: [{ label: "戊", state: "checked", msg: "已领取今日奖励", credits: 1200 }] },
      v2ex: { results: [{ label: "己", state: "checked", ok: true, msg: "每日登录奖励领取成功", gold: 12, copper: 340 }] },
    })
    expect(text.split("\n")).toEqual([
      "📋 签到完成 · ",
      "Trae  ✅ 3/3 · 新签 1 · 已签 2",
      "   · 新签 +30 积分 · 余额 1250",
      "   · 已签 已签 · 余额 980",
      "   · 跳过 已签 · 余额 980",
      "WorkBuddy  ✅ 1/1",
      "   · 乙 +100 积分 · 余额 1500",
      "Qoder  ✅ 1/1",
      // Qoder 的接口不返回余额，就不写余额
      "   · 丙 +50 积分",
      "MoSS  ⚠️ 0/1 · 失败 1",
      "   · 丁 访问令牌已失效，请重新登录 create.moss.cn 并粘贴新的 Cookie",
      "CodeArts  ✅ 1/1",
      "   · 戊 已领取 · 余额 1200",
      "v2ex  ✅ 1/1",
      "   · 己 已领取 · 余额 12 金币 340 铜币",
      "",
      "需要处理的部分可以打开控制台看一眼。",
    ])
  })

  it("平台给不出的项不写、不估算：没有到账数也没有余额时，已签的账号只写「已签」", () => {
    const text = formatReport({ at: "x", qoder: { results: [{ label: "丙", state: "skipped", msg: "今日已完成" }] } })
    expect(text.split("\n")).toContain("   · 丙 已签")
    expect(text).not.toContain("余额")
    expect(text).not.toContain("+0")
  })

  it("余额有小数时最多两位；失败原因太长时截到一行", () => {
    const long = "签到失败 " + "原因".repeat(80)
    const text = formatReport({
      at: "x",
      trae: {
        results: [
          { label: "甲", state: "checked", msg: "+12.5 积分", credit: 12.5, credits: 1234.56 },
          { label: "乙", state: "error", msg: long },
        ],
      },
    })
    expect(text).toContain("   · 甲 +12.5 积分 · 余额 1234.56")
    expect(text).toContain("   · 乙 " + long.slice(0, 90))
    expect(text).not.toContain(long.slice(0, 91))
  })

  it("账号再多也全部列出来，不按数量截断", () => {
    const results = Array.from({ length: 20 }, (_, i) => ({ label: `账号${i + 1}`, state: "checked", msg: "签到成功", credit: 5 }))
    const lines = formatReport({ at: "x", trae: { results } }).split("\n")
    // 标题、平台行、20 行明细；不再有「还有 N 个」
    expect(lines).toHaveLength(22)
    expect(lines[1]).toBe("Trae  ✅ 20/20")
    expect(lines.slice(2)).toEqual(results.map((r) => `   · ${r.label} +5 积分`))
  })

  it("v2ex 的账号同样全部列出", () => {
    const results = Array.from({ length: 9 }, (_, i) => ({ label: `v${i + 1}`, state: "already", msg: "今日已签到", gold: 12, copper: 340 }))
    const lines = formatReport({ at: "x", v2ex: { results } }).split("\n")
    expect(lines).toHaveLength(11)
    expect(lines[1]).toBe("v2ex  ✅ 9/9")
    expect(lines.slice(2)).toEqual(results.map((r) => `   · ${r.label} 已签 · 余额 12 金币 340 铜币`))
  })
})

describe("汇总格式：停用的账号", () => {
  const checked = (label: string) => ({ label, state: "checked", msg: "+50 积分", credit: 50 })

  it("部分账号停用：统计只算启用中的，平台一行注明停用数量，明细里没有停用的账号", () => {
    const results = Array.from({ length: 7 }, (_, i) => checked(`账号${i + 1}`))
    const text = formatReport({ at: "x", moss: { results, disabled: 1 } })
    // 有停用账号时这一行不再是「全部是新签」，按既有规则把明细也写出来
    expect(text).toContain("MoSS  ✅ 7/7 · 新签 7 · 停用 1")
    expect(text).toContain("账号1 +50 积分")
    // 停用的账号没有结果，也就不会出现在任何明细里；它也不算需要处理的事
    expect(text).not.toContain("需要处理")
  })

  it("有失败也有停用时：停用不计入失败，数量排在最后", () => {
    const results = [checked("甲"), { label: "乙", state: "token_dead", msg: "登录态已失效" }]
    const text = formatReport({ at: "x", trae: { results, disabled: 2 } })
    expect(text).toContain("Trae  ⚠️ 1/2 · 新签 1 · 失败 1 · 停用 2")
    expect(text).toContain("需要处理")
  })

  it("账号全部停用：写「没有启用的账号」并带数量，不带警告标记", () => {
    const text = formatReport({ at: "x", qoder: { results: [], disabled: 3 } })
    expect(text).toContain("Qoder  — 没有启用的账号（3 个已停用）")
    expect(text).not.toContain("⚠️")
    expect(text).not.toContain("没有账号")
    expect(text).not.toContain("需要处理")
  })

  it("v2ex 一行同理", () => {
    const ok = { label: "主号", state: "checked", msg: "每日登录奖励领取成功", ok: true }
    expect(formatReport({ at: "x", v2ex: { results: [ok], disabled: 1 } })).toContain("v2ex  ✅ 1/1 · 停用 1")
    expect(formatReport({ at: "x", v2ex: { results: [], disabled: 2 } })).toContain("v2ex  — 没有启用的账号（2 个已停用）")
  })

  it("每个平台每个账号一行，写法一致；没有停用账号时不出现停用字样", () => {
    const input = {
      at: "2026-12-05T08:10:00 +08:00",
      trae: { results: [checked("甲")] },
      wb: { results: [{ label: "乙", state: "skipped", msg: "今日已完成", credits: 1500 }] },
      qoder: { results: [{ label: "丙", state: "token_dead", msg: "凭证已失效" }] },
      moss: { results: [] },
      v2ex: { results: [{ label: "丁", state: "already", msg: "今日已签到", gold: 12, copper: 340 }] },
    }
    const expected = [
      "📋 签到完成 · 12-05 08:10",
      "Trae  ✅ 1/1",
      "   · 甲 +50 积分",
      "WorkBuddy  ✅ 1/1 · 已签 1",
      "   · 乙 已签 · 余额 1500",
      "Qoder  ⚠️ 0/1 · 失败 1",
      "   · 丙 凭证已失效",
      "MoSS  — 没有账号",
      "v2ex  ✅ 1/1",
      "   · 丁 已签 · 余额 12 金币 340 铜币",
      "",
      "需要处理的部分可以打开控制台看一眼。",
    ].join("\n")
    // 平台结果里没有 disabled 字段（旧版本的结构）
    expect(formatReport(input)).toBe(expected)
    // 停用数为 0 时也不多出任何字样
    const zero = Object.fromEntries(
      Object.entries(input).map(([k, v]) => [k, k === "at" ? v : { ...(v as object), disabled: 0 }])
    )
    expect(formatReport(zero)).toBe(expected)
  })
})

describe("通知配置", () => {
  it("保存后能读回，且 KV 中不是明文", async () => {
    const env = makeEnv()
    await saveNotifyConfig(env, {
      telegram: { enabled: true, token: "tg-token", chatId: "123" },
      qq: { enabled: false, appId: "app", secret: "sec", openid: "oid" },
    })
    const raw = env.data.store.get("notify:config")!
    expect(raw).not.toContain("tg-token")

    const cfg: any = await loadNotifyConfig(env)
    expect(cfg.telegram.token).toBe("tg-token")
    expect(cfg.qq.openid).toBe("oid")
  })

  it("未保存过时回退环境变量", async () => {
    const env: any = makeEnv()
    env.TG_BOT_TOKEN = "env-token"
    env.TG_CHAT_ID = "env-chat"
    const cfg: any = await loadNotifyConfig(env)
    expect(cfg.telegram.token).toBe("env-token")
  })

  it("不再读取早期版本的 bark 明文键，也不会写回配置", async () => {
    const env: any = makeEnv()
    await env.data.put("bark", "legacy-bark")
    const cfg: any = await loadNotifyConfig(env)
    expect(cfg.bark).toBeUndefined()
    expect(env.data.store.has("notify:config")).toBe(false)
    expect(env.data.store.get("bark")).toBe("legacy-bark")
  })

  it("是否在页面保存过：没保存为假，保存后为真", async () => {
    const env = makeEnv()
    expect(await hasSavedNotifyConfig(env)).toBe(false)
    await saveNotifyConfig(env, { telegram: { enabled: true, token: "t", chatId: "c" } })
    expect(await hasSavedNotifyConfig(env)).toBe(true)
  })

  it("只有参数完整且启用的渠道才参与发送", async () => {
    const env: any = makeEnv()
    await saveNotifyConfig(env, {
      telegram: { enabled: true, token: "t", chatId: "c" },
      qq: { enabled: false, appId: "a", secret: "s", openid: "o" },
    })
    const ch = await notifyChannels(env)
    expect(Object.keys(ch)).toEqual(["telegram"])

    await saveNotifyConfig(env, {
      telegram: { enabled: true, token: "t", chatId: "" },
      qq: { enabled: true, appId: "a", secret: "s", openid: "" },
    })
    expect(Object.keys(await notifyChannels(env))).toEqual([])
  })
})

describe("通知发送", () => {
  it("没有渠道时静默跳过", async () => {
    const r: any = await notifyRun(makeEnv(), { at: "x", trae: { results: [] } })
    expect(r.skipped).toBe(true)
  })

  it("发送失败只记录错误，不抛异常", async () => {
    const env: any = makeEnv()
    await saveNotifyConfig(env, { telegram: { enabled: true, token: "t", chatId: "c" }, qq: { enabled: false } })
    vi.stubGlobal("fetch", vi.fn(async () => new Response("boom", { status: 500 })))
    const r: any = await notifyRun(env, { at: "x", trae: { results: [] } })
    expect(Array.isArray(r.errors)).toBe(true)
    expect(r.errors[0]).toContain("Telegram")
  })

  it("发送成功返回渠道列表", async () => {
    const env: any = makeEnv()
    await saveNotifyConfig(env, { telegram: { enabled: true, token: "t", chatId: "c" }, qq: { enabled: false } })
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ ok: true }), { status: 200 })))
    const r: any = await notifyRun(env, { at: "x", trae: { results: [] } })
    expect(r.ok).toBe(true)
    expect(r.channels).toEqual(["telegram"])
  })
})

describe("追加渠道：Bark / Lark / 飞书 / 钉钉", () => {
  it("四个渠道都能存能读，且 KV 里不出现明文", async () => {
    const env: any = makeEnv()
    await saveNotifyConfig(env, {
      bark: { enabled: true, token: "bark-key", server: "bark.example.com" },
      lark: { enabled: true, token: "lark-hook" },
      feishu: { enabled: true, token: "feishu-hook" },
      dingtalk: { enabled: true, token: "https://oapi.dingtalk.com/robot/send?access_token=dt", secret: "SECdt" },
    })
    const raw = env.data.store.get("notify:config")!
    for (const s of ["bark-key", "lark-hook", "feishu-hook", "SECdt"]) expect(raw).not.toContain(s)

    const cfg: any = await loadNotifyConfig(env)
    expect(cfg.bark.token).toBe("bark-key")
    expect(cfg.lark.token).toBe("lark-hook")
    expect(cfg.feishu.token).toBe("feishu-hook")
    expect(cfg.dingtalk.secret).toBe("SECdt")
  })

  it("只有填完整的渠道才参与发送", async () => {
    const env: any = makeEnv()
    await saveNotifyConfig(env, {
      bark: { enabled: true, token: "k" },
      lark: { enabled: true, token: "" },
      feishu: { enabled: false, token: "f" },
      dingtalk: { enabled: true, token: "" },
    })
    expect(Object.keys(await notifyChannels(env))).toEqual(["bark"])
  })

  it("Bark 走 /push 并带 device_key，自建服务器可换域名", async () => {
    const env: any = makeEnv()
    await saveNotifyConfig(env, {
      bark: { enabled: true, token: "devkey", server: "bark.example.com" },
    })
    let seenUrl = ""
    let seenBody: any = null
    vi.stubGlobal("fetch", vi.fn(async (url: any, init: any) => {
      seenUrl = String(url)
      seenBody = JSON.parse(String(init?.body || "{}"))
      return new Response(JSON.stringify({ code: 200, message: "success" }), { status: 200 })
    }))
    const r: any = await notifyRun(env, { at: "x", trae: { results: [] } })
    expect(r.ok).toBe(true)
    expect(seenUrl).toBe("https://bark.example.com/push")
    expect(seenBody.device_key).toBe("devkey")
  })

  it("Bark 返回非 200 的 code 视为失败", async () => {
    const env: any = makeEnv()
    await saveNotifyConfig(env, { bark: { enabled: true, token: "k" } })
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ code: 400, message: "bad key" }), { status: 200 })))
    const r: any = await notifyRun(env, { at: "x", trae: { results: [] } })
    expect(r.errors[0]).toContain("Bark")
    expect(r.errors[0]).toContain("bad key")
  })

  it("Lark 与飞书走各自域名，token 可以是整段 Webhook", async () => {
    const env: any = makeEnv()
    await saveNotifyConfig(env, {
      lark: { enabled: true, token: "hook-token" },
      feishu: { enabled: true, token: "https://open.feishu.cn/open-apis/bot/v2/hook/custom" },
    })
    const urls: string[] = []
    vi.stubGlobal("fetch", vi.fn(async (url: any) => {
      urls.push(String(url))
      return new Response(JSON.stringify({ code: 0, msg: "success" }), { status: 200 })
    }))
    const r: any = await notifyRun(env, { at: "x", trae: { results: [] } })
    expect(r.ok).toBe(true)
    expect(urls).toContain("https://open.larksuite.com/open-apis/bot/v2/hook/hook-token")
    expect(urls).toContain("https://open.feishu.cn/open-apis/bot/v2/hook/custom")
  })

  it("飞书/Lark 加签：以 timestamp\\nsecret 为密钥签空串，放进 body", async () => {
    const env: any = makeEnv()
    await saveNotifyConfig(env, {
      feishu: { enabled: true, token: "https://open.feishu.cn/open-apis/bot/v2/hook/x", secret: "FStest" },
    })
    let seenBody: any = null
    vi.stubGlobal("fetch", vi.fn(async (_url: any, init: any) => {
      seenBody = JSON.parse(String(init?.body || "{}"))
      return new Response(JSON.stringify({ code: 0, msg: "success" }), { status: 200 })
    }))
    const r: any = await notifyRun(env, { at: "x", trae: { results: [] } })
    expect(r.ok).toBe(true)

    const ts = String(seenBody.timestamp)
    expect(ts).toMatch(/^\d{10}$/)
    expect(seenBody.sign).toBe(await hmacSha256Base64(ts + "\n" + "FStest", ""))
    expect(seenBody.msg_type).toBe("text")
  })

  it("没填签名密钥时不带 timestamp/sign", async () => {
    const env: any = makeEnv()
    await saveNotifyConfig(env, { lark: { enabled: true, token: "hook" } })
    let seenBody: any = null
    vi.stubGlobal("fetch", vi.fn(async (_url: any, init: any) => {
      seenBody = JSON.parse(String(init?.body || "{}"))
      return new Response(JSON.stringify({ code: 0 }), { status: 200 })
    }))
    await notifyRun(env, { at: "x", trae: { results: [] } })
    expect(seenBody.timestamp).toBeUndefined()
    expect(seenBody.sign).toBeUndefined()
  })

  it("钉钉加签把 timestamp/sign 拼进 URL，且签名可复算", async () => {
    const env: any = makeEnv()
    await saveNotifyConfig(env, {
      dingtalk: { enabled: true, token: "https://oapi.dingtalk.com/robot/send?access_token=abc", secret: "SECtest" },
    })
    let seenUrl = ""
    let seenBody: any = null
    vi.stubGlobal("fetch", vi.fn(async (url: any, init: any) => {
      seenUrl = String(url)
      seenBody = JSON.parse(String(init?.body || "{}"))
      return new Response(JSON.stringify({ errcode: 0, errmsg: "ok" }), { status: 200 })
    }))
    const r: any = await notifyRun(env, { at: "x", trae: { results: [] } })
    expect(r.ok).toBe(true)

    const u = new URL(seenUrl)
    expect(u.searchParams.get("access_token")).toBe("abc")
    const ts = u.searchParams.get("timestamp")!
    expect(ts).toBeTruthy()
    expect(u.searchParams.get("sign")).toBe(await hmacSha256Base64("SECtest", ts + "\nSECtest"))
    expect(seenBody.msgtype).toBe("text")
    expect(seenBody.text.content).toContain("签到完成")
  })

  it("钉钉 errcode 非 0 视为失败", async () => {
    const env: any = makeEnv()
    await saveNotifyConfig(env, {
      dingtalk: { enabled: true, token: "https://oapi.dingtalk.com/robot/send?access_token=abc" },
    })
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ errcode: 310000, errmsg: "sign not match" }), { status: 200 })))
    const r: any = await notifyRun(env, { at: "x", trae: { results: [] } })
    expect(r.errors[0]).toContain("钉钉")
    expect(r.errors[0]).toContain("sign not match")
  })

  it("多渠道并发，单个失败不影响其他渠道", async () => {
    const env: any = makeEnv()
    await saveNotifyConfig(env, {
      bark: { enabled: true, token: "k" },
      lark: { enabled: true, token: "hook" },
    })
    vi.stubGlobal("fetch", vi.fn(async (url: any) => {
      if (String(url).includes("api.day.app")) return new Response("boom", { status: 500 })
      return new Response(JSON.stringify({ code: 0 }), { status: 200 })
    }))
    const r: any = await notifyRun(env, { at: "x", trae: { results: [] } })
    expect(r.errors).toHaveLength(1)
    expect(r.errors[0]).toContain("Bark")
  })

  it("ntfy 默认发到 ntfy.sh，topic 放 body，无令牌时不带 Authorization", async () => {
    const env: any = makeEnv()
    await saveNotifyConfig(env, { ntfy: { enabled: true, token: "my-topic" } })
    let seenUrl = ""
    let seenHeaders: any = null
    let seenBody: any = null
    vi.stubGlobal("fetch", vi.fn(async (url: any, init: any) => {
      seenUrl = String(url)
      seenHeaders = init?.headers || {}
      seenBody = JSON.parse(String(init?.body || "{}"))
      return new Response(JSON.stringify({ id: "1", event: "message", topic: "my-topic" }), { status: 200 })
    }))
    const r: any = await notifyRun(env, { at: "x", trae: { results: [] } })
    expect(r.ok).toBe(true)
    expect(seenUrl).toBe("https://ntfy.sh")
    expect(seenBody.topic).toBe("my-topic")
    expect(seenBody.message).toContain("签到完成")
    expect(seenHeaders.authorization).toBeUndefined()
  })

  it("ntfy 支持完整地址、自建服务器与 Bearer 令牌", async () => {
    const env: any = makeEnv()
    await saveNotifyConfig(env, {
      ntfy: { enabled: true, token: "https://ntfy.example.com/alerts", auth: "tk_secret" },
    })
    let seenUrl = ""
    let seenHeaders: any = null
    let seenBody: any = null
    vi.stubGlobal("fetch", vi.fn(async (url: any, init: any) => {
      seenUrl = String(url)
      seenHeaders = init?.headers || {}
      seenBody = JSON.parse(String(init?.body || "{}"))
      return new Response(JSON.stringify({ event: "message" }), { status: 200 })
    }))
    const r: any = await notifyRun(env, { at: "x", trae: { results: [] } })
    expect(r.ok).toBe(true)
    expect(seenUrl).toBe("https://ntfy.example.com")
    expect(seenBody.topic).toBe("alerts")
    expect(seenHeaders.authorization).toBe("Bearer tk_secret")
  })

  it("ntfy 返回 error 字段视为失败", async () => {
    const env: any = makeEnv()
    await saveNotifyConfig(env, { ntfy: { enabled: true, token: "t" } })
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ error: "topic is reserved" }), { status: 200 })))
    const r: any = await notifyRun(env, { at: "x", trae: { results: [] } })
    expect(r.errors[0]).toContain("ntfy")
    expect(r.errors[0]).toContain("topic is reserved")
  })
})

describe("汇总格式：v2ex 与域名", () => {
  it("汇总里包含 v2ex 段：余额写金币数与铜币数", () => {
    const text = formatReport({
      at: "2026-12-05T08:10:00 +08:00",
      v2ex: { results: [{ label: "主号", state: "checked", ok: true, msg: "每日登录奖励已领取", gold: 12, copper: 340 }] },
    })
    expect(text).toContain("v2ex  ✅ 1/1")
    expect(text).toContain("   · 主号 已领取 · 余额 12 金币 340 铜币")
  })

  it("汇总里包含域名的可注册与预删除计数", () => {
    const text = formatReport({
      at: "2026-12-05T08:10:00 +08:00",
      domain: {
        results: [
          { name: "free.com", available: true, preDelete: false },
          { name: "old.com", available: false, preDelete: true },
          { name: "bad.com", available: null, preDelete: false, error: "超时" },
        ],
      },
    })
    expect(text).toContain("域名")
    expect(text).toContain("可注册 1")
    expect(text).toContain("预删除 1")
    expect(text).toContain("检测失败 1")
    expect(text).toContain("free.com 可注册")
    expect(text).toContain("old.com 预删除")
  })

  it("需要留意的域名再多也全部列出来：哪几个可注册、哪几个没检测成都看得到", () => {
    const free = Array.from({ length: 5 }, (_, i) => ({ name: `free${i}.com`, available: true, preDelete: false }))
    const bad = Array.from({ length: 5 }, (_, i) => ({ name: `bad${i}.com`, available: null, preDelete: false, error: "超时" }))
    const lines = formatReport({ at: "x", domain: { results: [...free, ...bad] } }).split("\n")
    // 标题、域名行、10 行明细，末尾是可注册时的「需要处理」提示；不再有「还有 N 个」
    expect(lines).toHaveLength(14)
    expect(lines[1]).toBe("域名  ⚠️ 10 个 · 可注册 5 · 检测失败 5")
    expect(lines.slice(2, 12)).toEqual([
      ...free.map((d) => `   · ${d.name} 可注册`),
      ...bad.map((d) => `   · ${d.name} 检测失败：超时`),
    ])
    expect(lines.slice(12)).toEqual(["", "需要处理的部分可以打开控制台看一眼。"])
  })

  it("v2ex 整体出错时显示错误", () => {
    const text = formatReport({ at: "x", v2ex: { error: "网络不可达" } })
    expect(text).toContain("网络不可达")
  })

  it("挑出重点事件：可注册与预删除", () => {
    const alerts = pickAlerts({
      domain: {
        results: [
          { name: "free.com", available: true, preDelete: false },
          { name: "old.com", available: false, preDelete: true },
          { name: "taken.com", available: false, preDelete: false },
        ],
      },
    })
    expect(alerts).toHaveLength(2)
    expect(alerts[0]).toContain("free.com")
    expect(alerts[1]).toContain("old.com")
  })
})

describe("汇总格式：停用的域名", () => {
  /** 汇总里「域名」那一行 */
  const domainLine = (domain: any) =>
    formatReport({ at: "2026-12-05T08:10:00 +08:00", domain })
      .split("\n")
      .find((line) => line.startsWith("域名"))

  it("部分域名停用：一行只算启用中的，行尾注明停用的数量，明细里只有启用的域名", () => {
    const text = formatReport({
      at: "x",
      domain: {
        // 5 个域名里 2 个停用，其余 3 个里 1 个可注册、1 个检测失败
        results: [
          { name: "free.com", available: true, preDelete: false },
          { name: "taken.com", available: false, preDelete: false },
          { name: "bad.com", available: null, preDelete: false, error: "超时" },
        ],
        disabled: 2,
      },
    })
    expect(text).toContain("域名  ⚠️ 3 个 · 可注册 1 · 检测失败 1 · 停用 2")
    expect(text).toContain("free.com 可注册")
    expect(text).toContain("bad.com 检测失败：超时")
  })

  it("全部域名停用：写「没有启用的域名」并带停用数量，不带警告标记", () => {
    expect(domainLine({ results: [], disabled: 3 })).toBe("域名  — 没有启用的域名（3 个已停用）")
  })

  it("全部停用时整条消息不带「需要处理」的提示行", () => {
    const text = formatReport({ at: "x", domain: { results: [], disabled: 1 } })
    expect(text).not.toContain("需要处理的部分")
  })

  it("停用的域名不进单独提醒：检测结果里本来就没有它", () => {
    expect(pickAlerts({ domain: { results: [], disabled: 2 } })).toEqual([])
    expect(pickAlerts({ domain: { results: [{ name: "free.com", available: true, preDelete: false }], disabled: 1 } })).toEqual([
      "free.com 可以注册了",
    ])
  })

  it("没有停用域名时与原来完全一致，不出现停用字样", () => {
    expect(domainLine({ results: [{ name: "free.com", available: true, preDelete: false }], disabled: 0 })).toBe("域名  ⚠️ 1 个 · 可注册 1")
    expect(domainLine({ results: [{ name: "free.com", available: true, preDelete: false }] })).toBe("域名  ⚠️ 1 个 · 可注册 1")
    // 一个域名都没有时仍是「没有域名」
    expect(domainLine({ results: [], disabled: 0 })).toBe("域名  — 没有域名")
    expect(domainLine({ results: [] })).toBe("域名  — 没有域名")
  })
})

describe("重点事件推送", () => {
  it("有重点事件时额外发一条，Bark 带响铃", async () => {
    const env: any = makeEnv()
    await saveNotifyConfig(env, { bark: { enabled: true, token: "k" } })
    const bodies: any[] = []
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url: any, init: any) => {
        bodies.push(JSON.parse(String(init?.body || "{}")))
        return new Response(JSON.stringify({ code: 200 }), { status: 200 })
      })
    )

    const r: any = await notifyRun(env, {
      at: "x",
      domain: { results: [{ name: "free.com", available: true, preDelete: false }] },
    })
    expect(r.ok).toBe(true)
    expect(bodies).toHaveLength(2)
    expect(bodies[0].sound).toBeUndefined()
    expect(bodies[1].sound).toBe("bell.caf")
    expect(bodies[1].body).toContain("free.com 可以注册了")
  })

  it("没有重点事件时只发一条", async () => {
    const env: any = makeEnv()
    await saveNotifyConfig(env, { bark: { enabled: true, token: "k" } })
    let count = 0
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        count++
        return new Response(JSON.stringify({ code: 200 }), { status: 200 })
      })
    )
    await notifyRun(env, { at: "x", domain: { results: [{ name: "taken.com", available: false, preDelete: false }] } })
    expect(count).toBe(1)
  })
})
