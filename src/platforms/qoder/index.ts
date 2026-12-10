/**
 * Qoder 平台：国内版设备授权 / 令牌续期 / 活动领取
 *
 * 从参考实现 workbuddy-trae-checkin/worker.js 移植，保持原有登录与签到流程；
 * 通过注入的 env（KV 视图 + 主密钥）与外壳解耦。
 */
import { REGION, EP, CLIENT_TYPE, UA, LOGIN_TTL, COOLDOWN_MIN, CLIENT_VERSION, MACHINE_OS, MACHINE_HOSTNAME } from "./constants"
import { findByUserId, isDisabled, overlayAccount } from "../../vault"

const Qoder = (() => {
/** 只做国内版；老记录里残留的 region 字段一律忽略 */
const regionOf = (_region?: any) => REGION;

/* ------------------------------------------------------------------ */
/* 编码工具                                                            */
/* ------------------------------------------------------------------ */

const enc = new TextEncoder();
const dec = new TextDecoder();

function b64encode(buf) {
  const b = new Uint8Array(buf);
  let s = '';
  for (let i = 0; i < b.length; i++) s += String.fromCharCode(b[i]);
  return btoa(s);
}

function b64decode(str) {
  const bin = atob(String(str));
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

function b64urlEncode(buf) {
  return b64encode(buf).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function b64urlDecode(str) {
  const s = String(str).replace(/-/g, '+').replace(/_/g, '/');
  return b64decode(s + '='.repeat((4 - (s.length % 4)) % 4));
}

function randomId(bytes = 12) {
  return b64urlEncode(crypto.getRandomValues(new Uint8Array(bytes)));
}

function randomHex(bytes = 16) {
  const b = crypto.getRandomValues(new Uint8Array(bytes));
  let s = '';
  for (let i = 0; i < b.length; i++) s += b[i].toString(16).padStart(2, '0');
  return s;
}

function timingSafeEqual(a, b) {
  const x = enc.encode(String(a ?? ''));
  const y = enc.encode(String(b ?? ''));
  if (x.length !== y.length) return false;
  let diff = 0;
  for (let i = 0; i < x.length; i++) diff |= x[i] ^ y[i];
  return diff === 0;
}

/* 令牌若是 JWT，载荷里可能带昵称；只当备注用，不校验签名 */
function jwtClaims(tok) {
  const parts = String(tok || '').split('.');
  if (parts.length < 3) return {};
  try {
    return JSON.parse(dec.decode(b64urlDecode(parts[1]))) || {};
  } catch {
    return {};
  }
}

/* ------------------------------------------------------------------ */
/* 加密：AES-256-GCM + 每条记录随机 salt，密钥由主密钥 HKDF 派生        */
/* ------------------------------------------------------------------ */

async function deriveKey(env, salt) {
  const raw = env.QODER_MASTER_KEY;
  if (!raw) throw new Error('缺少 MASTER_KEY');

  let master;
  try {
    master = b64decode(raw.trim());
  } catch {
    throw new Error('MASTER_KEY 不是合法 base64');
  }
  if (master.length !== 32) throw new Error('MASTER_KEY 必须是 32 字节（base64 后 44 字符）');

  const base = await crypto.subtle.importKey('raw', master, 'HKDF', false, ['deriveKey']);
  return crypto.subtle.deriveKey(
    { name: 'HKDF', hash: 'SHA-256', salt, info: enc.encode('qoder-signin/v1/account') },
    base,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt']
  );
}

async function sealRecord(env, obj) {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const key = await deriveKey(env, salt);
  const ct = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, enc.encode(JSON.stringify(obj)));
  return JSON.stringify({ v: 1, s: b64encode(salt), i: b64encode(iv), d: b64encode(ct) });
}

async function openRecord(env, text) {
  const box = JSON.parse(text);
  if (box.v !== 1) throw new Error('不认识的记录版本');
  const key = await deriveKey(env, b64decode(box.s));
  const pt = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: b64decode(box.i) }, key, b64decode(box.d));
  return JSON.parse(dec.decode(pt));
}

/* ------------------------------------------------------------------ */
/* KV 读写                                                             */
/* ------------------------------------------------------------------ */

const acctKey = (id) => `acct:${id}`;
const INDEX_KEY = 'index:accounts';
const loginKey = (nonce) => `login:${nonce}`;

async function listAccounts(env) {
  const raw = await env.QODER_KV.get(INDEX_KEY);
  return raw ? JSON.parse(raw) : [];
}

async function saveIndex(env, list) {
  await env.QODER_KV.put(INDEX_KEY, JSON.stringify(list));
}

async function getAccount(env, id) {
  const raw = await env.QODER_KV.get(acctKey(id));
  if (!raw) return null;
  return openRecord(env, raw);
}

async function putAccount(env, acct) {
  await env.QODER_KV.put(acctKey(acct.id), await sealRecord(env, acct));
}

const bjDay = (ms = Date.now()) => new Date(ms + 8 * 3600e3).toISOString().slice(0, 10);

/* ------------------------------------------------------------------ */
/* 与 Qoder 服务端交互                                                  */
/* ------------------------------------------------------------------ */

async function qoderFetch(region, path, { method = 'GET', headers = {}, body, timeout = 20000 }: any = {}) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeout);
  try {
    const res = await fetch(region.api + path, {
      method,
      headers: {
        accept: 'application/json',
        'accept-language': region.lang,
        'user-agent': UA,
        ...headers,
      },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: ctrl.signal,
    });
    const text = await res.text();
    let json: any = {};
    try {
      json = text ? JSON.parse(text) : {};
    } catch {
      json = {};
    }
    return { status: res.status, json, text };
  } finally {
    clearTimeout(timer);
  }
}

