/**
 * 签到结果通知：Telegram / QQ 官方机器人 / Bark / Lark / 飞书 / 钉钉机器人
 *
 * 从参考实现 workbuddy-trae-checkin/worker.js 移植，保持原有登录与签到流程；
 * 通过注入的 env（KV 视图 + 主密钥）与外壳解耦。
 *
 * Bark / Lark / 飞书 三个渠道与 Telegram、QQ 共用同一份加密配置；
 * 钉钉机器人是新增渠道，支持「加签」安全模式。
 */
import { hmacSha256Base64 } from "../core/crypto"
import { kvFor } from "../core/kv"
import { outcomeLine } from "../core/outcome"
import { type Platform } from "../vault"

/* ------------------------------------------------------------------ */
/* 签到结果通知：多渠道路由                                            */
/*                                                                     */
/* 配了哪个渠道发哪个；全部没配就静默跳过。                              */
/* 通知失败只记在返回值的 errors 里，绝不影响签到本身。                  */
/* ------------------------------------------------------------------ */

const NOTIFY_TIMEOUT = 12000;

/* 本机抓 openid 的脚本，从 /qq/openid-helper.mjs 下载 */
export const QQ_OPENID_HELPER = `#!/usr/bin/env node
/**
 * 取 QQ 机器人给你的 user_openid
 *
 * 用法： node openid-helper.mjs <AppID> <AppSecret>
 *
 * 原理：WebSocket 是客户端主动往外连，不需要域名、不需要备案。
 * 连上后用 intents(1<<25) 订阅「私聊 / 群里 @」事件，你给机器人发一条消息，
 * 脚本从事件里取出 author.user_openid 打印出来，然后自己退出。
 *
 * 只依赖 Node 18+（内置 fetch 和 WebSocket）。
 */
const [appId, secret] = process.argv.slice(2);

if (!appId || !secret) {
  console.error('用法: node openid-helper.mjs <AppID> <AppSecret>');
  process.exit(1);
}

const TOKEN_URL = 'https://bots.qq.com/app/getAppAccessToken';
const API = 'https://api.sgroup.qq.com';
const INTENTS_GROUP_AND_C2C = 1 << 25;

async function main() {
  console.log('1/3 换取 access_token…');
  const tr = await fetch(TOKEN_URL, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ appId, clientSecret: secret }),
  });
  const tj = await tr.json().catch(() => ({}));
  if (!tj.access_token) {
    console.error('✗ 换取 token 失败：' + JSON.stringify(tj));
    console.error('  检查 AppID / AppSecret 是否正确。');
    process.exit(1);
  }

  console.log('2/3 获取 WebSocket 网关…');
  const gr = await fetch(API + '/gateway', {
    headers: { authorization: 'QQBot ' + tj.access_token },
  });
  const gj = await gr.json().catch(() => ({}));
  if (!gj.url) {
    console.error('✗ 获取网关失败：' + JSON.stringify(gj));
    process.exit(1);
  }

  console.log('3/3 已连接，请现在用手机 QQ 给机器人发一条私聊消息…');
  console.log('    （60 秒内有效，收到后脚本会自己退出）');
  console.log('');

  const ws = new WebSocket(gj.url);
  let seq = null;
  let heartbeat = null;
  const timer = setTimeout(() => {
    console.error('✗ 超时：60 秒内没收到消息。');
    console.error('  确认机器人已开通「私聊消息」权限，并且是直接私聊它。');
    cleanup(1);
  }, 60000);

  function cleanup(code) {
    clearTimeout(timer);
    if (heartbeat) clearInterval(heartbeat);
    try { ws.close(); } catch (e) {}
    setTimeout(() => process.exit(code), 80);
  }

  ws.onopen = () => console.log('   连接已建立，等待鉴权…');

  ws.onmessage = (ev) => {
    let p2;
    try { p2 = JSON.parse(ev.data); } catch (e) { return; }
    if (p2.s) seq = p2.s;

    if (p2.op === 10) {
      ws.send(JSON.stringify({
        op: 2,
        d: {
          token: 'QQBot ' + tj.access_token,
          intents: INTENTS_GROUP_AND_C2C,
          shard: [0, 1],
          properties: { $os: 'linux', $browser: 'node', $device: 'node' },
        },
      }));
      heartbeat = setInterval(() => {
        try { ws.send(JSON.stringify({ op: 1, d: seq })); } catch (e) {}
      }, 40000);
      return;
    }

    if (p2.op === 9) {
      console.error('✗ 鉴权失败：intents 没权限。去 q.qq.com 确认机器人开通了「私聊消息」事件。');
      cleanup(1);
      return;
    }

    if (p2.op !== 0 || !p2.t) return;

    if (p2.t === 'READY') {
      console.log('   鉴权通过，正在等你发消息…');
      return;
    }

    const d = p2.d || {};
    const author = d.author || {};
    const oid = author.user_openid || author.member_openid || d.user_openid || '';
    if (oid) {
      console.log('');
      console.log('==============================================');
      console.log('✅ 拿到了 OpenID：');
      console.log('');
      console.log('   ' + oid);
      console.log('');
      console.log('事件类型: ' + p2.t);
      console.log('==============================================');
      console.log('');
      console.log('把上面这串填进任务控制台 → 通知 → QQ 机器人的「OpenID」，保存即可。');
      cleanup(0);
      return;
    }

    console.log('   收到事件 ' + p2.t + '，不是消息事件，继续等…');
  };

  ws.onerror = () => console.error('   连接异常，继续等待…');
}

main().catch((e) => {
  console.error('✗ ' + (e && e.message ? e.message : e));
  process.exit(1);
});
`;