/** 拿到令牌后的请求头 */
function authHeaders(at, region, extra) {
  const h = {
    authorization: 'Bearer ' + at,
    'cosy-clienttype': CLIENT_TYPE,
    'user-agent': UA,
    accept: 'application/json',
    'accept-language': region.lang,
  };
  return extra ? Object.assign(h, extra) : h;
}

/* 客户端伪装：活动列表会按「请求来自哪个客户端版本 / 哪台设备」决定下发哪些活动。
   缺设备身份时服务端会静默退化成只给营销卡（VIEW_DETAILS），拿不到「每天领 credits」那条。 */
// 客户端自报的版本号。服务端会按它决定下发哪些活动——版本太旧时只推营销活动、不给每日签到。
// 实测客户端 0.4.8 能看到「每天领 100 Credits」，而 0.2.5 拿不到，所以这里跟客户端保持一致。

/**
 * 「设备通行证」= 本机 UMID 组件输出的三件套。
 *
 * 这三者必须**互相配对**：给 token 配一个别的 type，服务端会当成伪造，退化成只发营销卡。
 * 实测对照（同一个真实账号）：
 *   token + 真实 code/type → 2 条（含 CLAIM_BENEFIT/CLAIMABLE）
 *   token + type="3"       → 1 条（只有营销卡）
 *   只给 token、不给 code/type → 1 条
 * 所以三个必须齐全，缺一个就整套不发——发半套不但没用，还会让人误以为已配置。
 */
async function riskHeaders(acct, env, overrides?: any) {
  const h = {
    'cosy-version': (overrides && overrides.version) || CLIENT_VERSION,
    'cosy-machineos': MACHINE_OS,
    'cosy-machinehostname': MACHINE_HOSTNAME,
  };
  const mid = String(acct?.machineId || '').trim();
  if (mid) h['cosy-machineid'] = mid;
  return h;
}

async function sha256b64url(str) {
  const d = await crypto.subtle.digest('SHA-256', enc.encode(str));
  return b64urlEncode(new Uint8Array(d));
}

/**
 * 设备授权：生成 PKCE 校验串与随机 nonce，返回官网授权页地址。
 * 这一页必须由用户自己确认，Worker 只负责轮询拿令牌，不需要任何回调地址。
 */
async function handleLoginStart(request, env) {
  const body = await readBody(request);
  const region = REGION;

  const verifier = randomId(32);
  const challenge = await sha256b64url(verifier);
  const nonce = randomHex(16);
  const machineId = crypto.randomUUID();

  // 参数顺序照抄官网：client_id 在前、redirect_uri 在后，少一个服务端会拒绝
  const pairs = [
    ['challenge', challenge],
    ['challenge_method', 'S256'],
  ];
  if (region.clientId) pairs.push(['client_id', region.clientId]);
  pairs.push(['machine_id', machineId], ['nonce', nonce]);
  if (region.redirectUri) pairs.push(['redirect_uri', region.redirectUri]);

  const authUrl = region.web + EP.devicePage + '?' + pairs
    .map(([k, v]) => k + '=' + encodeURIComponent(v))
    .join('&');

  await env.QODER_KV.put(
    loginKey(nonce),
    await sealRecord(env, { verifier, machineId, region: region.key, at: Date.now() }),
    { expirationTtl: LOGIN_TTL }
  );
  return json({ ok: true, nonce, region: region.key, regionName: region.name, authUrl });
}

/** 轮询授权结果：202 / 404 表示还没确认，拿到 token 就落库 */
async function handleLoginPoll(request, env) {
  const url = new URL(request.url);
  const nonce = String(url.searchParams.get('nonce') ?? '').trim();
  if (!nonce) return json({ error: '缺少 nonce' }, 400);

  const raw = await env.QODER_KV.get(loginKey(nonce));
  if (!raw) return json({ error: '授权会话已过期，请重新点「添加账号」' }, 400);

  let sess: any;
  try {
    sess = await openRecord(env, raw);
  } catch {
    return json({ error: '授权会话损坏，请重新点「添加账号」' }, 400);
  }

  const region = regionOf(sess.region);

  const q =
    '?nonce=' +
    encodeURIComponent(nonce) +
    '&verifier=' +
    encodeURIComponent(sess.verifier) +
    '&challenge_method=S256';
  const r = await qoderFetch(region, EP.poll + q, {
    headers: { 'Cosy-Version': '1.0.1', 'Cosy-ClientType': '5', 'user-agent': 'qoder-local-proxy' },
  });

  if (r.status === 202 || r.status === 404) return json({ status: 'pending' });
  if (r.status >= 400) {
    const msg = r.json.errorMessage || r.json.message || r.json.msg || '';
    return json({ error: '授权轮询失败（HTTP ' + r.status + '）' + msg }, 502);
  }

  const data = r.json && typeof r.json.data === 'object' && r.json.data ? r.json.data : r.json;
  const token = String(data.token || data.access_token || data.device_token || '').trim();
  if (!token) {
    const code = r.json?.code;
    if (code != null && code !== 0 && code !== '0') {
      const msg = r.json.errorMessage || r.json.msg || r.json.message || '';
      return json({ error: '授权失败（code=' + code + '）' + msg }, 502);
    }
    return json({ status: 'pending' });
  }

  const { acct, updated } = await persistAccount(env, {
    accessToken: token,
    refreshToken: String(data.refresh_token || data.refreshToken || '').trim(),
    userId: String(data.user_id || data.userId || '').trim(),
    email: String(data.email || data.user_email || '').trim(),
    machineId: sess.machineId,
    region: region.key,
  });
  await env.QODER_KV.delete(loginKey(nonce));
  return json({ status: 'ok', id: acct.id, label: acct.label, region: region.key, updated });
}

/** 令牌载荷里的用户标识：授权响应没给 user_id 时的兜底，只认这几个明确的键 */
function pickUserId(claims) {
  if (!claims || typeof claims !== 'object') return '';
  for (const k of ['user_id', 'userId', 'uid']) {
    const s = String(claims[k] ?? '').trim();
    if (s && s.length <= 64 && /^[A-Za-z0-9_-]+$/.test(s)) return s;
  }
  return '';
}

/** 判重要用的账号存取：解不开的记录按不存在处理，与共享 vault 一致 */
const accountLookup = (env) => ({
  list: () => listAccounts(env),
  get: async (id) => {
    try {
      return await getAccount(env, id);
    } catch {
      return null;
    }
  },
});

/**
 * 把一条令牌落成账号记录（加密存 KV + 更新索引）。
 * 上游账号 id 与已有账号相同时，令牌与设备身份落回原来那条记录：备注、启用状态与运行记录都保留。
 * 返回落库后的账号，以及这一次是不是覆盖。
 */
async function persistAccount(env, { accessToken, refreshToken, userId, email, machineId, via, region }: any) {
  const reg = REGION;
  const claims = jwtClaims(accessToken);
  // 上游账号标识：授权响应里的 user_id，没有时从令牌载荷里取；都拿不到就不判重
  const uid = String(userId || pickUserId(claims) || '').trim();

  const existing = uid ? await findByUserId(accountLookup(env), uid) : null;
  if (existing) {
    // 令牌与设备身份整体换成这次授权的，不从旧记录继承任何设备身份
    const acct = overlayAccount(
      existing,
      {
        accessToken: String(accessToken || ''),
        refreshToken: String(refreshToken || ''),
        userId: uid,
        machineId: String(machineId || ''),
        region: reg.key,
        via: String(via || ''),
      },
      '',
    );
    await putAccount(env, acct);
    return { acct, updated: true };
  }

  const id = randomId(9);
  const fallback = (reg.key === 'global' ? 'Qoder-Intl-' : 'Qoder-') + (uid ? uid.slice(-4) : id.slice(0, 4));
  const name =
    String(claims.nickname || claims.name || claims.email || email || '').trim().slice(0, 40) || fallback;

  const acct = {
    id,
    label: name,
    region: reg.key,
    accessToken: String(accessToken || ''),
    refreshToken: String(refreshToken || ''),
    userId: uid,
    machineId: String(machineId || ''),
    createdAt: Date.now(),
    lastState: 'new',
    lastMsg: '授权完成，尚未运行',
    totalCredit: 0,
    totalSigned: 0,
    cooldownUntil: 0,
    via: String(via || ''),
  };

  // 绝不从环境变量或任何别处继承设备身份——否则删掉账号重新添加时会莫名其妙地变成「已绑定」，
  // 你也没法确认这个账号到底有没有真的绑过。
  await putAccount(env, acct);

  const list = await listAccounts(env);
  list.push({ id, label: acct.label, createdAt: acct.createdAt });
  await saveIndex(env, list);
  return { acct, updated: false };
}