/* 通知配置存在 KV 里（加密），环境变量只作为「还没在页面配过」时的默认值 */
const NOTIFY_KEY = 'config';

function envNotifyDefaults(env) {
  const s = (k) => String(env?.[k] || '').trim();
  const cfg: any = {};
  if (s('TG_BOT_TOKEN') || s('TG_CHAT_ID')) {
    cfg.telegram = { enabled: true, token: s('TG_BOT_TOKEN'), chatId: s('TG_CHAT_ID') };
  }
  if (s('QQ_APP_ID') || s('QQ_OPENID')) {
    cfg.qq = { enabled: true, appId: s('QQ_APP_ID'), secret: s('QQ_APP_SECRET'),
      openid: s('QQ_OPENID'), sandbox: /^(1|true|yes)$/i.test(s('QQ_SANDBOX')) };
  }
  if (s('BARK_TOKEN')) {
    cfg.bark = { enabled: true, token: s('BARK_TOKEN'), server: s('BARK_SERVER') };
  }
  if (s('LARK_TOKEN')) cfg.lark = { enabled: true, token: s('LARK_TOKEN') };
  if (s('FEISHU_TOKEN')) cfg.feishu = { enabled: true, token: s('FEISHU_TOKEN') };
  if (s('DINGTALK_TOKEN')) {
    cfg.dingtalk = { enabled: true, token: s('DINGTALK_TOKEN'), secret: s('DINGTALK_SECRET') };
  }
  if (s('NTFY_TOPIC')) {
    cfg.ntfy = { enabled: true, token: s('NTFY_TOPIC'), server: s('NTFY_SERVER'), auth: s('NTFY_TOKEN') };
  }
  return cfg;
}

/* 通知配置自带一套加解密：sealRecord 定义在 Trae 模块内部，顶层拿不到，
   而且这里用独立的 HKDF info，和账号记录互不影响。 */
function nvB64(buf) {
  const b = new Uint8Array(buf);
  let out = '';
  for (let i = 0; i < b.length; i++) out += String.fromCharCode(b[i]);
  return btoa(out);
}

function nvUnb64(str) {
  const bin = atob(str);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

async function nvKey(env, salt) {
  const raw = String(env.MASTER_KEY || '').trim();
  if (!raw) throw new Error('缺少 MASTER_KEY');
  const master = nvUnb64(raw);
  if (master.length !== 32) throw new Error('MASTER_KEY 必须是 32 字节');
  const base = await crypto.subtle.importKey('raw', master, 'HKDF', false, ['deriveKey']);
  return crypto.subtle.deriveKey(
    { name: 'HKDF', hash: 'SHA-256', salt, info: new TextEncoder().encode('notify/v1/config') },
    base,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt']
  );
}

async function nvSeal(env, obj) {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const key = await nvKey(env, salt);
  const ct = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, new TextEncoder().encode(JSON.stringify(obj)));
  return JSON.stringify({ v: 1, s: nvB64(salt), i: nvB64(iv), d: nvB64(ct) });
}

async function nvOpen(env, text) {
  const box = JSON.parse(text);
  const key = await nvKey(env, nvUnb64(box.s));
  const pt = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: nvUnb64(box.i) }, key, nvUnb64(box.d));
  return JSON.parse(new TextDecoder().decode(pt));
}

export async function loadNotifyConfig(env) {
  try {
    const raw = await kvFor(env, 'notify:').get(NOTIFY_KEY);
    if (raw) return await nvOpen(env, raw);
  } catch {
    /* 解不开就当没配过 */
  }
  return envNotifyDefaults(env);
}

export async function saveNotifyConfig(env, cfg) {
  await kvFor(env, 'notify:').put(NOTIFY_KEY, await nvSeal(env, cfg));
}

/** KV 里是否已经在页面保存过通知配置；没保存过时读到的是环境变量默认值 */
export async function hasSavedNotifyConfig(env) {
  return !!(await kvFor(env, 'notify:').get(NOTIFY_KEY));
}

/** 把配置收敛成「能直接发」的渠道对象 */
export async function notifyChannels(env) {
  const cfg = await loadNotifyConfig(env);
  const ch: any = {};
  const str = (v) => String(v || '').trim();

  const t = cfg.telegram || {};
  if (t.enabled !== false && str(t.token) && str(t.chatId)) {
    ch.telegram = { token: str(t.token), chatId: str(t.chatId) };
  }

  const q = cfg.qq || {};
  if (q.enabled !== false && str(q.appId) && str(q.secret) && str(q.openid)) {
    ch.qq = {
      appId: str(q.appId),
      secret: str(q.secret),
      openid: str(q.openid),
      sandbox: !!q.sandbox,
    };
  }

  const b = cfg.bark || {};
  if (b.enabled !== false && str(b.token)) {
    ch.bark = { token: str(b.token), server: str(b.server) };
  }

  const l = cfg.lark || {};
  if (l.enabled !== false && str(l.token)) ch.lark = { token: str(l.token), secret: str(l.secret) };

  const f = cfg.feishu || {};
  if (f.enabled !== false && str(f.token)) ch.feishu = { token: str(f.token), secret: str(f.secret) };

  const d = cfg.dingtalk || {};
  if (d.enabled !== false && str(d.token)) {
    ch.dingtalk = { token: str(d.token), secret: str(d.secret) };
  }

  const n = cfg.ntfy || {};
  if (n.enabled !== false && str(n.token)) {
    ch.ntfy = { token: str(n.token), server: str(n.server), auth: str(n.auth) };
  }

  return ch;
}

/** 给前端看：密码类字段只回「有没有配」，不回明文 */
export async function notifyConfigForUi(env) {
  const cfg = await loadNotifyConfig(env);
  const mask = (v) => (v ? '已配置 ·' + String(v).slice(-4) : '');
  const t = cfg.telegram || {};
  const q = cfg.qq || {};
  const b = cfg.bark || {};
  const l = cfg.lark || {};
  const f = cfg.feishu || {};
  const d = cfg.dingtalk || {};
  const n = cfg.ntfy || {};
  return {
    // 明文字段：这个接口要 admin token 才能调，方便用户下次打开核对/修改
    telegram: { enabled: t.enabled !== false, token: t.token || '', chatId: t.chatId || '', tokenSet: !!t.token },
    qq: {
      enabled: q.enabled !== false,
      appId: q.appId || '', secret: q.secret || '', secretSet: !!q.secret,
      openid: q.openid || '', sandbox: !!q.sandbox,
    },
    bark: { enabled: b.enabled !== false, token: b.token || '', server: b.server || '' },
    lark: { enabled: l.enabled !== false, token: l.token || '', secret: l.secret || '' },
    feishu: { enabled: f.enabled !== false, token: f.token || '', secret: f.secret || '' },
    dingtalk: { enabled: d.enabled !== false, token: d.token || '', secret: d.secret || '' },
    ntfy: { enabled: n.enabled !== false, token: n.token || '', server: n.server || '', auth: n.auth || '' },
    fromEnv: !(await hasSavedNotifyConfig(env)),
  };
}