/** refreshToken 会轮换，换到的新令牌必须立刻回写 */
async function refreshAccount(acct) {
  const rt = String(acct.refreshToken || '').trim();
  if (!rt) {
    const e: any = new Error('账号缺少 refreshToken，无法续期，请删掉后重新添加');
    e.fatal = true;
    throw e;
  }
  const region = regionOf(acct.region);
  const r = await qoderFetch(region, EP.refresh, {
    method: 'POST',
    headers: { 'user-agent': 'qoder-local-proxy', 'content-type': 'application/json' },
    body: { refresh_token: rt },
  });
  if (r.status === 401 || r.status === 403) {
    const e: any = new Error('refreshToken 已失效，请删掉后重新添加');
    e.fatal = true;
    throw e;
  }
  if (r.status >= 400) throw new Error('令牌续期失败（HTTP ' + r.status + '）');

  const d = r.json && typeof r.json.data === 'object' && r.json.data ? r.json.data : r.json;
  const token = String(d.device_token || d.deviceToken || d.token || d.access_token || '').trim();
  if (!token) throw new Error('续期响应里没有新的 access token');

  acct.accessToken = token;
  const nr = String(d.refresh_token || d.refreshToken || '').trim();
  if (nr) acct.refreshToken = nr;
  acct.tokenRefreshedAt = Date.now();
  return token;
}

async function fetchCampaigns(at, acct, env, { risk = true, force = true, version }: any = {}) {
  const region = regionOf(acct.region);
  const url = EP.campaigns + (force ? '?forceRefresh=true' : '');
  // 三件套齐全才发；拿不到就退回「普通请求」——服务端此时只会给营销卡
  const extra = risk ? await riskHeaders(acct, env, { version }) : null;
  return qoderFetch(region, url, { headers: authHeaders(at, region, extra) });
}

async function claimCampaign(at, campaignId, acct, env) {
  const region = regionOf(acct.region);
  const headers = Object.assign(
    { 'content-type': 'application/json', origin: region.api },
    await riskHeaders(acct, env)
  );
  return qoderFetch(region, EP.campaigns + '/' + encodeURIComponent(campaignId) + '/claim', {
    method: 'POST',
    headers: authHeaders(at, region, headers),
    body: {},
  });
}

/** 活动列表有的版本包在 data 里，有的直接在顶层 */
function campaignRows(payload) {
  const rows = payload?.campaigns ?? payload?.data?.campaigns;
  return Array.isArray(rows) ? rows : [];
}

/**
 * 活动的「可领状态」在不同版本里枚举值不完全一样，别只认一个 CLAIMABLE。
 * 国内版常见 CLAIM_BENEFIT / CLAIMABLE，也见过 VIEW_DETAILS / CLAIMED。
 */
const isClaimable = (s) => /^(CLAIMABLE|UNCLAIMED|UN_CLAIMED|AVAILABLE|PENDING_CLAIM)$/i.test(String(s || ''));
const isClaimedStatus = (s) => /^(CLAIMED|ALREADY_CLAIMED|RECEIVED|GRANTED|DONE)$/i.test(String(s || ''));

/**
 * 领取优先级：先领明确的「权益下发」，再领「查看详情」类任务，最后才是其它类型。
 * 类型不认识也照样尝试：服务端的枚举会变，硬编码白名单反而容易漏。
 */
const ACTION_PRIORITY = ['CLAIM_BENEFIT', 'VIEW_DETAILS', 'DAILY_CHECKIN', 'SIGN_IN'];
const actionRank = (t) => {
  const i = ACTION_PRIORITY.indexOf(String(t || ''));
  return i < 0 ? ACTION_PRIORITY.length : i;
};

/** 一行活动压成一句话，用于诊断 */
function describeRow(row) {
  const type = String(row?.actionType ?? '空');
  const st = String(row?.claimStatus ?? '空');
  const title = String(row?.title || row?.name || row?.campaignName || row?.displayName || '').trim();
  const amt = Number(
    row?.benefit?.amount ?? row?.reward?.amount ?? row?.credits ?? row?.creditAmount ?? 0
  ) || 0;
  return type + ' / ' + st + (title ? '「' + title.slice(0, 12) + '」' : '') + (amt ? ' +' + amt : '');
}

/**
 * 把「为什么没领到」说清楚：一共几条、都是些什么活动。
 * 出问题时用户看到的就是这句话，不用去翻日志。
 */
function digestCampaigns(payload) {
  const rows = campaignRows(payload);
  if (!rows.length) {
    const keys = payload && typeof payload === 'object' ? Object.keys(payload).slice(0, 6).join('/') : '非对象';
    const dataKeys = payload?.data && typeof payload.data === 'object'
      ? Object.keys(payload.data).slice(0, 6).join('/')
      : '';
    return '返回 0 条活动，顶层字段 ' + (keys || '空') + (dataKeys ? '，data 字段 ' + dataKeys : '');
  }
  const parts: any[] = [];
  for (const row of rows) {
    const k = describeRow(row);
    if (!parts.includes(k)) parts.push(k);
  }
  const text = '返回 ' + rows.length + ' 条：' + parts.slice(0, 4).join('，');
  return text.length > 150 ? text.slice(0, 148) + '…' : text;
}