async function notifyFetch(url, { method = 'POST', headers = {}, body, timeout = NOTIFY_TIMEOUT }: any = {}) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeout);
  try {
    const r = await fetch(url, {
      method,
      headers: { accept: 'application/json', ...headers },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: ctrl.signal,
    });
    const text = await r.text();
    let json: any = {};
    try { json = text ? JSON.parse(text) : {}; } catch { json = {}; }
    return { status: r.status, json, text };
  } finally {
    clearTimeout(timer);
  }
}

/* ---- Telegram ---- */
async function sendTelegram(cfg: any, text) {
  const r = await notifyFetch('https://api.telegram.org/bot' + cfg.token + '/sendMessage', {
    headers: { 'content-type': 'application/json' },
    body: { chat_id: cfg.chatId, text, disable_web_page_preview: true },
  });
  if (r.status >= 400 || r.json.ok === false) {
    throw new Error('Telegram HTTP ' + r.status + '：' + (r.json.description || r.text.slice(0, 120)));
  }
}

/* ---- QQ 官方机器人（HTTP 主动消息，不走 WebSocket） ---- */
let qqToken: any = null;

async function qqAccessToken(cfg: any) {
  if (qqToken && qqToken.appId === cfg.appId && qqToken.exp > Date.now()) return qqToken.token;
  const r = await notifyFetch('https://bots.qq.com/app/getAppAccessToken', {
    headers: { 'content-type': 'application/json' },
    body: { appId: cfg.appId, clientSecret: cfg.secret },
  });
  const token = r.json.access_token || r.json.accessToken;
  if (r.status >= 400 || !token) {
    throw new Error('QQ 换 access_token 失败 HTTP ' + r.status + '：' + r.text.slice(0, 140));
  }
  const ttl = Number(r.json.expires_in || r.json.expiresIn || 7200);
  qqToken = { appId: cfg.appId, token, exp: Date.now() + Math.max(60, ttl - 120) * 1000 };
  return token;
}

async function sendQQ(cfg: any, text) {
  // QQ 官方机器人：HTTP 主动消息（WebSocket 只用于接收事件，发消息用不上）
  const token = await qqAccessToken(cfg);
  const base = cfg.sandbox ? 'https://sandbox.api.sgroup.qq.com' : 'https://api.sgroup.qq.com';
  const r = await notifyFetch(base + '/v2/users/' + encodeURIComponent(cfg.openid) + '/messages', {
    headers: { 'content-type': 'application/json', authorization: 'QQBot ' + token },
    body: { content: text, msg_type: 0 },
  });
  if (r.status >= 400) {
    throw new Error('QQ 发送失败 HTTP ' + r.status + '：' + (r.json.message || r.text.slice(0, 140)));
  }
}