/** 北京时间的小时数 */
const bjHour = (ms = Date.now()) => new Date(ms + 8 * 3600e3).getUTCHours();

/* ------------------------------------------------------------------ */
/* 单个账号的完整签到流程                                               */
/* ------------------------------------------------------------------ */

async function signinOne(env, acct, { force = false } = {}) {
  const now = Date.now();
  const today = bjDay(now);

  // 只有「我们真的领到了」才允许当天跳过后续轮次；
  // already（活动本来就是 CLAIMED）不算，因为官方可能在 10:00 后才补发新活动，得让它再查一次。
  if (!force && acct.lastOkDate === today && acct.lastState === 'checked') {
    return { id: acct.id, label: acct.label, state: 'skipped', msg: '今日已完成' };
  }
  if (!force && Number(acct.cooldownUntil || 0) > now) {
    return { id: acct.id, label: acct.label, state: 'skipped', msg: '限流冷却中' };
  }

  let at = String(acct.accessToken || '');
  let list;
  try {
    if (!at) at = await refreshAccount(acct);
    list = await fetchCampaigns(at, acct, env);
    if ((list.status === 401 || list.status === 403) && acct.refreshToken) {
      at = await refreshAccount(acct);
      list = await fetchCampaigns(at, acct, env);
    }
  } catch (e: any) {
    acct.lastState = e.fatal ? 'token_dead' : 'error';
    acct.lastMsg = e.message;
    acct.lastRun = now;
    await putAccount(env, acct);
    return { id: acct.id, label: acct.label, state: acct.lastState, msg: e.message };
  }

  // 用局部变量判断这次的结果，别沿用上一次运行留下的 lastState
  let failed = '';
  if (list.status === 429) {
    acct.cooldownUntil = now + COOLDOWN_MIN * 60000;
    failed = 'error';
    acct.lastMsg = '请求过于频繁（HTTP 429），' + COOLDOWN_MIN + ' 分钟后重试';
  } else if (list.status === 401 || list.status === 403) {
    failed = 'token_dead';
    acct.lastMsg = '凭证已失效，请删掉这个账号重新添加';
  } else if (list.status !== 200) {
    failed = 'error';
    acct.lastMsg = '活动列表返回 HTTP ' + list.status;
  }

  if (failed) {
    acct.lastState = failed;
    acct.lastRun = now;
    await putAccount(env, acct);
    return { id: acct.id, label: acct.label, state: failed, msg: acct.lastMsg };
  }

  const rows = campaignRows(list.json);
  // 不按 actionType 硬过滤：只认 CLAIM_BENEFIT 会把其它类型整排跳过，连「已领」都判不出来。
  const claimed = rows.some((row) => row && isClaimedStatus(row.claimStatus));
  const target = rows
    .filter((row) => row && isClaimable(row.claimStatus))
    .sort((a, b) => actionRank(a.actionType) - actionRank(b.actionType))[0] || null;

  acct.lastRun = now;

  if (!target) {
    const digest = digestCampaigns(list.json);
    // 绝不把营销卡的 CLAIMED 当成「今天已签」，否则会显示已签、实际一个 credits 都没拿到。
    const hasBenefitRow = rows.some((row) => /CLAIM_BENEFIT/i.test(String(row?.actionType || '')));

    if (claimed) {
      // 「营销卡已领」不等于「签到领到了」。列表里连 CLAIM_BENEFIT 都没有时不能写成已签，
      // 否则顶栏显示「今日已签」，实际一分没到。
      if (hasBenefitRow) {
        acct.lastState = 'already';
        acct.lastOkDate = today;
        acct.lastMsg = '今日已领取（活动状态已是 CLAIMED）';
      } else {
        acct.lastState = 'wait';
        acct.lastMsg = '今日没有签到活动，只有营销活动 · ' + digest;
      }
    } else {
      // 接口给了数据但没有可领项
      acct.lastState = 'wait';
      acct.lastMsg = '没有可领取的活动 · ' + digest;
    }
    await putAccount(env, acct);
    return { id: acct.id, label: acct.label, state: acct.lastState, msg: acct.lastMsg };
  }

  const campaignId = String(target.campaignId || target.campaignKey || target.key || target.id || '').trim();
  if (!campaignId) {
    acct.lastState = 'error';
    acct.lastMsg = '活动数据里没有 campaignId，无法领取';
    await putAccount(env, acct);
    return { id: acct.id, label: acct.label, state: acct.lastState, msg: acct.lastMsg };
  }

  let claim;
  try {
    claim = await claimCampaign(at, campaignId, acct, env);
  } catch (e: any) {
    acct.lastState = 'error';
    acct.lastMsg = '领取请求异常：' + e.message;
    await putAccount(env, acct);
    return { id: acct.id, label: acct.label, state: acct.lastState, msg: acct.lastMsg };
  }

  const body = claim.json || {};
  const already = claim.status === 409 || body.result === 'ALREADY_CLAIMED' || body.replayed === true;

  if (already) {
    acct.lastState = 'already';
    acct.lastOkDate = today;
    acct.lastMsg = '今日已领取';
  } else if (claim.status === 200 || claim.status === 201) {
    const pick = (o) => (o && typeof o === 'object' ? o : {});
    const b1 = pick(body.benefit).amount ?? pick(body.reward).amount ?? body.credits ?? body.creditAmount;
    const b2 = pick(target.benefit).amount ?? pick(target.reward).amount ?? target.credits ?? target.creditAmount;
    const amount = Number(b1 ?? b2 ?? 0) || 0;
    const typeTag = String(target.actionType || '') !== 'CLAIM_BENEFIT'
      ? '（' + String(target.actionType || '未知类型') + '）'
      : '';
    if (body.status && body.status !== 'CLAIMED') {
      acct.lastState = 'pending';
      acct.lastMsg = '提交成功但上游未确认（状态 ' + body.status + '）';
    } else {
      acct.lastState = 'checked';
      acct.lastOkDate = today;
      acct.lastCredit = amount;
      acct.totalCredit = Number(acct.totalCredit || 0) + amount;
      acct.totalSigned = Number(acct.totalSigned || 0) + 1;
      acct.lastMsg = '领取成功 +' + amount + ' credits' + typeTag;
    }
  } else if (claim.status === 429) {
    acct.lastState = 'error';
    acct.cooldownUntil = now + COOLDOWN_MIN * 60000;
    acct.lastMsg = '领取被限流（HTTP 429），稍后重试';
  } else if (claim.status === 401 || claim.status === 403) {
    acct.lastState = 'token_dead';
    acct.lastMsg = '领取失败，凭证已失效，请重新添加账号';
  } else {
    acct.lastState = 'error';
    const why = [body.message, body.errorMessage, body.msg, body.result, body.code]
      .find((x) => typeof x === 'string' && x.trim()) || '';
    acct.lastMsg = '领取失败（HTTP ' + claim.status + '）' + why;
  }

  await putAccount(env, acct);
  // 通知用：本轮领取到的积分数（今天早已领过时没有）；平台不返回余额
  return {
    id: acct.id,
    label: acct.label,
    state: acct.lastState,
    msg: acct.lastMsg,
    credit: acct.lastState === 'checked' ? acct.lastCredit ?? null : null,
  };
}

/* ------------------------------------------------------------------ */
/* 路由处理                                                            */
/* ------------------------------------------------------------------ */

async function handleList(request, env) {
  const list = await listAccounts(env);
  const out: any[] = [];
  const now = Date.now();
  const today = bjDay(now);

  for (const meta of list) {
    const a = await getAccount(env, meta.id);
    if (!a) continue;
    out.push({
      id: a.id,
      label: a.label,
      region: regionOf(a.region).key,
      regionName: regionOf(a.region).name,
      lastState: a.lastState,
      lastMsg: a.lastMsg,
      lastRun: a.lastRun ? new Date(a.lastRun + 8 * 3600e3).toISOString().replace('Z', ' +08:00') : null,
      lastOkDate: a.lastOkDate ?? null,
      lastCredit: a.lastCredit ?? null,
      totalCredit: a.totalCredit ?? 0,
      totalSigned: a.totalSigned ?? 0,
      cooldownUntil: Number(a.cooldownUntil || 0) > now ? a.cooldownUntil : 0,
      today,
      signedToday: a.lastOkDate === today,
      ranToday: a.lastRun ? bjDay(a.lastRun) === today : false,
      via: a.via || '',
      enabled: !isDisabled(a),
      // 令牌永不下发
    });
  }
  return json({
    count: out.length,
    today,
    accounts: out,
  });
}

async function handleRun(request, env, force) {
  const only = String(new URL(request.url).searchParams.get('id') ?? '').trim();
  const list = await listAccounts(env);
  const results: any[] = [];
  // 停用的账号本轮不跑，结果里也不出现：定时、外部调度与手动运行一视同仁，强制模式也不例外
  let disabled = 0;
  for (const meta of list) {
    if (only && meta.id !== only) continue;
    const a = await getAccount(env, meta.id);
    if (!a) continue;
    if (isDisabled(a)) { disabled++; continue; }
    try {
      results.push(await signinOne(env, a, { force }));
    } catch (e: any) {
      results.push({ id: a.id, label: a.label, state: 'error', msg: e.message });
    }
  }
  return json({
    at: new Date(Date.now() + 8 * 3600e3).toISOString().replace('Z', ' +08:00'),
    count: results.length,
    results,
    disabled,
  });
}