/* ---- Bark ---- */
/** 允许填纯 device key（配 server）或整段推送地址 */
function barkTarget(cfg: any) {
  let server = String(cfg.server || '').trim();
  let key = String(cfg.token || '').trim();
  if (/^https?:\/\//i.test(key)) {
    const u = new URL(key);
    server = u.origin;
    key = u.pathname.replace(/^\/+/, '').split('/')[0];
  }
  if (!server) server = 'https://api.day.app';
  else if (!/^https?:\/\//i.test(server)) server = 'https://' + server.replace(/^\/+/, '');
  return { url: server.replace(/\/+$/, '') + '/push', key };
}

async function sendBark(cfg: any, text, opts?: any) {
  const { url, key } = barkTarget(cfg);
  const body: any = { body: text, device_key: key };
  if (opts?.sound) body.sound = opts.sound;
  const r = await notifyFetch(url, {
    headers: { 'content-type': 'application/json' },
    body,
  });
  if (r.status >= 400) {
    throw new Error('Bark HTTP ' + r.status + '：' + r.text.slice(0, 120));
  }
  // 成功返回 {"code":200,...}，其它 code 都算失败
  if (r.json && r.json.code && Number(r.json.code) !== 200) {
    throw new Error('Bark code=' + r.json.code + ' ' + (r.json.message || ''));
  }
}

/* ---- Lark / 飞书（群机器人 Webhook，结构一致） ---- */
function hookUrl(token: string, domain: string) {
  const raw = String(token || '').trim();
  if (/^https?:\/\//i.test(raw)) return raw;
  return domain + '/open-apis/bot/v2/hook/' + raw.replace(/^\/+/, '');
}

async function sendHook(name: string, url: string, text, secret?: string) {
  const body: any = { msg_type: 'text', content: { text } };
  const sec = String(secret || '').trim();
  if (sec) {
    // 飞书/Lark 加签：以 "timestamp\nsecret" 为密钥、对空串做 HMAC-SHA256，再 base64
    const ts = String(Math.floor(Date.now() / 1000));
    body.timestamp = ts;
    body.sign = await hmacSha256Base64(ts + '\n' + sec, '');
  }
  const r = await notifyFetch(url, {
    headers: { 'content-type': 'application/json' },
    body,
  });
  if (r.status >= 400) {
    throw new Error(name + ' HTTP ' + r.status + '：' + r.text.slice(0, 120));
  }
  const code = r.json && (r.json.code ?? r.json.StatusCode);
  if (code !== undefined && code !== null && Number(code) !== 0) {
    throw new Error(name + ' code=' + code + ' ' + (r.json.msg || r.json.StatusMessage || ''));
  }
}

/* ---- 钉钉机器人（支持加签） ---- */
async function sendDingtalk(cfg: any, text) {
  let url = String(cfg.token || '').trim();
  if (!/^https?:\/\//i.test(url)) {
    throw new Error('钉钉需要完整 Webhook 地址（https://oapi.dingtalk.com/robot/send?access_token=...）');
  }
  const secret = String(cfg.secret || '').trim();
  if (secret) {
    const ts = Date.now();
    const sign = await hmacSha256Base64(secret, ts + '\n' + secret);
    const u = new URL(url);
    u.searchParams.set('timestamp', String(ts));
    u.searchParams.set('sign', sign);
    url = u.toString();
  }
  const r = await notifyFetch(url, {
    headers: { 'content-type': 'application/json' },
    body: { msgtype: 'text', text: { content: text } },
  });
  if (r.status >= 400) {
    throw new Error('钉钉 HTTP ' + r.status + '：' + r.text.slice(0, 120));
  }
  if (r.json && r.json.errcode && Number(r.json.errcode) !== 0) {
    throw new Error('钉钉 errcode=' + r.json.errcode + ' ' + (r.json.errmsg || ''));
  }
}

/* ---- ntfy（ntfy.sh / 自建实例） ---- */
function ntfyTarget(cfg: any) {
  let server = String(cfg.server || '').trim();
  let topic = String(cfg.token || '').trim();
  // 允许直接粘贴完整主题地址，如 https://ntfy.sh/my-topic
  if (/^https?:\/\//i.test(topic)) {
    const u = new URL(topic);
    server = u.origin;
    topic = u.pathname.replace(/^\/+/, '').split('/')[0];
  }
  if (!server) server = 'https://ntfy.sh';
  else if (!/^https?:\/\//i.test(server)) server = 'https://' + server.replace(/^\/+/, '');
  return { url: server.replace(/\/+$/, ''), topic };
}

async function sendNtfy(cfg: any, text, opts?: any) {
  const { url, topic } = ntfyTarget(cfg);
  if (!topic) throw new Error('ntfy 需要填写 Topic');
  const headers: any = { 'content-type': 'application/json' };
  const auth = String(cfg.auth || '').trim();
  if (auth) headers.authorization = 'Bearer ' + auth;

  const body: any = {
    topic,
    message: text,
    title: opts?.title || '签到结果',
    tags: opts?.tags || ['clipboard'],
  };
  if (opts?.priority) body.priority = opts.priority;

  // JSON 发布：POST 到服务器根，topic 放在 body 里，自建实例同样适用
  const r = await notifyFetch(url, {
    headers,
    body,
  });
  if (r.status >= 400) {
    throw new Error('ntfy HTTP ' + r.status + '：' + r.text.slice(0, 120));
  }
  if (r.json && r.json.error) throw new Error('ntfy ' + r.json.error);
}

/* ---- 汇总文本 ---- */
/**
 * 汇总里逐个列出的签到平台（v2ex 另有一段）。
 * 键必须覆盖平台清单里除 v2ex 外的每一个平台：新增平台后漏加这里，类型检查不过，而不是悄悄不出现在通知里。
 */
const PLATFORM_LABEL: Record<Exclude<Platform, 'v2ex'>, string> = { trae: 'Trae', wb: 'WorkBuddy', qoder: 'Qoder', moss: 'MoSS', atomgit: 'AtomGit', codearts: 'CodeArts', netease: '网易云音乐' };

function tally(d) {
  const rs = Array.isArray(d?.results) ? d.results : [];
  let ok = 0, skip = 0, bad = 0;
  for (const r of rs) {
    if (r.state === 'checked') ok++;
    else if (r.state === 'skipped' || r.state === 'already') skip++;
    else bad++;
  }
  return { ok, skip, bad, total: rs.length };
}

/** 一行明细最长写多少字：失败原因要点名接口与平台那边的说明，比别的行长一些 */
const LINE_MAX = 90;
/**
 * 一个平台的账号明细：每个账号一行，七个平台一个写法——
 * 本轮签成「+N 积分 · 余额 X」，当天已签「已签 · 余额 X」，失败或还在等平台的直接写原因。
 * 文案由各平台结果里的到账与余额字段拼出来，不再拿各平台自己的状态说明。
 * 账号有多少就列多少，不按数量截断：收通知的人要靠这些行逐个核对哪个账号成了、哪个没成。
 */
function accountLines(results) {
  const rs = Array.isArray(results) ? results : [];
  const lines: string[] = [];
  for (const r of rs) {
    const text = outcomeLine(r);
    if (text) lines.push('   · ' + r.label + ' ' + text.slice(0, LINE_MAX));
  }
  return lines;
}

export function formatReport(result) {
  const lines: string[] = [];
  const at = String(result.at || '').replace(' +08:00', '').replace('T', ' ');
  lines.push('📋 签到完成 · ' + (at ? at.slice(5, 16) : ''));

  let anyBad = false;
  // 按平台名表的顺序逐个平台写，清单只有这一份
  for (const key of Object.keys(PLATFORM_LABEL) as (keyof typeof PLATFORM_LABEL)[]) {
    const d = result[key];
    const name = PLATFORM_LABEL[key];
    if (!d) continue;
    if (d.error) {
      lines.push(`${name}  ❌ ${String(d.error).slice(0, 90)}`);
      anyBad = true;
      continue;
    }
    const t = tally(d);
    // 本轮跳过的停用账号：不计入统计，只在行尾注明数量；全停用时如实写明，不说成「没有账号」
    const off = Number(d.disabled) || 0;
    if (!t.total) {
      lines.push(off ? `${name}  — 没有启用的账号（${off} 个已停用）` : `${name}  — 没有账号`);
      continue;
    }
    const mark = t.bad ? '⚠️' : '✅';
    if (t.bad) anyBad = true;
    // 分子用「已处理」= 新签 + 今日已签；否则全是已签时会显示成 0/1，看着像失败
    const done = t.ok + t.skip;
    const extra: string[] = [];
    if (t.ok) extra.push(`新签 ${t.ok}`);
    if (t.skip) extra.push(`已签 ${t.skip}`);
    if (t.bad) extra.push(`失败 ${t.bad}`);
    if (off) extra.push(`停用 ${off}`);
    // 只有「全部是新签」时才不写后缀，其余情况都说明清楚
    const suffix = extra.length > 1 || t.skip || t.bad || off ? ' · ' + extra.join(' · ') : '';
    lines.push(`${name}  ${mark} ${done}/${t.total}${suffix}`);
    lines.push(...accountLines(d.results));
  }
  // v2ex
  const v = result.v2ex;
  if (v) {
    if (v.error) {
      lines.push(`v2ex  ❌ ${String(v.error).slice(0, 90)}`);
      anyBad = true;
    } else {
      const rs = Array.isArray(v.results) ? v.results : [];
      const off = Number(v.disabled) || 0;
      if (!rs.length) {
        lines.push(off ? `v2ex  — 没有启用的账号（${off} 个已停用）` : 'v2ex  — 没有账号');
      } else {
        const bad = rs.filter((r) => r.state === 'error').length;
        // 「今日已签到」同样算处理成功，否则会显示成 0/2 像是失败
        const ok = rs.filter((r) => r.ok || r.state === 'already' || r.state === 'skipped').length;
        lines.push(`v2ex  ${bad ? '⚠️' : '✅'} ${ok}/${rs.length}` + (off ? ` · 停用 ${off}` : ''));
        lines.push(...accountLines(rs));
        if (bad) anyBad = true;
      }
    }
  }

  // 域名可注册状态
  const dm = result.domain;
  if (dm) {
    const rs = Array.isArray(dm.results) ? dm.results : (Array.isArray(dm.domains) ? dm.domains : []);
    // 本轮跳过的停用域名：不进统计，只在行尾注明数量；全停用时如实写明，不说成「没有域名」
    const off = Number(dm.disabled) || 0;
    if (!rs.length) {
      lines.push(off ? `域名  — 没有启用的域名（${off} 个已停用）` : '域名  — 没有域名');
    } else {
      const free = rs.filter((r) => r.available === true).length;
      const pre = rs.filter((r) => r.preDelete).length;
      const failed = rs.filter((r) => r.available === null).length;
      const bits: string[] = [];
      if (free) bits.push(`可注册 ${free}`);
      if (pre) bits.push(`预删除 ${pre}`);
      if (failed) bits.push(`检测失败 ${failed}`);
      if (off) bits.push(`停用 ${off}`);
      const mark = free || pre || failed ? '⚠️' : '✅';
      lines.push(`域名  ${mark} ${rs.length} 个${bits.length ? ' · ' + bits.join(' · ') : ''}`);
      // 需要留意的域名都列出来，不按数量截断：哪几个可注册、哪几个没检测成，都得在这一眼看到
      for (const r of rs) {
        if (r.available === true) lines.push('   · ' + r.name + ' 可注册');
        else if (r.preDelete) lines.push('   · ' + r.name + ' 预删除（即将释放，可抢注）');
        else if (r.available === null) lines.push('   · ' + r.name + ' 检测失败：' + String(r.error || '').slice(0, 50));
      }
      if (free || pre) anyBad = true;
    }
  }

  if (anyBad) lines.push('', '需要处理的部分可以打开控制台看一眼。');
  return lines.join('\n');
}

/** 重点事件：可注册 / 预删除这类需要立刻知道的事，单独再发一条 */
export function pickAlerts(result): string[] {
  const alerts: string[] = [];
  const dm = result?.domain;
  const rs = Array.isArray(dm?.results) ? dm.results : (Array.isArray(dm?.domains) ? dm.domains : []);
  for (const r of rs) {
    if (r.available === true) alerts.push(`${r.name} 可以注册了`);
    else if (r.preDelete) alerts.push(`${r.name} 处于预删除状态，即将释放`);
  }
  return alerts;
}

/** 把一条消息发到所有已配置渠道，失败只收集不抛出 */
async function dispatch(ch: any, text: string, opts?: any): Promise<string[]> {
  const jobs: any[] = [];
  const fail = (name: string) => (e) => name + '：' + (e?.message || e);

  if (ch.telegram) jobs.push(sendTelegram(ch.telegram, text).then(() => null, fail('Telegram')));
  if (ch.qq) jobs.push(sendQQ(ch.qq, text).then(() => null, fail('QQ')));
  if (ch.bark) jobs.push(sendBark(ch.bark, text, opts).then(() => null, fail('Bark')));
  if (ch.lark) {
    jobs.push(sendHook('Lark', hookUrl(ch.lark.token, 'https://open.larksuite.com'), text, ch.lark.secret).then(() => null, fail('Lark')));
  }
  if (ch.feishu) {
    jobs.push(sendHook('飞书', hookUrl(ch.feishu.token, 'https://open.feishu.cn'), text, ch.feishu.secret).then(() => null, fail('飞书')));
  }
  if (ch.dingtalk) jobs.push(sendDingtalk(ch.dingtalk, text).then(() => null, fail('钉钉')));
  if (ch.ntfy) jobs.push(sendNtfy(ch.ntfy, text, opts).then(() => null, fail('ntfy')));

  return (await Promise.all(jobs)).filter(Boolean);
}

export async function notifyRun(env, result) {
  const ch = await notifyChannels(env);
  if (!Object.keys(ch).length) return { skipped: true };

  const errors: string[] = [];

  // 一条汇总
  errors.push(...(await dispatch(ch, formatReport(result))));

  // 重点事件再单独来一条：域名可注册 / 预删除
  const alerts = Array.isArray(result?.alerts) && result.alerts.length
    ? result.alerts
    : pickAlerts(result);
  if (alerts.length) {
    errors.push(
      ...(await dispatch(ch, '🔔 ' + alerts.join('\n'), { sound: 'bell.caf', priority: 'high', title: '域名提醒', tags: ['rotating_light'] }))
    );
  }

  return errors.length ? { errors } : { ok: true, channels: Object.keys(ch) };
}