async function handleRemove(request, env) {
  const body = await readBody(request);
  const id = String(body.id ?? '').trim();
  if (!id) return json({ error: '缺少 id' }, 400);
  await env.QODER_KV.delete(acctKey(id));
  const list = (await listAccounts(env)).filter((x) => x.id !== id);
  await saveIndex(env, list);
  return json({ ok: true, removed: id });
}

async function handleRename(request, env) {
  const body = await readBody(request);
  const id = String(body.id ?? '').trim();
  const label = String(body.label ?? '').trim().slice(0, 40);
  if (!id) return json({ error: '缺少 id' }, 400);
  if (!label) return json({ error: '备注不能为空' }, 400);

  const acct = await getAccount(env, id);
  if (!acct) return json({ error: '账号不存在' }, 404);
  acct.label = label;
  await putAccount(env, acct);

  const list = await listAccounts(env);
  await saveIndex(env, list.map((x) => (x.id === id ? { ...x, label } : x)));
  return json({ ok: true, id, label });
}

/**
 * 诊断：把某个账号此刻从活动接口拿到的原始返回吐出来，方便看「为什么没领到」。
 * 不返回任何令牌；不带 id 时取第一个账号。
 */
async function handleInspect(request, env) {
  const url = new URL(request.url);
  const id = String(url.searchParams.get('id') ?? '').trim();

  let acct = id ? await getAccount(env, id) : null;
  if (!acct && !id) {
    // 不带 id 时取第一个启用中的账号：停用的账号系统不去碰它
    for (const meta of await listAccounts(env)) {
      const a = await getAccount(env, meta.id);
      if (a && !isDisabled(a)) { acct = a; break; }
    }
  }
  // 诊断要带着账号的凭据去请求平台，停用期间不发任何请求
  if (acct && isDisabled(acct)) return json({ error: '账号已停用：先启用再诊断' }, 400);
  if (!acct) return json({ error: '没有可诊断的账号' }, 404);

  const region = regionOf(acct.region);
  let at = String(acct.accessToken || '');
  let r;
  try {
    if (!at) at = await refreshAccount(acct);
    r = await fetchCampaigns(at, acct, env);
    if ((r.status === 401 || r.status === 403) && acct.refreshToken) {
      at = await refreshAccount(acct);
      await putAccount(env, acct); // 续期会轮换令牌，必须回写
      r = await fetchCampaigns(at, acct, env);
    }
  } catch (e: any) {
    return json({ label: acct.label, region: region.key, error: e.message }, 502);
  }

  const rows = campaignRows(r.json);

  // ?probe=1：同一账号、同一令牌，带/不带风控头各拉一次，直接对比服务端下发了几条活动。
  // 这是判断「活动列表是不是被客户端身份过滤了」最直接的证据。
  // ?version=0.4.8 可以用指定版本再拉一次，验证「服务端是不是按 cosy-version 门控活动」
  let versionProbe: any = null;
  const tryVer = String(url.searchParams.get('version') || '').trim();
  if (tryVer) {
    const x = await fetchCampaigns(at, acct, env, { risk: true, force: true, version: tryVer })
      .catch((e) => ({ status: 0, json: {}, text: String(e.message || e) }));
    versionProbe = {
      version: tryVer,
      httpStatus: x.status,
      count: campaignRows(x.json).length,
      digest: digestCampaigns(x.json),
    };
  }

  let variants: any = null;
  if (url.searchParams.get('probe') === '1') {
    const one = async (risk, force) => {
      const x = await fetchCampaigns(at, acct, env, { risk, force })
        .catch((e) => ({ status: 0, json: {}, text: String(e.message || e) }));
      return {
        risk,
        forceRefresh: force,
        httpStatus: x.status,
        count: campaignRows(x.json).length,
        digest: digestCampaigns(x.json),
      };
    };
    variants = [
      { risk: true, forceRefresh: true, httpStatus: r.status, count: rows.length, digest: digestCampaigns(r.json) },
      await one(false, true),
      await one(true, false),
    ];
  }

  const rh = await riskHeaders(acct, env);
  const sent = Object.keys(authHeaders(at, region, rh)).filter((k) => k !== 'authorization');
  return json({
    label: acct.label,
    region: region.key,
    api: region.api,
    httpStatus: r.status,
    count: rows.length,
    claimable: rows.filter((x) => x && isClaimable(x.claimStatus)).length,
    digest: digestCampaigns(r.json),
    sentHeaders: sent,
    clientVersion: CLIENT_VERSION,
    versionProbe,
    variants,
    /*** 工具会挑哪一条去领，以及凭哪个字段当 id */
    willClaim: (() => {
      const t = rows
        .filter((x) => x && isClaimable(x.claimStatus))
        .sort((a, b) => actionRank(a.actionType) - actionRank(b.actionType))[0];
      if (!t) return null;
      return {
        actionType: t.actionType ?? null,
        id: String(t.campaignId || t.campaignKey || t.key || t.id || '') || null,
        row: t,
      };
    })(),
    campaigns: rows,
    raw: r.json,
  });
}

/* ------------------------------------------------------------------ */
/* 设备通行证：本机 UMID 三件套，一次粘贴长期有效                        */
/* ------------------------------------------------------------------ */

/**
 * 保存某个账号的设备身份。必须带 accountId —— 没有「全局默认」这回事，
 * 否则刚添加完账号的人会以为自己已经配好了。
 */
/** 清除某账号的设备身份（不会回落到别处，因为这个账号就是没有了） */
/* ------------------------------------------------------------------ */
/* 通用工具                                                            */
/* ------------------------------------------------------------------ */
function json(data, status = 200) {
  return new Response(JSON.stringify(data, null, 2), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' },
  });
}

function requireAdmin(request, env) {
  const url = new URL(request.url);
  const given =
    request.headers.get('X-Admin-Token') ||
    (request.headers.get('Authorization') || '').replace(/^Bearer\s+/i, '') ||
    url.searchParams.get('token');
  if (!env.ADMIN_TOKEN) return { ok: false, res: json({ error: '未配置 ADMIN_TOKEN' }, 500) };
  if (!timingSafeEqual(given, env.ADMIN_TOKEN)) return { ok: false, res: json({ error: '登录密码不正确' }, 401) };
  return { ok: true };
}

/** 执行口令：跑签到时用，ADMIN_TOKEN 或 CRON_SECRET 任一即可（定时任务用后者也行） */
function requireRun(request, env) {
  const url = new URL(request.url);
  const given =
    request.headers.get('X-Admin-Token') ||
    request.headers.get('X-Cron-Secret') ||
    (request.headers.get('Authorization') || '').replace(/^Bearer\s+/i, '') ||
    url.searchParams.get('token');
  const secret = env.ADMIN_TOKEN || env.CRON_SECRET;
  if (!secret) return { ok: false, res: json({ error: '未配置 ADMIN_TOKEN / CRON_SECRET' }, 500) };
  if (!timingSafeEqual(given, secret)) return { ok: false, res: json({ error: '口令不对' }, 401) };
  return { ok: true };
}

function requireCron(request, env) {
  const secret = env.CRON_SECRET || env.ADMIN_TOKEN;
  const url = new URL(request.url);
  const given = request.headers.get('X-Cron-Secret') || url.searchParams.get('key');
  if (!secret) return { ok: false, res: json({ error: '未配置 CRON_SECRET / ADMIN_TOKEN' }, 500) };
  if (!timingSafeEqual(given, secret)) return { ok: false, res: json({ error: '口令不对' }, 401) };
  return { ok: true };
}

async function readBody(request) {
  try {
    return await request.json();
  } catch {
    return {};
  }
}

const __mod = {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    const path = url.pathname.replace(/\/+$/, '') || '/';
    const method = request.method.toUpperCase();

    try {
      if (path === '/cron') {
        const c = requireCron(request, env);
        if (!c.ok) return c.res;
        return handleRun(request, env, false);
      }

      if (!path.startsWith('/api/')) return json({ error: 'not found' }, 404);

      const a = requireRun(request, env);
      if (!a.ok) return a.res;

      if (path === '/api/list' && method === 'GET') return handleList(request, env);
      if (path === '/api/login/start' && method === 'POST') return handleLoginStart(request, env);
      if (path === '/api/login/poll' && method === 'GET') return handleLoginPoll(request, env);
      if (path === '/api/remove' && method === 'POST') return handleRemove(request, env);
      if (path === '/api/rename' && method === 'POST') return handleRename(request, env);
      if (path === '/api/inspect' && method === 'GET') return handleInspect(request, env);
      if (path === '/api/run' && method === 'POST') {
        const force = url.searchParams.get('force') === '1';
        return handleRun(request, env, force);
      }

      return json({ error: 'not found' }, 404);
    } catch (e: any) {
      return json({ error: e.message || String(e) }, 500);
    }
  },

  /** Cloudflare Cron Trigger 到点自动跑 */
  async scheduled(event, env, ctx) {
    ctx.waitUntil(
      (async () => {
        const list = await listAccounts(env);
        for (const meta of list) {
          const acct = await getAccount(env, meta.id);
          if (!acct) continue;
          try {
            await signinOne(env, acct, { force: false });
          } catch {
            /* 单账号失败不影响其他账号 */
          }
        }
      })()
    );
  },
};

return { fetch: __mod.fetch, scheduled: __mod.scheduled };
})();

export default Qoder
