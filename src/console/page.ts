/** 通知弹窗样式与表单（共用片段，避免重复维护；备份弹窗沿用同一套 .nv-* 骨架） */
const NOTIFY_CSS = `/* ---------- 通知设置弹窗 ---------- */
  .nv-mask{position:fixed;inset:0;z-index:60;background:rgba(8,15,24,.42);
    display:flex;align-items:center;justify-content:center;padding:24px;backdrop-filter:blur(3px)}
  .nv-card{width:min(560px,100%);max-height:min(88vh,820px);display:flex;flex-direction:column;
    background:var(--surface);border:1px solid var(--line);border-radius:16px;box-shadow:var(--sh-2);overflow:hidden}
  .nv-head{display:flex;align-items:center;justify-content:space-between;padding:14px 18px;border-bottom:1px solid var(--line)}
  .nv-head h3{margin:0;font-size:15px}
  .nv-x{border:0;background:none;font-size:20px;line-height:1;color:var(--dim);padding:4px 8px;box-shadow:none}
  .nv-x:hover{color:var(--txt);transform:none}
  .nv-body{padding:6px 18px 14px;overflow:auto}
  .nv-sec{padding:12px 0;border-bottom:1px dashed var(--line)}
  .nv-sec:last-child{border-bottom:0}
  .nv-h{display:flex;align-items:center;gap:8px;font-size:13.5px;font-weight:700;margin-bottom:10px;cursor:pointer}
  .nv-h input{width:15px;height:15px;accent-color:var(--pri);cursor:pointer}
  .nv-row{display:flex;align-items:center;gap:10px;margin-bottom:7px}
  .nv-row>span{width:56px;flex:none;font-size:12.5px;color:var(--dim)}
  .nv-row input,.nv-row select{flex:1;min-width:0;font-size:13px;padding:8px 10px;border-radius:9px;
    border:1px solid var(--line-2);background:var(--surface-2);color:var(--txt);font-family:inherit}
  .nv-row input:focus,.nv-row select:focus{outline:2px solid var(--ring);border-color:var(--pri)}
  .nv-tip{margin:8px 0 0;font-size:11.5px;line-height:1.7;color:var(--dim)}
  .nv-tip code{font-family:var(--mono);font-size:11px;padding:1px 5px;border-radius:5px;background:var(--surface-2)}
  .nv-warn{color:var(--warn)}
  .nv-tip a{color:var(--pri);text-decoration:none}
  .nv-tip a:hover{text-decoration:underline}
  .nv-copy{flex:none;padding:6px 11px;font-size:12px;border-radius:8px;box-shadow:none;white-space:nowrap}
  .nv-cmd{display:flex;align-items:center;gap:8px;margin-top:8px;padding:7px 10px;border-radius:9px;
    background:var(--surface-2);border:1px solid var(--line)}
  .nv-cmd code{flex:1;min-width:0;font-family:var(--mono);font-size:11.5px;color:var(--txt);overflow-x:auto;white-space:nowrap}
  .nv-os{display:inline-flex;gap:2px;margin-top:8px;padding:2px;background:var(--surface-2);
    border:1px solid var(--line);border-radius:8px}
  .nv-os button{padding:4px 12px;border:0;background:none;border-radius:6px;font-size:11.5px;
    color:var(--dim);box-shadow:none}
  .nv-os button:hover{color:var(--pri);transform:none}
  .nv-os button.on{background:var(--surface);color:var(--txt);box-shadow:0 1px 2px rgba(15,23,42,.08)}
  textarea{width:100%;min-height:92px;margin-top:10px;padding:9px 11px;border-radius:9px;
    border:1px solid var(--line-2);background:var(--surface-2);color:var(--txt);
    font:12.5px/1.6 var(--mono);resize:vertical}
  .nv-pick{display:flex;align-items:center;gap:10px;padding:12px 0 4px}
  .nv-pick label{font-size:12.5px;color:var(--dim);flex:none}
  .nv-pick select{flex:1;min-width:0;font-size:13px;padding:8px 10px;border-radius:9px;
    border:1px solid var(--line-2);background:var(--surface-2);color:var(--txt);font-family:inherit}
  .nv-enables{display:grid;grid-template-columns:repeat(auto-fill,minmax(112px,1fr));gap:6px 10px}
  .nv-enables label{display:flex;align-items:center;gap:6px;font-size:12.5px;cursor:pointer}
  .nv-enables input{width:15px;height:15px;accent-color:var(--pri);cursor:pointer}
  .nv-foot{display:flex;justify-content:flex-end;gap:10px;padding:12px 18px;border-top:1px solid var(--line);background:var(--surface-2)}
  .nv-foot button{padding:8px 16px;font-size:13px}
  /* ---------- Toast：页面上的提示都用它，不弹浏览器原生的框 ---------- */
  /* 宽度按内容算、由 max-width 封顶：靠 left:50% 定位的元素不写宽度的话，可用宽度只剩半屏，窄屏上会被挤成一条 */
  .toast{position:fixed;left:50%;top:22px;transform:translate(-50%,-14px);z-index:90;
    display:flex;align-items:flex-start;gap:10px;width:max-content;
    max-width:min(560px,calc(100vw - 32px));padding:11px 16px 11px 13px;border-radius:12px;
    background:var(--surface);border:1px solid var(--line-2);box-shadow:var(--sh-2);
    font-size:13px;line-height:1.55;opacity:0;pointer-events:none;transition:opacity .2s,transform .2s;
    overflow-wrap:anywhere}
  .toast.on{opacity:1;transform:translate(-50%,0)}
  .toast .t-ico{flex:none;width:20px;height:20px;border-radius:50%;display:flex;align-items:center;justify-content:center;
    font-size:12px;font-weight:700;line-height:1;background:var(--ok-bg);color:var(--ok)}
  .toast .t-msg{flex:1;min-width:0;max-height:calc(40vh - 22px);overflow-y:auto;white-space:pre-line}
  .toast .t-msg p{margin:0}
  .toast .t-msg p+p{margin-top:4px}
  .toast.err{border-color:var(--bad)}
  .toast.err .t-ico{background:var(--bad-bg);color:var(--bad)}
  .toast.warn{border-color:var(--warn)}
  .toast.warn .t-ico{background:var(--warn-bg);color:var(--warn)}
  .toast .t-ico.busy{font-size:0;background:none}
  .toast .t-ico.busy::before{content:'';width:13px;height:13px;border:2px solid var(--idle-bg);border-top-color:var(--dim);
    border-radius:50%;animation:t-spin .8s linear infinite}
  @keyframes t-spin{to{transform:rotate(360deg)}}
  @media (prefers-reduced-motion:reduce){.toast .t-ico.busy::before{animation-duration:1.6s}}
  /* ---------- 确认对话框：要确认的事都走这里，同样不用浏览器原生的框 ---------- */
  .cf-mask{z-index:70}
  .cf-card{width:min(420px,100%);border-radius:14px}
  .cf-body{padding:2px 18px 16px;font-size:13px;line-height:1.75}
  .cf-body p{margin:10px 0 0}
  .cf-body p:first-child{margin-top:0}
  .cf-body .cf-note{color:var(--dim);font-size:12.5px}
  button#cfOk.danger{background:var(--bad-bg);border-color:var(--bad);color:var(--bad)}
  button#cfOk.danger:hover{border-color:var(--bad);filter:brightness(.92)}
  /* ---------- 备份弹窗 ---------- */
  .bk-h{margin:0 0 10px;font-size:13.5px}
  .bk-sec .nv-tip{margin-bottom:10px}
  .bk-sec .nv-enables{margin:2px 0 12px}
  .bk-result{margin-top:10px;font-size:12.5px;line-height:1.75;white-space:pre-line}`;

/** 通知弹窗里的七个渠道表单（同上） */
const NOTIFY_FORM = `<section class="nv-sec" data-channel="telegram" hidden>
          <h4 class="nv-h">Telegram</h4>
          <div class="nv-row"><span>Bot Token</span><input id="tgToken" placeholder="123456:ABC-DEF..." autocomplete="off"></div>
          <div class="nv-row"><span>Chat ID</span><input id="tgChat" placeholder="123456789" autocomplete="off"></div>
          <p class="nv-tip">找 <b>@BotFather</b> 发 <code>/newbot</code> 拿 Token；先给 bot 发条消息，再访问 <code>api.telegram.org/bot&lt;token&gt;/getUpdates</code> 取 chat id。</p>
        </section>

        <section class="nv-sec" data-channel="qq" hidden>
          <h4 class="nv-h">QQ 机器人</h4>
          <div class="nv-row"><span>AppID</span><input id="qqAppId" placeholder="q.qq.com 创建机器人后获得" autocomplete="off"></div>
          <div class="nv-row"><span>AppSecret</span><input id="qqSecret" type="text" placeholder="同一页面的 AppSecret" autocomplete="off"></div>
          <div class="nv-row"><span>OpenID</span><input id="qqOpenid" placeholder="user_openid，不是 QQ 号" autocomplete="off"></div>
          <p class="nv-tip"><b>怎么拿</b>：本机终端跑下面这条，然后给机器人发条私聊消息，它会直接打印 OpenID。</p>
          <div class="nv-os" id="qqHelperOs">
            <button type="button" data-os="win" class="on">Windows</button>
            <button type="button" data-os="mac">macOS / Linux</button>
          </div>
          <div class="nv-cmd">
            <code id="qqHelperCmd">curl.exe -O {origin}/qq/openid-helper.mjs</code>
            <button type="button" class="nv-copy" data-copy="qqHelperCmd">复制</button>
          </div>
          <div class="nv-cmd">
            <code id="qqHelperRun">node openid-helper.mjs AppID AppSecret</code>
            <button type="button" class="nv-copy" data-copy="qqHelperRun">复制</button>
          </div>
          <p class="nv-tip" id="qqHelperNote">两条<b>分开执行</b>（PowerShell 5 不认 &amp;&amp;）。第二条里的 AppID / AppSecret 换成上面填的值；跑起来后 60 秒内给机器人发条私聊，终端会打印 <code>user_openid</code>。</p>

          <p class="nv-tip nv-warn">官方对「主动消息」有频次限制，超了会返回错误码。QQ 用户需要在 QQ 客户端机器人设置里打开「允许主动发送消息」。</p>
        </section>

        <section class="nv-sec" data-channel="bark" hidden>
          <h4 class="nv-h">Bark</h4>
          <div class="nv-row"><span>设备 Key</span><input id="barkToken" placeholder="Bark App 里复制的推送 key" autocomplete="off"></div>
          <div class="nv-row"><span>服务器</span><input id="barkServer" placeholder="留空用官方 api.day.app" autocomplete="off"></div>
          <p class="nv-tip">Bark App → 设置 → 复制推送 key；自建服务填自己的域名（如 <code>bark.example.com</code>）。</p>
        </section>

        <section class="nv-sec" data-channel="lark" hidden>
          <h4 class="nv-h">Lark</h4>
          <div class="nv-row"><span>Webhook</span><input id="larkToken" placeholder="https://open.larksuite.com/open-apis/bot/v2/hook/..." autocomplete="off"></div>
          <div class="nv-row"><span>签名密钥</span><input id="larkSecret" placeholder="安全设置选「签名校验」时填，否则留空" autocomplete="off"></div>
          <p class="nv-tip">群聊 → 设置 → 群机器人 → 添加「自定义机器人」，复制 Webhook；安全设置选「签名校验」时把密钥填到上面。</p>
        </section>

        <section class="nv-sec" data-channel="feishu" hidden>
          <h4 class="nv-h">飞书</h4>
          <div class="nv-row"><span>Webhook</span><input id="feishuToken" placeholder="https://open.feishu.cn/open-apis/bot/v2/hook/..." autocomplete="off"></div>
          <div class="nv-row"><span>签名密钥</span><input id="feishuSecret" placeholder="安全设置选「签名校验」时填，否则留空" autocomplete="off"></div>
          <p class="nv-tip">国内版飞书，操作同上：群设置 → 群机器人 → 自定义机器人 → 复制 Webhook。</p>
        </section>

        <section class="nv-sec" data-channel="dingtalk" hidden>
          <h4 class="nv-h">钉钉机器人</h4>
          <div class="nv-row"><span>Webhook</span><input id="dtToken" placeholder="https://oapi.dingtalk.com/robot/send?access_token=..." autocomplete="off"></div>
          <div class="nv-row"><span>加签密钥</span><input id="dtSecret" placeholder="安全设置选「加签」时填，否则留空" autocomplete="off"></div>
          <p class="nv-tip">群设置 → 机器人 → 添加自定义机器人；安全设置建议选「加签」，把 <code>SEC</code> 开头的密钥填到上面。</p>
        </section>

        <section class="nv-sec" data-channel="ntfy" hidden>
          <h4 class="nv-h">ntfy</h4>
          <div class="nv-row"><span>Topic</span><input id="ntfyTopic" placeholder="my-topic，或整段 https://ntfy.sh/my-topic" autocomplete="off"></div>
          <div class="nv-row"><span>服务器</span><input id="ntfyServer" placeholder="留空用 ntfy.sh，自建填自己的域名" autocomplete="off"></div>
          <div class="nv-row"><span>访问令牌</span><input id="ntfyAuth" placeholder="自建实例开启鉴权时填，否则留空" autocomplete="off"></div>
          <p class="nv-tip">手机装 ntfy App 订阅同一个 Topic 即可收到；公开实例的 Topic 相当于密码，建议起一个别人猜不到的名字。</p>
        </section>

        <section class="nv-sec" id="nvEnableSec">
          <h4 class="nv-h">启用渠道</h4>
          <div class="nv-enables">
            <label><input type="checkbox" data-enable="telegram"> Telegram</label>
            <label><input type="checkbox" data-enable="qq"> QQ 机器人</label>
            <label><input type="checkbox" data-enable="bark"> Bark</label>
            <label><input type="checkbox" data-enable="lark"> Lark</label>
            <label><input type="checkbox" data-enable="feishu"> 飞书</label>
            <label><input type="checkbox" data-enable="dingtalk"> 钉钉机器人</label>
            <label><input type="checkbox" data-enable="ntfy"> ntfy</label>
          </div>
          <p class="nv-tip">只给勾选的渠道推送；取消勾选不会清掉已填的配置。</p>
        </section>
`;

export const PAGE = `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>任务控制台 · Trae + WorkBuddy + Qoder + MoSS + AtomGit + CodeArts + 网易云音乐</title>
<style>
  :root{
    --bg:#eef1f5;--glow-a:rgba(16,160,110,.11);--glow-b:rgba(56,110,220,.09);--grid:rgba(15,23,42,.035);
    --surface:#fff;--surface-2:#f6f8fa;--line:rgba(15,23,42,.09);--line-2:rgba(15,23,42,.16);
    --txt:#0c141d;--dim:#5e6a78;--pri:#0d8a61;--pri-ink:#fff;--ring:rgba(13,138,97,.16);
    --ok:#0d8a61;--ok-bg:rgba(13,138,97,.10);--warn:#9a6407;--warn-bg:rgba(190,124,15,.13);
    --bad:#bf3529;--bad-bg:rgba(191,53,41,.10);--idle:#5e6a78;--idle-bg:rgba(15,23,42,.055);
    --bar:rgba(238,241,245,.78);--sh-1:0 1px 2px rgba(15,23,42,.04),0 10px 26px -16px rgba(15,23,42,.22);
    --sh-2:0 18px 44px -22px rgba(15,23,42,.35);--r:16px;
    --mono:ui-monospace,"SF Mono",SFMono-Regular,Menlo,Consolas,monospace;
  }
  @media (prefers-color-scheme:dark){
    :root{
      --bg:#070a0e;--glow-a:rgba(45,208,126,.16);--glow-b:rgba(70,110,255,.13);--grid:rgba(255,255,255,.035);
      --surface:#101822;--surface-2:#0c131b;--line:rgba(255,255,255,.075);--line-2:rgba(255,255,255,.14);
      --txt:#e8eef5;--dim:#8b98a7;--pri:#2fd07e;--pri-ink:#04150d;--ring:rgba(47,208,126,.20);
      --ok:#3ddc97;--ok-bg:rgba(61,220,151,.13);--warn:#e6ae4a;--warn-bg:rgba(230,174,74,.13);
      --bad:#ff7d6e;--bad-bg:rgba(255,125,110,.13);--idle:#8b98a7;--idle-bg:rgba(255,255,255,.06);
      --bar:rgba(7,10,14,.72);--sh-1:0 1px 0 rgba(255,255,255,.03),0 14px 34px -22px rgba(0,0,0,.95);
      --sh-2:0 26px 60px -30px rgba(0,0,0,1);
    }
  }
  *{box-sizing:border-box}
  [hidden]{display:none!important}
  body{margin:0;background:var(--bg);color:var(--txt);-webkit-font-smoothing:antialiased;
       font:14px/1.6 -apple-system,BlinkMacSystemFont,"Segoe UI","PingFang SC","Hiragino Sans GB","Microsoft YaHei",sans-serif}
  body::before{content:"";position:fixed;inset:0;pointer-events:none;z-index:0;
    background:radial-gradient(58% 46% at 8% -6%,var(--glow-a),transparent 62%),
               radial-gradient(46% 42% at 96% 2%,var(--glow-b),transparent 62%)}
  body::after{content:"";position:fixed;inset:0;pointer-events:none;z-index:0;background-image:
      linear-gradient(var(--grid) 1px,transparent 1px),linear-gradient(90deg,var(--grid) 1px,transparent 1px);
    background-size:46px 46px;
    -webkit-mask-image:radial-gradient(72% 58% at 50% 0%,#000,transparent 78%);
            mask-image:radial-gradient(72% 58% at 50% 0%,#000,transparent 78%)}
  .wrap{position:relative;z-index:1;max-width:1920px;margin:0 auto;
        padding:clamp(16px,2.6vw,36px) clamp(16px,3vw,44px) 68px}

  .brand{display:flex;align-items:center;gap:13px}
  .mark{width:44px;height:44px;flex:0 0 auto;border-radius:14px;display:grid;place-items:center;
        background:linear-gradient(155deg,var(--pri),#0a6a4a);
        box-shadow:var(--sh-2),inset 0 1px 0 rgba(255,255,255,.3)}
  .mark svg{width:21px;height:21px;fill:none;stroke:#fff;stroke-width:2.6;stroke-linecap:round;stroke-linejoin:round}
  .eyebrow{font-family:var(--mono);font-size:10px;letter-spacing:.18em;text-transform:uppercase;color:var(--dim)}
  h1{font-size:clamp(19px,2.6vw,23px);margin:1px 0 0;font-weight:700;letter-spacing:-.02em;line-height:1.25}

  #loginView{min-height:min(74dvh,640px);display:grid;place-content:center;gap:26px}
  .login-card{width:min(470px,92vw);padding:26px;background:var(--surface);border:1px solid var(--line);
              border-radius:var(--r);box-shadow:var(--sh-1)}
  .lbl{display:block;font-family:var(--mono);font-size:10.5px;letter-spacing:.14em;
       text-transform:uppercase;color:var(--dim);margin-bottom:9px}
  .field{display:flex;gap:10px}
  .field input{flex:1;min-width:0}

  input{font:inherit;padding:12px 14px;border:1px solid var(--line-2);border-radius:12px;
        background:var(--surface);color:var(--txt);outline:none;transition:border-color .18s,box-shadow .18s;width:100%}
  input::placeholder{color:var(--dim)}
  input:focus{border-color:var(--pri);box-shadow:0 0 0 4px var(--ring)}
  button{font:inherit;font-weight:600;display:inline-flex;align-items:center;justify-content:center;gap:8px;
         padding:11px 18px;border-radius:12px;border:1px solid var(--line-2);background:var(--surface);color:var(--txt);
         cursor:pointer;transition:transform .12s ease,box-shadow .18s ease,border-color .18s ease,filter .18s ease}
  button:hover{border-color:var(--txt);transform:translateY(-1px);box-shadow:var(--sh-1)}
  button:active{transform:none}
  button:focus-visible{outline:2px solid var(--pri);outline-offset:2px}
  button.pri{background:var(--pri);border-color:transparent;color:var(--pri-ink);
             box-shadow:inset 0 1px 0 rgba(255,255,255,.22),0 12px 26px -14px var(--pri)}
  button.pri:hover{border-color:transparent;filter:brightness(1.06)}
  button:disabled{opacity:.55;cursor:not-allowed;transform:none;box-shadow:none}
  .row{display:flex;gap:10px;flex-wrap:wrap;align-items:center}

  .topbar{position:sticky;top:0;z-index:4;display:flex;align-items:center;justify-content:space-between;
          gap:14px;flex-wrap:wrap;padding:12px 0 14px;margin-bottom:14px;background:var(--bar);
          backdrop-filter:blur(14px);-webkit-backdrop-filter:blur(14px);border-bottom:1px solid var(--line)}
  .chip{display:inline-flex;align-items:center;gap:8px;padding:7px 13px;border-radius:999px;border:1px solid var(--line);
        background:var(--surface);font-size:12.5px;color:var(--dim);white-space:nowrap;box-shadow:var(--sh-1)}
  .chip b{color:var(--txt);font-family:var(--mono);font-variant-numeric:tabular-nums;font-size:12px}
  .chip .dot{width:7px;height:7px;border-radius:50%;background:var(--ok);box-shadow:0 0 0 3px var(--ok-bg)}

  /* GitHub 仓库入口 */
  .gh{display:inline-flex;align-items:center;justify-content:center;gap:8px;padding:11px 15px;border-radius:12px;
      border:1px solid var(--line-2);background:var(--surface);color:var(--txt);font-size:13px;font-weight:600;
      text-decoration:none;white-space:nowrap;
      transition:transform .12s ease,box-shadow .18s ease,border-color .18s ease,color .18s ease}
  .gh svg{width:16px;height:16px;flex:0 0 auto;fill:currentColor}
  .gh:hover{border-color:var(--txt);transform:translateY(-1px);box-shadow:var(--sh-1)}
  .gh:active{transform:none}
  .gh:focus-visible{outline:2px solid var(--pri);outline-offset:2px}

  .tabs{display:flex;gap:4px;margin-bottom:18px;padding:4px;border:1px solid var(--line);border-radius:14px;
        background:var(--surface-2);width:fit-content;max-width:100%;overflow:auto}
  .tab{display:inline-flex;align-items:center;gap:9px;padding:10px 20px;border:0;border-radius:10px;background:transparent;
       color:var(--dim);font-size:14px;font-weight:600;white-space:nowrap;box-shadow:none}
  .tab:hover{color:var(--txt);background:var(--ok-bg);transform:none;box-shadow:none}
  .tab.on{background:var(--pri);color:var(--pri-ink);font-weight:700;box-shadow:0 6px 16px var(--ring)}
  .tab.on:hover{background:var(--pri);color:var(--pri-ink)}
  .tab b{font-family:var(--mono);font-size:11px;font-weight:600;padding:1px 7px;border-radius:999px;
         background:var(--idle-bg);color:var(--dim);font-variant-numeric:tabular-nums;transition:background .18s,color .18s}
  .tab.on b{background:rgba(0,0,0,.16);color:var(--pri-ink)}

  .grid{display:grid;gap:18px;grid-template-columns:minmax(0,1fr) clamp(400px,32vw,560px);align-items:start}
  .col{display:grid;gap:18px;min-width:0}
  .card{background:var(--surface);border:1px solid var(--line);border-radius:var(--r);padding:20px;box-shadow:var(--sh-1)}
  .card-head{display:flex;align-items:center;justify-content:space-between;gap:10px;margin-bottom:14px;flex-wrap:wrap}
  .card-head h2{margin:0;font-family:var(--mono);font-size:10.5px;letter-spacing:.16em;
                text-transform:uppercase;color:var(--dim);font-weight:600}
  .card-head .meta{font-family:var(--mono);font-size:11.5px;color:var(--dim);font-variant-numeric:tabular-nums}
  .actions{display:flex;flex-wrap:wrap;align-items:center;gap:10px}
  .actions .err{flex:1 1 100%;margin-top:2px}
  /* 「刷新」按钮完成后的短暂状态：绿色描边与文字，看得出已经刷新完了 */
  button.done{color:var(--pri);border-color:var(--pri);background:var(--ok-bg)}
  button.done:hover{border-color:var(--pri);transform:none;box-shadow:none}

  .list table{width:100%;border-collapse:separate;border-spacing:0;font-size:13.5px}
  .list td.time{white-space:nowrap;font-variant-numeric:tabular-nums;font-size:12.5px;color:var(--dim)}
  .list th{text-align:left;padding:0 10px 9px;border-bottom:1px solid var(--line);color:var(--dim);
           font-family:var(--mono);font-size:10px;letter-spacing:.12em;text-transform:uppercase;
           font-weight:600;white-space:nowrap}
  .list td{padding:11px 10px;border-bottom:1px solid var(--line);vertical-align:middle}
  .list tbody tr{transition:background .16s ease}
  .list tbody tr:hover{background:var(--surface-2)}
  .list tbody tr:last-child td{border-bottom:0}
  .list td:first-child{font-weight:600}
  /* 备注：名字 + 一支常驻的铅笔，点哪个都能就地改名 */
  .list .lab-wrap{display:inline-flex;align-items:center;gap:6px;min-width:0;max-width:100%}
  /* 备注格里的版本小标不许换行，名字太长就省略，避免同一列有的折行有的不折 */
  .list td.labcell{white-space:nowrap}
  .list .lab{cursor:pointer;max-width:160px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;
             border-bottom:1px dashed transparent;transition:border-color .15s}
  .list .lab:hover{border-bottom-color:var(--dim)}
  .list .pen{width:26px;height:26px;padding:0;flex:0 0 auto;display:inline-grid;place-items:center;
             border:1px solid var(--line-2);border-radius:9px;background:var(--surface-2);
             color:var(--dim);cursor:pointer;box-shadow:none;
             transition:color .15s,border-color .15s,background .15s}
  .list .pen svg{width:13px;height:13px;fill:none;stroke:currentColor;stroke-width:2;
                 stroke-linecap:round;stroke-linejoin:round}
  .list .pen:hover,.list .pen:focus-visible{color:var(--pri);border-color:var(--pri);background:var(--surface)}
  .list .lab-edit{font:inherit;font-weight:600;font-size:13.5px;padding:5px 9px;width:auto;min-width:130px;
                  max-width:210px;border:1px solid var(--pri);border-radius:9px;background:var(--surface);
                  color:var(--txt);box-shadow:0 0 0 3px var(--ring);outline:none}
  /* 数字列不折行：带单位后（如「+100 积分」）在列多的表里会被挤成两行 */
  .list .num{font-family:var(--mono);font-variant-numeric:tabular-nums;font-size:13px;white-space:nowrap}
  .list .time{font-family:var(--mono);font-size:11.5px;color:var(--dim);white-space:nowrap}
  .list table button{padding:6px 12px;border-radius:10px;font-size:12.5px;box-shadow:none;white-space:nowrap}
  .list td.ops{white-space:nowrap}
  .list td.ops button{padding:5px 9px}
  .list td.ops button + button{margin-left:5px}
  .list table button:hover{color:var(--bad);border-color:var(--bad);background:var(--bad-bg)}
  /* 「停用 / 启用」不是删除：悬停不沿用红色 */
  .list table button.tg:hover{color:var(--pri);border-color:var(--pri);background:var(--ok-bg)}
  /* 停用的账号：备注与数字列淡化，状态标签与操作按钮保持清晰，「启用」要好看好点 */
  .list tbody tr.off td{opacity:.5}
  .list tbody tr.off td.st,.list tbody tr.off td.ops{opacity:1}

  /* 版本小标 */
  .list .rgn{display:inline-block;margin-left:7px;padding:1px 7px;border-radius:7px;
       font-size:10.5px;font-weight:600;letter-spacing:.02em;vertical-align:2px;
       background:var(--idle-bg);color:var(--dim)}

  .tag{display:inline-flex;align-items:center;gap:6px;padding:3px 10px;border-radius:999px;
       font-size:12px;font-weight:600;white-space:nowrap}
  .tag::before{content:"";width:6px;height:6px;border-radius:50%;background:currentColor;flex:0 0 auto}
  .t-ok{background:var(--ok-bg);color:var(--ok)}
  .t-warn{background:var(--warn-bg);color:var(--warn)}
  .t-bad{background:var(--bad-bg);color:var(--bad)}
  .t-idle{background:var(--idle-bg);color:var(--idle)}

  /* 多步骤账号：每个任务步骤一枚小标记；固定两列，四个标记排成 2×2，不随列宽折成参差不齐的几行 */
  .list .steps{display:grid;grid-template-columns:repeat(2,max-content);gap:5px;align-items:center;justify-content:start;width:max-content}
  .list .step{display:inline-block;padding:2px 8px;border-radius:7px;font-size:11px;font-weight:600;white-space:nowrap;
              background:var(--idle-bg);color:var(--idle)}
  .list .step.s-on{background:var(--ok-bg);color:var(--ok)}
  .list .step.s-bad{background:var(--bad-bg);color:var(--bad)}
  .list .step.s-off{background:var(--idle-bg);color:var(--dim);text-decoration:line-through}
  .list .gain{margin-top:6px;font-family:var(--mono);font-size:12px;color:var(--ok)}
  .hint{color:var(--dim);font-size:12.5px;margin-top:9px}
  code{font-family:var(--mono);font-size:11.5px;background:var(--idle-bg);color:var(--txt);padding:2px 6px;border-radius:6px}
  .empty{color:var(--dim);text-align:center;padding:26px 16px;font-size:13px}
  .err{color:var(--bad);font-size:13px;margin-top:10px;white-space:pre-wrap}

  /* 设备通行证 */
  .pass-input{width:100%;box-sizing:border-box;margin-top:4px;padding:9px 11px;border:1px solid var(--line-2);
    border-radius:9px;background:var(--surface-2);color:var(--txt);font-family:var(--mono);font-size:11.5px;
    line-height:1.55;resize:vertical;outline:none;transition:border-color .15s,box-shadow .15s}
  .pass-input:focus{border-color:var(--pri);box-shadow:0 0 0 3px var(--ring)}
  .pass-ok{display:flex;align-items:center;gap:8px;margin-top:4px;padding:9px 11px;border-radius:9px;
    background:var(--ok-bg);color:var(--ok);font-size:12.5px;font-family:var(--mono);word-break:break-all}
  .pass-bad{background:var(--warn-bg);color:var(--warn)}
  .pass-help{margin-top:10px;padding:11px 12px;border-radius:9px;background:var(--surface-2);border:1px solid var(--line)}
  .pass-help pre{margin:6px 0 0;font-family:var(--mono);font-size:11px;line-height:1.6;color:var(--txt);
    white-space:pre-wrap;word-break:break-all}
  .pass-steps{margin:10px 0 0;padding-left:18px;font-size:12.5px;color:var(--dim);line-height:1.7}
  .pass-steps li{margin:2px 0}

  @keyframes rise{from{opacity:0;transform:translateY(12px)}to{opacity:1;transform:none}}
  .card,.login-card,.topbar,.tabs{animation:rise .55s cubic-bezier(.22,.9,.28,1) both}
  .col>.card:nth-child(2){animation-delay:.06s}
  .col:nth-child(2)>.card{animation-delay:.12s}
  @media (prefers-reduced-motion:reduce){*{animation:none!important;transition:none!important}}

  @media (max-width:1080px){
    .grid{grid-template-columns:minmax(0,1fr)}
    .topbar{position:static}
  }
  @media (max-width:640px){
    #loginView{min-height:auto;padding:36px 0}
    .topbar .gh{padding:11px 12px}
    .topbar .gh .gh-t{display:none}
    .list table,.list tbody,.list tr,.list td{display:block}
    .list thead{display:none}
    .list tbody{display:grid;gap:10px}
    .list tr{padding:12px 14px;border:1px solid var(--line);border-radius:14px;background:var(--surface-2)}
    .list td{display:flex;align-items:center;justify-content:space-between;gap:14px;
             padding:5px 0;border:0;text-align:right}
    .list td::before{content:attr(data-label);flex:0 0 auto;text-align:left;font-family:var(--mono);
             font-size:10px;letter-spacing:.12em;text-transform:uppercase;color:var(--dim)}
    .list td:first-child{font-size:15px;padding-bottom:9px;margin-bottom:5px;border-bottom:1px solid var(--line)}
    .list td:first-child::before{display:none}
    .list td.st{flex-wrap:wrap;justify-content:flex-end}
    .list td.st>div{flex:1 1 100%;text-align:right;margin-top:4px}
    .list td:last-child{padding-top:9px}
    .tab{padding:8px 13px;font-size:13px}
  }
  ${NOTIFY_CSS}
</style>
</head>
<body>
<div class="wrap">

  <div id="loginView">
    <div class="brand">
      <span class="mark"><svg viewBox="0 0 24 24"><path d="M4.5 12.6l4.6 4.6L19.5 6.8"/></svg></span>
      <div>
        <div class="eyebrow">Automated Tasks</div>
        <h1>任务控制台</h1>
      </div>
    </div>

    <div class="login-card">
      <label class="lbl" for="pwd">登录密码</label>
      <div class="field">
        <input id="pwd" type="password" placeholder="输入登录密码" autocomplete="current-password">
        <button id="loginbtn" class="pri">登录</button>
      </div>
      <div class="hint">密码即后台的 <code>ADMIN_TOKEN</code>。登录状态存在本机浏览器，公共电脑用完请点「退出登录」。</div>
      <div class="err" id="loginErr"></div>
    </div>
  </div>

  <div id="mainView" hidden>
    <header class="topbar">
      <div class="brand">
        <span class="mark"><svg viewBox="0 0 24 24"><path d="M4.5 12.6l4.6 4.6L19.5 6.8"/></svg></span>
        <div>
          <div class="eyebrow">Automated Tasks</div>
          <h1>任务控制台</h1>
        </div>
      </div>
      <div class="row">
        <span class="chip"><i class="dot"></i>今日已签 <b id="statAll">—</b></span>
        <a class="gh" href="https://github.com/servless/worker-tasks" target="_blank" rel="noopener noreferrer" title="GitHub 仓库 · servless/worker-tasks" aria-label="GitHub 仓库">
          <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 .5C5.73.5.9 5.34.9 11.6c0 4.91 3.17 9.07 7.57 10.53.55.1.75-.24.75-.53 0-.26-.01-1.13-.02-2.05-3.08.67-3.73-1.31-3.73-1.31-.5-1.28-1.23-1.62-1.23-1.62-1-.69.08-.67.08-.67 1.11.08 1.7 1.14 1.7 1.14.98 1.69 2.58 1.2 3.21.92.1-.72.39-1.21.7-1.48-2.46-.28-5.05-1.23-5.05-5.48 0-1.21.43-2.2 1.14-2.98-.12-.28-.5-1.41.11-2.94 0 0 .93-.3 3.05 1.14a10.5 10.5 0 0 1 5.56 0c2.11-1.44 3.04-1.14 3.04-1.14.61 1.53.23 2.66.11 2.94.71.78 1.14 1.77 1.14 2.98 0 4.26-2.6 5.19-5.07 5.47.4.34.75 1.01.75 2.04 0 1.48-.01 2.68-.01 3.04 0 .29.19.64.76.53 4.4-1.46 7.56-5.62 7.56-10.53C23.1 5.34 18.27.5 12 .5z"/></svg>
          <span class="gh-t">GitHub</span>
        </a>
        <button id="runAll" class="pri">全部签到</button>
        <button id="notifyOpen" title="配置签到结果通知">通知</button>
        <button id="backupOpen" title="导出或导入全部数据">备份</button>
        <button id="logout">退出登录</button>
      </div>
    </header>

    <nav class="tabs">
      <button class="tab on" data-tab="trae">Trae <b id="cntTrae">0</b></button>
      <button class="tab" data-tab="wb">WorkBuddy <b id="cntWb">0</b></button>
      <button class="tab" data-tab="qoder">Qoder <b id="cntQoder">0</b></button>
      <button class="tab" data-tab="moss">MoSS <b id="cntMoss">0</b></button>
      <button class="tab" data-tab="atomgit">AtomGit <b id="cntAtomgit">0</b></button>
      <button class="tab" data-tab="codearts">CodeArts <b id="cntCodearts">0</b></button>
      <button class="tab" data-tab="netease">网易云 <b id="cntNetease">0</b></button>
      <button class="tab" data-tab="v2ex">v2ex <b id="cntV2ex">0/0</b></button>
      <button class="tab" data-tab="domain">域名 <b id="cntDomain">0/0</b></button>
    </nav>

    <section class="panel" id="panel-trae">
      <div class="grid">
        <div class="col">
          <div class="card actions">
            <button class="pri" data-run="trae">立即签到</button>
            <button data-refresh="trae">刷新</button>
            <div class="err" id="err-trae"></div>
          </div>
          <div class="card">
            <div class="card-head"><h2>Trae 账号</h2><span class="meta" id="lastRun-trae">—</span></div>
            <div class="list" id="list-trae"><div class="empty">加载中…</div></div>
          </div>
        </div>
        <div class="col">
          <div class="card">
            <div class="card-head"><h2>扫码登录 · Trae</h2></div>
            <div class="row">
              <button class="pri" id="traeQr">添加账号</button>
            </div>
            <div class="hint" id="traeQrStatus">点按钮打开官方登录页，用抖音扫码。登录完成后浏览器会停在一个打不开的本地页面，把地址栏里的整段链接复制过来即可。</div>
            <div id="traeQrFallback" style="margin-top:10px">
              <input id="traeQrUrl" placeholder="粘贴登录后地址栏的整段链接（127.0.0.1:17388/…）">
              <div class="row" style="margin-top:8px">
                <button id="traeQrClaim">绑定账号</button>
              </div>
              <div class="err" id="traeQrErr"></div>
            </div>
            <div class="hint">扫码走官网抖音授权，设备密钥由本服务现场生成并加密保存。全程无需在本机安装或运行任何东西。</div>
          </div>
        </div>
      </div>
    </section>

    <section class="panel" id="panel-wb" hidden>
      <div class="grid">
        <div class="col">
          <div class="card actions">
            <button class="pri" data-run="wb">立即签到</button>
            <button data-refresh="wb">刷新</button>
            <div class="err" id="err-wb"></div>
          </div>
          <div class="card">
            <div class="card-head"><h2>WorkBuddy 账号</h2><span class="meta" id="lastRun-wb">—</span></div>
            <div class="list" id="list-wb"><div class="empty">加载中…</div></div>
          </div>
        </div>
        <div class="col">
          <div class="card">
            <div class="card-head"><h2>扫码登录 · WorkBuddy</h2></div>
            <div class="row">
              <button class="pri" id="wbQr">添加账号</button>
            </div>
            <div class="hint" id="wbQrStatus">点按钮在新窗口打开官方登录页，用微信扫码并确认，账号会自动保存。</div>
            <div class="hint">二维码由官方登录页渲染，本服务不接触你的微信信息。</div>
          </div>
        </div>
      </div>
    </section>

    <section class="panel" id="panel-qoder" hidden>
      <div class="grid">
        <div class="col">
          <div class="card actions">
            <button class="pri" data-run="qoder">立即签到</button>
            <button data-refresh="qoder">刷新</button>
            <div class="err" id="err-qoder"></div>
          </div>
          <div class="card">
            <div class="card-head"><h2>Qoder 账号</h2><span class="meta" id="lastRun-qoder">—</span></div>
            <div class="list" id="list-qoder"><div class="empty">加载中…</div></div>
          </div>
        </div>
        <div class="col">
          <div class="card">
            <div class="card-head"><h2>添加账号 · Qoder</h2></div>
            <div class="row">
              <button class="pri" id="qoderAddCn">添加账号（国内版）</button>
            </div>
            <div class="hint" id="qoderQrStatus">点按钮在新窗口打开官方授权页，用要签到的账号确认一次，账号会自动保存。</div>

          </div>

        </div>
      </div>
    </section>

    <section class="panel" id="panel-moss" hidden>
      <div class="grid">
        <div class="col">
          <div class="card actions">
            <button class="pri" data-run="moss">立即签到</button>
            <button data-refresh="moss">刷新</button>
            <div class="err" id="err-moss"></div>
          </div>
          <div class="card">
            <div class="card-head"><h2>MoSS 账号</h2><span class="meta" id="lastRun-moss">—</span></div>
            <div class="list" id="list-moss"><div class="empty">加载中…</div></div>
          </div>
        </div>
        <div class="col">
          <div class="card">
            <div class="card-head"><h2>Cookie 配置</h2></div>
            <div class="hint">先在浏览器登录 create.moss.cn，再从开发者工具（F12 → Network → 任一请求 → Request Headers 里的 Cookie）复制整段 Cookie 粘贴到下面。只保存其中的登录令牌并加密，界面不回显明文。可添加多个账号。</div>
            <div class="nv-row" style="margin-top:10px"><span>备注</span><input id="mossLabel" placeholder="可选，如 主号" autocomplete="off"></div>
            <textarea id="mossCookie" placeholder="粘贴 create.moss.cn 的完整 Cookie" autocomplete="off"></textarea>
            <div class="row" style="margin-top:8px">
              <button class="pri" id="mossAdd">添加账号</button>
            </div>
            <div class="err" id="mossCookieErr"></div>
          </div>
        </div>
      </div>
    </section>

    <section class="panel" id="panel-atomgit" hidden>
      <div class="grid">
        <div class="col">
          <div class="card actions">
            <button class="pri" data-run="atomgit">立即运行</button>
            <button data-refresh="atomgit">刷新</button>
            <div class="err" id="err-atomgit"></div>
          </div>
          <div class="card">
            <div class="card-head"><h2>AtomGit 账号</h2><span class="meta" id="lastRun-atomgit">—</span></div>
            <div class="list" id="list-atomgit"><div class="empty">加载中…</div></div>
          </div>
        </div>
        <div class="col">
          <div class="card">
            <div class="card-head"><h2>Cookie 配置</h2></div>
            <div class="hint">先在浏览器登录 atomgit.com，再从开发者工具（F12 → Network → 任一请求 → Request Headers 里的 Cookie）复制整段 Cookie 粘贴到下面。只保存其中的访问令牌与刷新令牌并加密，界面不回显明文。添加后会立刻跑一轮今天的每日任务（签到、分享、查看热门项目、Star）并领取积分。可添加多个账号。</div>
            <div class="nv-row" style="margin-top:10px"><span>备注</span><input id="atomgitLabel" placeholder="可选，如 主号" autocomplete="off"></div>
            <textarea id="atomgitCookie" placeholder="粘贴 atomgit.com 的完整 Cookie" autocomplete="off"></textarea>
            <div class="row" style="margin-top:8px">
              <button class="pri" id="atomgitAdd">添加账号</button>
            </div>
            <div class="err" id="atomgitCookieErr"></div>
          </div>
        </div>
      </div>
    </section>

    <section class="panel" id="panel-codearts" hidden>
      <div class="grid">
        <div class="col">
          <div class="card actions">
            <button class="pri" data-run="codearts">立即运行</button>
            <button data-refresh="codearts">刷新</button>
            <div class="err" id="err-codearts"></div>
          </div>
          <div class="card">
            <div class="card-head"><h2>CodeArts 账号</h2><span class="meta" id="lastRun-codearts">—</span></div>
            <div class="list" id="list-codearts"><div class="empty">加载中…</div></div>
          </div>
        </div>
        <div class="col">
          <div class="card">
            <div class="card-head"><h2>Cookie 配置</h2></div>
            <div class="hint">先在浏览器登录华为云 DevCloud 控制台（devcloud.cn-north-4.huaweicloud.com），再从开发者工具（F12 → Network → 任一请求 → Request Headers 里的 Cookie）复制整段 Cookie 粘贴到下面。整段 Cookie 与其中的 cftk 令牌都会加密保存，界面不回显明文。添加后会立刻领取一次今日奖励，结果直接显示在列表里。可添加多个账号。</div>
            <div class="nv-row" style="margin-top:10px"><span>备注</span><input id="codeartsLabel" placeholder="可选，如 主号" autocomplete="off"></div>
            <textarea id="codeartsCookie" placeholder="粘贴 DevCloud 的完整 Cookie" autocomplete="off"></textarea>
            <div class="row" style="margin-top:8px">
              <button class="pri" id="codeartsAdd">添加账号</button>
            </div>
            <div class="err" id="codeartsCookieErr"></div>
          </div>
        </div>
      </div>
    </section>

    <section class="panel" id="panel-netease" hidden>
      <div class="grid">
        <div class="col">
          <div class="card actions">
            <button class="pri" data-run="netease">立即签到</button>
            <button data-refresh="netease">刷新</button>
            <div class="err" id="err-netease"></div>
          </div>
          <div class="card">
            <div class="card-head"><h2>网易云账号</h2><span class="meta" id="lastRun-netease">—</span></div>
            <div class="list" id="list-netease"><div class="empty">加载中…</div></div>
          </div>
        </div>
        <div class="col">
          <div class="card">
            <div class="card-head"><h2>Cookie 配置</h2></div>
            <div class="hint">先在浏览器登录 music.163.com，再从开发者工具（F12 → Network → 任一请求 → Request Headers 里的 Cookie）复制整段 Cookie 粘贴到下面；会话只依赖其中的 MUSIC_U 字段，保存时会自动精简。Cookie 加密保存，界面不回显明文。添加后会立刻签到一次，结果直接显示在列表里。可添加多个账号。</div>
            <div class="nv-row" style="margin-top:10px"><span>备注</span><input id="neteaseLabel" placeholder="可选，如 主号" autocomplete="off"></div>
            <textarea id="neteaseCookie" placeholder="粘贴 music.163.com 的完整 Cookie" autocomplete="off"></textarea>
            <div class="row" style="margin-top:8px">
              <button class="pri" id="neteaseAdd">添加账号</button>
            </div>
            <div class="err" id="neteaseCookieErr"></div>
          </div>
        </div>
      </div>
    </section>

    <section class="panel" id="panel-v2ex" hidden>
      <div class="grid">
        <div class="col">
          <div class="card actions">
            <button class="pri" data-run="v2ex">立即签到</button>
            <button data-refresh="v2ex">刷新</button>
            <div class="err" id="err-v2ex"></div>
          </div>
          <div class="card">
            <div class="card-head"><h2>v2ex 状态</h2><span class="meta" id="lastRun-v2ex">—</span></div>
            <div class="list" id="list-v2ex"><div class="empty">加载中…</div></div>
          </div>
        </div>
        <div class="col">
          <div class="card">
            <div class="card-head"><h2>Cookie 配置</h2></div>
            <div class="hint">从浏览器开发者工具里复制 v2ex.com 的 Cookie，整段粘贴到下面。可添加多个账号，Cookie 加密保存，界面不回显明文。账号开启了两步验证时，请求 IP 变化会被要求二次验证，需要再填 TOTP 密钥（v2ex 设置 → 两步验证里展示的 Base32 密钥）自动过验证。</div>
            <div class="nv-row" style="margin-top:10px"><span>备注</span><input id="v2exLabel" placeholder="可选，如 主号" autocomplete="off"></div>
            <textarea id="v2exCookie" placeholder="复制 v2ex.com 的完整 Cookie" autocomplete="off"></textarea>
            <div class="nv-row" style="margin-top:8px"><span>TOTP 密钥</span><input id="v2exTotp" placeholder="可选，开启两步验证的账号才需要" autocomplete="off"></div>
            <div class="row" style="margin-top:8px">
              <button class="pri" id="v2exAdd">添加账号</button>
            </div>
            <div class="err" id="v2exCookieErr"></div>
          </div>
        </div>
      </div>
    </section>

    <section class="panel" id="panel-domain" hidden>
      <div class="grid">
        <div class="col">
          <div class="card actions">
            <button class="pri" data-run="domain">立即检测</button>
            <button data-refresh="domain">刷新</button>
            <div class="err" id="err-domain"></div>
          </div>
          <div class="card">
            <div class="card-head"><h2>域名可注册状态</h2><span class="meta" id="lastRun-domain">—</span></div>
            <div class="list" id="list-domain"><div class="empty">加载中…</div></div>
          </div>
        </div>
        <div class="col">
          <div class="card">
            <div class="card-head"><h2>添加域名</h2></div>
            <div class="hint">一次添加一个：填好域名点「添加域名」或按回车，保存后立刻检测一次，之后由定时任务每天检测。检测走 whois 数据源，失败会标成「检测失败」。暂时不想盯着的域名可以在列表里「停用」。</div>
            <div class="nv-row" style="margin-top:10px"><span>域名</span><input id="domainName" placeholder="example.com" autocomplete="off" spellcheck="false"></div>
            <div class="row" style="margin-top:8px">
              <button class="pri" id="domainAdd">添加域名</button>
            </div>
            <div class="err" id="domainErr"></div>
          </div>
        </div>
      </div>
    </section>
  </div>

</div>
<script>
var $ = function(s){ return document.querySelector(s); };
var PWD_KEY = 'signin-admin-pwd';
var state = { tok:'', tab:'trae', data:{ trae:null, wb:null, qoder:null, moss:null, atomgit:null, codearts:null, netease:null, v2ex:null } };

function esc(s){ return String(s==null?'':s).replace(/[&<>"]/g, function(c){
  return {'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c];
}); }
function fmt(n){ return n==null||n==='' ? '—' : String(n); }

/* 状态由服务端按当天判定（signedToday / ranToday），前端不自行推测 */
function bjToday(){
  return new Date(Date.now() + 8*3600e3).toISOString().slice(0,10);
}
function bjHour(){
  return new Date(Date.now() + 8*3600e3).getUTCHours();
}
/* 毫秒时间戳 → 北京时间 MM-DD HH:mm */
function bjClock(ms){
  return new Date(ms + 8*3600e3).toISOString().slice(5,16).replace('T',' ');
}

/* 检测时间换算成毫秒。新记录是带 +08:00 的北京时间文本；早期记录是以 Z 结尾的 UTC */
function domTimeMs(s){
  var m = /^(\\d{4})-(\\d{2})-(\\d{2})T(\\d{2}):(\\d{2}):(\\d{2})(?:\\.(\\d+))?\\s*(Z|[+-]\\d{2}:\\d{2})?$/.exec(String(s || ''));
  if(!m) return NaN;
  var ms = Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6], m[7] ? +((m[7] + '00').slice(0, 3)) : 0);
  /* 写的是 +08:00 就减掉那 8 小时，得到 UTC */
  if(m[8] && m[8] !== 'Z') ms -= (+m[8].slice(1, 3)) * 3600e3 + (+m[8].slice(4, 6)) * 60e3;
  return ms;
}

/* 「上次检测」按北京时间显示，与其它平台的运行时间同一口径 */
function domTimeText(s){
  var ms = domTimeMs(s);
  return isNaN(ms) ? '—' : bjClock(ms);
}

function tagTrae(a, now){
  if(a.signedToday) return '<span class="tag t-ok">已签</span>';
  if(a.cooldownUntil && a.cooldownUntil > now){
    return '<span class="tag t-warn">限流 ' + Math.ceil((a.cooldownUntil-now)/60000) + ' 分钟</span>';
  }
  if(a.lastState==='token_dead') return '<span class="tag t-bad">令牌失效</span>';
  if(a.lastState==='pending' && a.ranToday) return '<span class="tag t-warn">待确认</span>';
  if(a.lastState==='error' && a.ranToday) return '<span class="tag t-bad">签到失败</span>';
  if(!a.hasKeys) return '<span class="tag t-warn">缺设备密钥</span>';
  return '<span class="tag t-idle">今日未签</span>';
}
function msgTrae(a){
  if(a.signedToday) return a.lastState==='checked' ? (a.lastMsg||'') : '';
  if(a.lastState==='token_dead') return a.lastMsg || '';
  if(a.lastState==='pending' && a.ranToday) return a.lastMsg || '';
  if(a.lastState==='error' && a.ranToday) return a.lastMsg || '';
  return '';
}

function tagWb(a){
  if(a.signedToday) return '<span class="tag t-ok">已签</span>';
  if(a.lastState==='token_dead') return '<span class="tag t-bad">令牌失效</span>';
  if(a.lastState==='error' && a.ranToday) return '<span class="tag t-bad">签到失败</span>';
  return '<span class="tag t-idle">今日未签</span>';
}
function msgWb(a){
  if(a.signedToday) return a.lastState==='checked' ? (a.lastMsg||'') : '';
  if(a.lastState==='token_dead') return a.lastMsg || '';
  if(a.lastState==='error' && a.ranToday) return a.lastMsg || '';
  return '';
}

function tagQoder(a, now){
  if(a.signedToday) return '<span class="tag t-ok">已签</span>';
  if(a.cooldownUntil && a.cooldownUntil > now){
    return '<span class="tag t-warn">限流 ' + Math.ceil((a.cooldownUntil-now)/60000) + ' 分钟</span>';
  }
  if(a.lastState==='token_dead') return '<span class="tag t-bad">令牌失效</span>';
  if(a.lastState==='pending' && a.ranToday) return '<span class="tag t-warn">待确认</span>';
  if(a.lastState==='error' && a.ranToday) return '<span class="tag t-bad">签到失败</span>';
  if(a.lastState==='wait' && a.ranToday){
    return '<span class="tag t-idle">无可领</span>';
  }
  return '<span class="tag t-idle">今日未签</span>';
}
function msgQoder(a){
  if(a.signedToday) return a.lastMsg || '';
  if(a.lastState==='token_dead' || a.lastState==='error' || a.lastState==='pending' || a.lastState==='wait'){
    return a.lastMsg || '';
  }
  return '';
}

function tagMoss(a, now){
  if(a.signedToday) return '<span class="tag t-ok">已签</span>';
  if(a.cooldownUntil && a.cooldownUntil > now){
    return '<span class="tag t-warn">限流 ' + Math.ceil((a.cooldownUntil-now)/60000) + ' 分钟</span>';
  }
  if(a.lastState==='token_dead') return '<span class="tag t-bad">令牌失效</span>';
  if(a.lastState==='error' && a.ranToday) return '<span class="tag t-bad">签到失败</span>';
  return '<span class="tag t-idle">今日未签</span>';
}
/* 积分数写成和别的平台一样的样子：整数不带小数（50），有小数时最多两位（12.5） */
function creditText(n){
  return String(Math.round(n * 100) / 100);
}
function msgMoss(a){
  /* 没带刷新令牌的账号要一直看得见这件事：没有更要紧的消息时单独显示，有就接在后面 */
  var noRefresh = a.hasRefresh ? '' : '未提供刷新令牌，访问令牌到期后需重新粘贴';
  /* 当天已签的放当天签到得到的积分（写法同 WorkBuddy 的「+50 积分」），余额在「余额」列里；之后出的错不再翻出来 */
  var main = '';
  if(a.signedToday) main = (a.lastState==='checked' && a.lastCredit!=null) ? '+' + creditText(a.lastCredit) + ' 积分' : '';
  else if(a.lastState==='token_dead') main = a.lastMsg || '';
  else if((a.lastState==='error' || a.lastState==='rate') && a.ranToday) main = a.lastMsg || '';
  if(!main) return noRefresh;
  return noRefresh ? main + '（' + noRefresh + '）' : main;
}

/* 状态由服务端判定（signedToday / ranToday / steps），前端只负责挑一个词 */
function tagAtomgit(a, now){
  if(a.signedToday) return '<span class="tag t-ok">已完成</span>';
  if(a.cooldownUntil && a.cooldownUntil > now){
    return '<span class="tag t-warn">限流 ' + Math.ceil((a.cooldownUntil-now)/60000) + ' 分钟</span>';
  }
  if(a.lastState==='token_dead') return '<span class="tag t-bad">令牌失效</span>';
  if(a.ranToday){
    var st = a.steps || [];
    var on = st.some(function(x){ return x.state==='done' || x.state==='already'; });
    var bad = st.some(function(x){ return x.state==='fail'; });
    if(on && bad) return '<span class="tag t-warn">部分完成</span>';
    if(bad) return '<span class="tag t-bad">签到失败</span>';
  }
  return '<span class="tag t-idle">今日未做</span>';
}
function msgAtomgit(a){
  /* 没带刷新令牌的账号要一直看得见这件事：没有更要紧的消息时单独显示，有就接在后面 */
  var noRefresh = a.hasRefresh ? '' : '未提供刷新令牌，访问令牌到期后需重新粘贴';
  /* 状态下方只写需要注意的事：整轮没跑起来的原因，或者哪一步失败了。
     到账总数在「今日」列里、余额在「余额」列里，这里不再重复 */
  var main = '';
  if(a.lastState==='token_dead' || a.lastState==='rate') main = a.lastMsg || '';
  else if(a.ranToday){
    var failed = (a.steps || []).filter(function(s){ return s.state==='fail'; }).map(function(s){ return s.msg; });
    main = failed.length ? failed.join('；') : (a.lastState==='error' ? a.lastMsg || '' : '');
  }
  if(!main) return noRefresh;
  return noRefresh ? main + '（' + noRefresh + '）' : main;
}
var STEP_NAME = { signin:'签到', share:'分享', view:'查看热门', star:'Star' };
/* 四个任务步骤各一枚标记：绿色是完成，红色是失败，划掉是平台没有这个任务；今天还没跑过的只显示灰色 */
function stepsHtml(a){
  var stale = !a.ranToday;
  var chips = (a.steps || []).filter(function(s){ return STEP_NAME[s.key]; }).map(function(s){
    var cls = s.state==='absent' ? 's-off' : stale ? '' : (s.state==='done' || s.state==='already') ? 's-on' : s.state==='fail' ? 's-bad' : '';
    var title = stale || s.state==='pending' ? '今天还没有执行到这一步' : s.msg;
    return '<span class="step ' + cls + '" title="' + esc(title) + '">' + STEP_NAME[s.key] + '</span>';
  }).join('');
  if(!chips.length) return '—';
  /* 列头已经是「今日」，这里只写到账数值，写法同别的平台的「+N 积分」 */
  return '<div class="steps">' + chips + '</div>' + (a.gainedToday ? '<div class="gain">+' + a.gainedToday + ' 积分</div>' : '');
}

function api(path, opts){
  opts = opts || {};
  return fetch(path, {
    method: opts.method || 'GET',
    body: opts.body,
    headers: { 'Content-Type':'application/json', 'X-Admin-Token': state.tok }
  }).then(function(res){
    return res.json().catch(function(){ return { error:'响应无法解析' }; }).then(function(data){
      if(res.status === 401){
        var msg = data.error || '登录已失效，请重新登录';
        logout(msg);
        throw new Error(msg);
      }
      if(!res.ok) throw new Error(data.error || ('HTTP ' + res.status));
      return data;
    });
  });
}

function setLoginErr(m){ $('#loginErr').textContent = m ? String(m) : ''; }
function showErr(p, e){ $('#err-' + p).textContent = e ? String(e.message || e) : ''; }

/* ---------------- 启用与停用 ---------------- */

/* 停用的账号不参与任何运行，列表里置灰显示。列表响应里没有 enabled 字段时按启用处理 */
function isOff(a){
  return a.enabled === false;
}
function isOn(a){
  return a.enabled !== false;
}
var TAG_OFF = '<span class="tag t-idle">已停用</span>';

function rowOpen(a){
  return isOff(a) ? '<tr class="off">' : '<tr>';
}

/* 状态单元格：停用时只写「已停用」，今日状态与上次运行的原因都不再显示 */
function stateCellHtml(a, tag, msg){
  var off = isOff(a);
  return '<td class="st" data-label="状态">' + (off ? TAG_OFF : tag)
    + (!off && msg ? '<div class="hint" style="margin:2px 0 0">' + esc(msg) + '</div>' : '') + '</td>';
}

/* 操作列：「停用 / 启用」加「删除」。按钮文字是点了之后变成的状态；切换可逆，不弹确认 */
function opsHtml(p, a){
  var off = isOff(a);
  var toggle = '<button class="tg" data-toggle="' + p + '|' + esc(a.id) + '|' + (off ? '1' : '0') + '" title="' + (off ? '重新参与定时任务与手动运行' : '不再参与任何运行，账号与凭据都保留') + '">' + (off ? '启用' : '停用') + '</button>';
  return '<td class="ops" data-label="操作">' + toggle + '<button data-del="' + p + '|' + esc(a.id) + '">删除</button></td>';
}

/* 域名列表的操作列同理，只是走域名自己的接口；域名里可能出现各种字符，不拼成一段，另用 data-next 表示点了之后的状态 */
function domOpsHtml(x){
  var off = isOff(x);
  var toggle = '<button class="tg" data-dom-toggle="' + esc(x.name) + '" data-next="' + (off ? '1' : '0') + '" title="' + (off ? '重新参与定时检测与「立即检测」' : '不再参与任何检测，域名与检测结果都保留') + '">' + (off ? '启用' : '停用') + '</button>';
  return '<td class="ops" data-label="操作">' + toggle + '<button data-del-dom="' + esc(x.name) + '">移除</button></td>';
}

/* 添加一个域名：成功后清空输入并刷新列表；失败时原因显示在输入框下方，输入保留着好改正 */
function addDomain(){
  var btn = $('#domainAdd'), input = $('#domainName');
  var name = input.value.trim();
  $('#domainErr').textContent = '';
  if(!name){ $('#domainErr').textContent = '请填写域名'; return Promise.resolve(); }
  btn.disabled = true; btn.textContent = '添加中…';
  return api('/domain/api/add', { method:'POST', body: JSON.stringify({ name:name }) })
    .then(function(d){
      input.value = '';
      toast('已添加 ' + ((d.domain && d.domain.name) || name));
      return load('domain');
    })
    .catch(function(e){ $('#domainErr').textContent = String(e.message || e); })
    .then(function(){ btn.disabled = false; btn.textContent = '添加域名'; });
}

/* 域名列表的「移除」与「停用 / 启用」，每次渲染后重新绑定 */
function bindDomainOps(){
  document.querySelectorAll('[data-del-dom]').forEach(function(b){
    b.onclick = function(){
      var name = b.dataset.delDom;
      /* 先问清楚再删：确认框在页面内，不用浏览器原生的；取消就什么都不做 */
      return askConfirm({
          title:'移除域名',
          body:'移除后不再检测这个域名，它的检测结果会一并清除。',
          note:'域名：' + name,
          okText:'移除',
          danger:true })
        .then(function(yes){
          if(!yes) return;
          return api('/domain/api/remove', { method:'POST', body: JSON.stringify({ name:name }) })
            .then(function(){
              /* 按钮下方还挂着它的检测失败提示时一并去掉：这个域名已经不在列表里了。其它域名的提示照旧 */
              showErr('domain', $('#err-domain').textContent.split('\\n').filter(function(line){ return line.indexOf(name + ': ') !== 0; }).join('\\n'));
              return load('domain');
            })
            .catch(function(e){ showErr('domain', e); });
        });
    };
  });

  document.querySelectorAll('[data-dom-toggle]').forEach(function(b){
    b.onclick = function(){
      var next = b.dataset.next === '1';
      b.disabled = true;
      /* 不论成败都让按钮恢复可点：刷新失败时列表还是旧的，不能把人卡在一个点不动的按钮上 */
      return api('/domain/api/enabled', { method:'POST', body: JSON.stringify({ name:b.dataset.domToggle, enabled:next }) })
        .then(function(){ return load('domain'); })
        .catch(function(e){ showErr('domain', e); })
        .then(function(){ b.disabled = false; });
    };
  });
}

/* 启用中的账号里今天已签的个数，与启用中的总数：停用的不进分子也不进分母 */
function signedOf(list){
  var on = list.filter(isOn);
  return [on.filter(function(a){ return a.signedToday; }).length, on.length];
}
function ratioOf(list){
  var n = signedOf(list);
  return n[0] + '/' + n[1];
}

/* ---------------- 通知设置 ---------------- */
var toastTimer = null;
/* 页面上的提示都用它，不弹浏览器原生的框。
   kind：ok（默认，绿色对勾）、busy（进行中）、warn（注意）、err（出错；true 也算）。
   msg 是字符串或字符串数组，数组时一行一条；一律按纯文本写入，账号备注、域名这类内容不会被当成 HTML */
function toast(msg, kind){
  var el = $('#toast');
  if(!el) return;
  var type = kind === true ? 'err' : (kind || 'ok');
  var lines = Array.isArray(msg) ? msg : [msg];
  var ico = document.createElement('span');
  ico.className = 't-ico' + (type === 'busy' ? ' busy' : '');
  ico.setAttribute('aria-hidden', 'true');
  ico.textContent = type === 'ok' ? '✓' : type === 'warn' ? '!' : type === 'err' ? '✕' : '';
  var box = document.createElement('div');
  box.className = 't-msg';
  lines.forEach(function(line){
    var p = document.createElement('p');
    p.textContent = String(line == null ? '' : line);
    box.appendChild(p);
  });
  el.textContent = '';
  el.appendChild(ico);
  el.appendChild(box);
  el.className = 'toast on ' + type;
  if(toastTimer) clearTimeout(toastTimer);
  /* 出错与需要注意的多停一会儿；进行中的停到被结果替换为止；每多一行再加一点 */
  var stay = type === 'busy' ? 60000 : (type === 'err' || type === 'warn') ? 7000 : 3200;
  toastTimer = setTimeout(function(){ el.className = 'toast'; }, stay + Math.max(0, lines.length - 1) * 900);
}

function setEnable(k, v){
  var el = document.querySelector('[data-enable="' + k + '"]');
  if(el) el.checked = !!v;
}
function isEnabled(k){
  var el = document.querySelector('[data-enable="' + k + '"]');
  return el ? !!el.checked : false;
}
function showChannel(k){
  document.querySelectorAll('.nv-sec[data-channel]').forEach(function(sec){
    sec.hidden = sec.dataset.channel !== k;
  });
}

function nvOpen(){
  $('#nvModal').hidden = false;
  api('/api/notify').then(function(c){
    var tg = c.telegram || {}, qq = c.qq || {}, bk = c.bark || {}, lk = c.lark || {};
    var fs = c.feishu || {}, dt = c.dingtalk || {}, nt = c.ntfy || {};
    setEnable('telegram', tg.enabled !== false);
    $('#tgToken').value = tg.token || '';
    $('#tgChat').value = tg.chatId || '';
    setEnable('qq', qq.enabled !== false);
    $('#qqAppId').value = qq.appId || '';
    $('#qqSecret').value = qq.secret || '';
    $('#qqOpenid').value = qq.openid || '';
    if(window.renderHelperCmds) window.renderHelperCmds();
    setEnable('bark', bk.enabled !== false);
    $('#barkToken').value = bk.token || '';
    $('#barkServer').value = bk.server || '';
    setEnable('lark', lk.enabled !== false);
    $('#larkToken').value = lk.token || '';
    $('#larkSecret').value = lk.secret || '';
    setEnable('feishu', fs.enabled !== false);
    $('#feishuToken').value = fs.token || '';
    $('#feishuSecret').value = fs.secret || '';
    setEnable('dingtalk', dt.enabled !== false);
    $('#dtToken').value = dt.token || '';
    $('#dtSecret').value = dt.secret || '';
    setEnable('ntfy', nt.enabled !== false);
    $('#ntfyTopic').value = nt.token || '';
    $('#ntfyServer').value = nt.server || '';
    $('#ntfyAuth').value = nt.auth || '';
    var sel = $('#nvChannel');
    showChannel(sel ? sel.value : 'telegram');
    if(c.fromEnv) toast('当前读的是环境变量，保存后会改存到 KV', 'warn');
  }).catch(function(e){ toast(String(e.message || e), true); });
}

function nvPayload(){
  return {
    telegram: { enabled:isEnabled('telegram'), token:$('#tgToken').value.trim(), chatId:$('#tgChat').value.trim() },
    qq: { enabled:isEnabled('qq'), appId:$('#qqAppId').value.trim(), secret:$('#qqSecret').value.trim(), openid:$('#qqOpenid').value.trim() },
    bark: { enabled:isEnabled('bark'), token:$('#barkToken').value.trim(), server:$('#barkServer').value.trim() },
    lark: { enabled:isEnabled('lark'), token:$('#larkToken').value.trim(), secret:$('#larkSecret').value.trim() },
    feishu: { enabled:isEnabled('feishu'), token:$('#feishuToken').value.trim(), secret:$('#feishuSecret').value.trim() },
    dingtalk: { enabled:isEnabled('dingtalk'), token:$('#dtToken').value.trim(), secret:$('#dtSecret').value.trim() },
    ntfy: { enabled:isEnabled('ntfy'), token:$('#ntfyTopic').value.trim(), server:$('#ntfyServer').value.trim(), auth:$('#ntfyAuth').value.trim() }
  };
}

function nvSave(){
  return api('/api/notify', { method:'POST', body:JSON.stringify(nvPayload()) });
}

/* ---------------- 登录 / 登出 ---------------- */

function login(password){
  var v = String(password==null?'':password).trim();
  if(!v){ setLoginErr('请输入登录密码'); return; }
  var btn = $('#loginbtn');
  btn.disabled = true; btn.textContent = '登录中…';
  return fetch('/api/ping', { headers: { 'X-Admin-Token': v } })
    .then(function(res){
      return res.json().catch(function(){ return { error:'响应无法解析' }; }).then(function(d){
        if(!res.ok) throw new Error(d.error || ('HTTP ' + res.status));
        state.tok = v;
        localStorage.setItem(PWD_KEY, v);
        setLoginErr('');
        $('#loginView').hidden = true;
        $('#mainView').hidden = false;
        loadAll();
      });
    })
    .catch(function(e){ setLoginErr(e.message || e); })
    .then(function(){ btn.disabled = false; btn.textContent = '登录'; });
}

function logout(msg){
  stopWbQr(); stopQoderQr();
  state.tok = '';
  state.data = { trae:null, wb:null, qoder:null, moss:null, atomgit:null, codearts:null, netease:null, v2ex:null };
  localStorage.removeItem(PWD_KEY);
  $('#pwd').value = '';
  $('#list-trae').innerHTML = '<div class="empty">加载中…</div>';
  $('#list-wb').innerHTML = '<div class="empty">加载中…</div>';
  $('#list-qoder').innerHTML = '<div class="empty">加载中…</div>';
  $('#list-moss').innerHTML = '<div class="empty">加载中…</div>';
  $('#list-atomgit').innerHTML = '<div class="empty">加载中…</div>';
  $('#list-codearts').innerHTML = '<div class="empty">加载中…</div>';
  $('#statAll').textContent = '—';
  showErr('trae',''); showErr('wb',''); showErr('qoder',''); showErr('moss',''); showErr('atomgit',''); showErr('codearts',''); showErr('netease','');
  setLoginErr(msg || '');
  $('#mainView').hidden = true;
  $('#loginView').hidden = false;
}

/* ---------------- 列表渲染 ---------------- */

function lastRunOf(list){
  var times = list.map(function(a){ return a.lastRun; }).filter(Boolean).sort();
  return times.length ? times[times.length-1].replace('T',' ').slice(0,16) : (list.length ? '暂无记录' : '暂无账号');
}

function renderTrae(d){
  var box = $('#list-trae'), now = Date.now();
  state.data.trae = d;
  $('#lastRun-trae').textContent = lastRunOf(d.accounts);
  $('#cntTrae').textContent = ratioOf(d.accounts);
  if(!d.accounts.length){ box.innerHTML = '<div class="empty">还没有账号，右侧扫码添加</div>'; return; }
  box.innerHTML = '<table><thead><tr><th>备注</th><th>状态</th><th>本次</th><th>余额</th><th>累计签到</th><th>上次运行</th><th></th></tr></thead><tbody>'
    + d.accounts.map(function(a){
        /* 到账数值带单位，写法同状态下方的那句（「+50 积分」） */
        var gain = (a.lastState==='checked' && a.lastCredit!=null) ? '+' + a.lastCredit + ' 积分' : '—';
        return rowOpen(a)
          + '<td class="labcell" data-label="备注">' + labCellHtml('trae', a.id, a.label) + '</td>'
          + stateCellHtml(a, tagTrae(a, now), msgTrae(a))
          + '<td class="num" data-label="本次">' + gain + '</td>'
          + '<td class="num" data-label="余额">' + fmt(a.credits) + '</td>'
          + '<td class="num" data-label="累计签到">' + (a.totalSigned ? a.totalSigned + ' 次' : '—') + '</td>'
          + '<td class="time" data-label="上次运行">' + (a.lastRun ? esc(a.lastRun.replace('T',' ').slice(5,16)) : '—') + '</td>'
          + opsHtml('trae', a)
          + '</tr>';
      }).join('') + '</tbody></table>';
  bindDel();
}

function renderWb(d){
  var box = $('#list-wb');
  var today = bjToday();
  // WorkBuddy 的列表接口只返回 lastOkDate / lastRun，这里按当天现算今日状态
  d.accounts.forEach(function(a){
    a.signedToday = a.lastOkDate === today;
    a.ranToday = !!a.lastRun && a.lastRun.slice(0,10) === today;
  });
  state.data.wb = d;
  $('#lastRun-wb').textContent = lastRunOf(d.accounts);
  $('#cntWb').textContent = ratioOf(d.accounts);
  if(!d.accounts.length){ box.innerHTML = '<div class="empty">还没有账号，右侧扫码添加</div>'; return; }
  box.innerHTML = '<table><thead><tr><th>备注</th><th>状态</th><th>连签</th><th>余额</th><th>累计签到</th><th>上次运行</th><th></th></tr></thead><tbody>'
    + d.accounts.map(function(a){
        return rowOpen(a)
          + '<td class="labcell" data-label="备注">' + labCellHtml('wb', a.id, a.label) + '</td>'
          + stateCellHtml(a, tagWb(a), msgWb(a))
          + '<td class="num" data-label="连签">' + (a.streak==null ? '—' : a.streak + ' 天') + '</td>'
          + '<td class="num" data-label="余额">' + fmt(a.total) + '</td>'
          + '<td class="num" data-label="累计签到">' + (a.totalSigned ? a.totalSigned + ' 次' : '—') + '</td>'
          + '<td class="time" data-label="上次运行">' + (a.lastRun ? esc(a.lastRun.replace('T',' ').slice(5,16)) : '—') + '</td>'
          + opsHtml('wb', a)
          + '</tr>';
      }).join('') + '</tbody></table>';
  bindDel();
}

function renderQoder(d){
  var box = $('#list-qoder'), now = Date.now();
  state.data.qoder = d;
  $('#lastRun-qoder').textContent = lastRunOf(d.accounts);
  $('#cntQoder').textContent = ratioOf(d.accounts);
  if(!d.accounts.length){ box.innerHTML = '<div class="empty">还没有账号，点右侧「添加账号（国内版）」</div>'; return; }
  var warn = '';
  box.innerHTML = warn
    + '<table><thead><tr><th>备注</th><th>状态</th><th>本次</th><th>累计积分</th><th>累计签到</th><th>上次运行</th><th></th></tr></thead><tbody>'
    + d.accounts.map(function(a){
        var gain = (a.lastState==='checked' && a.lastCredit!=null) ? '+' + a.lastCredit + ' 积分' : '—';
        var rgn = '<span class="rgn" title="国内版 qoder.com.cn">国内版</span>';
        return rowOpen(a)
          + '<td class="labcell" data-label="备注">' + labCellHtml('qoder', a.id, a.label, rgn) + '</td>'
          + stateCellHtml(a, tagQoder(a, now), msgQoder(a))
          + '<td class="num" data-label="本次">' + gain + '</td>'
          + '<td class="num" data-label="累计积分">' + fmt(a.totalCredit) + '</td>'
          + '<td class="num" data-label="累计签到">' + (a.totalSigned ? a.totalSigned + ' 次' : '—') + '</td>'
          + '<td class="time" data-label="上次运行">' + (a.lastRun ? esc(a.lastRun.replace('T',' ').slice(5,16)) : '—') + '</td>'
          + opsHtml('qoder', a)
          + '</tr>';
      }).join('') + '</tbody></table>';
  bindDel();
}



function renderMoss(d){
  var box = $('#list-moss'), now = Date.now();
  state.data.moss = d;
  $('#lastRun-moss').textContent = lastRunOf(d.accounts);
  $('#cntMoss').textContent = ratioOf(d.accounts);
  if(!d.accounts.length){ box.innerHTML = '<div class="empty">还没有账号，右侧粘贴 Cookie 添加</div>'; return; }
  /* 「累计签到」与其它平台一样放在余额之后；这里的累计是本系统替它签到的次数，不是积分，所以写明 */
  box.innerHTML = '<table><thead><tr><th>备注</th><th>状态</th><th>余额</th><th>累计签到</th><th>上次运行</th><th></th></tr></thead><tbody>'
    + d.accounts.map(function(a){
        /* 余额是钱包接口返回的积分，拿到过就显示；加载列表时会刷新成最新的值 */
        var bal = a.credits!=null ? a.credits.toFixed(2) : '—';
        return rowOpen(a)
          + '<td class="labcell" data-label="备注">' + labCellHtml('moss', a.id, a.label) + '</td>'
          + stateCellHtml(a, tagMoss(a, now), msgMoss(a))
          + '<td class="num" data-label="余额">' + bal + '</td>'
          + '<td class="num" data-label="累计签到">' + (a.totalSigned ? a.totalSigned + ' 次' : '—') + '</td>'
          + '<td class="time" data-label="上次运行">' + (a.lastRun ? esc(a.lastRun.replace('T',' ').slice(5,16)) : '—') + '</td>'
          + opsHtml('moss', a)
          + '</tr>';
      }).join('') + '</tbody></table>';
  bindDel();
}

function renderAtomgit(d){
  var box = $('#list-atomgit'), now = Date.now();
  state.data.atomgit = d;
  $('#lastRun-atomgit').textContent = lastRunOf(d.accounts);
  $('#cntAtomgit').textContent = ratioOf(d.accounts);
  if(!d.accounts.length){ box.innerHTML = '<div class="empty">还没有账号，右侧粘贴 Cookie 添加</div>'; return; }
  box.innerHTML = '<table><thead><tr><th>备注</th><th>状态</th><th>今日</th><th>余额</th><th>累计签到</th><th>上次运行</th><th></th></tr></thead><tbody>'
    + d.accounts.map(function(a){
        /* 余额是平台返回的积分，拿到过就显示 */
        var bal = a.credits!=null ? a.credits : '—';
        return rowOpen(a)
          + '<td class="labcell" data-label="备注">' + labCellHtml('atomgit', a.id, a.label) + '</td>'
          + stateCellHtml(a, tagAtomgit(a, now), msgAtomgit(a))
          + '<td data-label="今日">' + stepsHtml(a) + '</td>'
          + '<td class="num" data-label="余额">' + bal + '</td>'
          + '<td class="num" data-label="累计签到">' + (a.totalSigned ? a.totalSigned + ' 次' : '—') + '</td>'
          + '<td class="time" data-label="上次运行">' + (a.lastRun ? esc(a.lastRun.replace('T',' ').slice(5,16)) : '—') + '</td>'
          + opsHtml('atomgit', a)
          + '</tr>';
      }).join('') + '</tbody></table>';
  bindDel();
}

function renderCodearts(d){
  var box = $('#list-codearts');
  state.data.codearts = d;
  $('#lastRun-codearts').textContent = lastRunOf(d.accounts);
  $('#cntCodearts').textContent = ratioOf(d.accounts);
  if(!d.accounts.length){ box.innerHTML = '<div class="empty">还没有账号，右侧粘贴 Cookie 添加</div>'; return; }
  box.innerHTML = '<table><thead><tr><th>备注</th><th>状态</th><th>余额</th><th>累计签到</th><th>上次运行</th><th></th></tr></thead><tbody>'
    + d.accounts.map(function(a){
        return rowOpen(a)
          + '<td class="labcell" data-label="备注">' + labCellHtml('codearts', a.id, a.label) + '</td>'
          + stateCellHtml(a, tagCodearts(a), a.lastMsg || '')
          + '<td class="num" data-label="余额">' + (a.credits!=null ? a.credits : '—') + '</td>'
          + '<td class="num" data-label="累计签到">' + (a.totalSigned ? a.totalSigned + ' 次' : '—') + '</td>'
          + '<td class="time" data-label="上次运行">' + (a.lastRun ? esc(a.lastRun.replace('T',' ').slice(5,16)) : '—') + '</td>'
          + opsHtml('codearts', a)
          + '</tr>';
      }).join('') + '</tbody></table>';
  bindDel();
}

/* CodeArts 的状态词：服务端给 signedToday 与 lastState，前端只负责挑一个词 */
function tagCodearts(a){
  if(a.signedToday) return '<span class="tag t-ok">已签</span>';
  if(a.lastState==='token_dead') return '<span class="tag t-bad">Cookie 失效</span>';
  if(a.lastState==='error') return '<span class="tag t-bad">失败</span>';
  if(a.lastState==='skipped') return '<span class="tag t-ok">今日已完成</span>';
  return '<span class="tag t-idle">今日未做</span>';
}

/* 网易云的列表渲染与状态词：结构与 CodeArts 一致，少一列余额 */
function renderNetease(d){
  var box = $('#list-netease');
  state.data.netease = d;
  $('#lastRun-netease').textContent = lastRunOf(d.accounts);
  $('#cntNetease').textContent = ratioOf(d.accounts);
  if(!d.accounts.length){ box.innerHTML = '<div class="empty">还没有账号，右侧粘贴 Cookie 添加</div>'; return; }
  box.innerHTML = '<table><thead><tr><th>备注</th><th>状态</th><th>余额</th><th>累计签到</th><th>上次运行</th><th></th></tr></thead><tbody>'
    + d.accounts.map(function(a){
        return rowOpen(a)
          + '<td class="labcell" data-label="备注">' + labCellHtml('netease', a.id, a.label) + '</td>'
          + stateCellHtml(a, tagNetease(a), a.lastMsg || '')
          + '<td class="num" data-label="余额">' + (a.yunbei!=null ? a.yunbei : '—') + '</td>'
          + '<td class="num" data-label="累计签到">' + (a.totalSigned ? a.totalSigned + ' 次' : '—') + '</td>'
          + '<td class="time" data-label="上次运行">' + (a.lastRun ? esc(a.lastRun.replace('T',' ').slice(5,16)) : '—') + '</td>'
          + opsHtml('netease', a)
          + '</tr>';
      }).join('') + '</tbody></table>';
  bindDel();
}

/* 网易云的状态词：与 CodeArts 同款，服务端给 signedToday 与 lastState */
function tagNetease(a){
  if(a.signedToday) return '<span class="tag t-ok">已签</span>';
  if(a.lastState==='token_dead') return '<span class="tag t-bad">登录失效</span>';
  if(a.lastState==='error') return '<span class="tag t-bad">失败</span>';
  if(a.lastState==='skipped') return '<span class="tag t-ok">今日已完成</span>';
  return '<span class="tag t-idle">今日未做</span>';
}

/* 备注单元格：名字 + 常驻铅笔，点哪个都能就地改名；extra 用来插版本小标 */
function labCellHtml(p, id, label, extra){
  var k = 'data-rename="' + p + '|' + esc(id) + '" data-name="' + esc(label) + '"';
  return '<span class="lab-wrap">'
    + '<span class="lab" ' + k + ' title="点击修改备注">' + esc(label) + '</span>'
    + (extra || '')
    + '<button class="pen" type="button" ' + k + ' title="修改备注" aria-label="修改备注">'
    + '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 20h3.6L19 8.6a2.2 2.2 0 0 0-3.1-3.1L4.5 16.9V20z"/></svg>'
    + '</button></span>';
}

/* 就地改名：把单元格换成输入框，回车/失焦保存，Esc 放弃 */
function startRename(el){
  var td = el.closest('td');
  if(!td || td.querySelector('.lab-edit')) return;
  var parts = el.dataset.rename.split('|');
  var p = parts[0], id = parts[1], old = el.dataset.name || '';
  var chip = td.querySelector('.rgn');            // 取消编辑时要把版本小标还原回去
  var extra = chip ? chip.outerHTML : '';
  td.innerHTML = '<input class="lab-edit" maxlength="40" aria-label="备注" ' +
                 'title="回车保存，Esc 取消" value="' + esc(old) + '">';
  var input = td.querySelector('.lab-edit');
  input.focus();
  input.select();

  var done = false;
  function restore(){ td.innerHTML = labCellHtml(p, id, old, extra); bindDel(); }
  function finish(save){
    if(done) return;
    done = true;
    var v = input.value.trim();
    if(!save || !v || v === old){ restore(); return; }
    input.disabled = true;
    var url = API_URL.rename[p];
    api(url, { method:'POST', body: JSON.stringify({ id:id, label:v }) })
      .then(function(){ return load(p); })
      .catch(function(e){ showErr(p, e); restore(); });
  }
  input.addEventListener('keydown', function(ev){
    if(ev.key === 'Enter'){ ev.preventDefault(); finish(true); }
    else if(ev.key === 'Escape'){ ev.preventDefault(); finish(false); }
  });
  input.addEventListener('blur', function(){ finish(true); });
}

function bindDel(){
  document.querySelectorAll('[data-del]').forEach(function(b){
    b.onclick = function(){
      var parts = b.dataset.del.split('|');
      var p = parts[0], id = parts[1];
      /* 把要删的账号点名出来：平台与这一行的备注 */
      var row = b.closest ? b.closest('tr') : null;
      var lab = row ? row.querySelector('.lab') : null;
      return askConfirm({
          title:'删除账号',
          body:'删除后这个账号的登录凭据与签到记录会一并清除，之后要重新添加。',
          note:(API_URL.name[p] || p) + '：' + (lab ? lab.textContent : id),
          okText:'删除',
          danger:true })
        .then(function(yes){
          if(!yes) return;
          var url = API_URL.remove[p];
          return api(url, { method:'POST', body: JSON.stringify({ id:id }) })
            .then(function(){ return load(p); })
            .catch(function(e){ showErr(p, e); });
        });
    };
  });

  /* 停用 / 启用：可逆，不弹确认。成功后重新加载该平台的列表；失败时把原因显示在该平台，按钮恢复可点 */
  document.querySelectorAll('[data-toggle]').forEach(function(b){
    b.onclick = function(){
      var parts = b.dataset.toggle.split('|');
      var p = parts[0], id = parts[1], next = parts[2] === '1';
      b.disabled = true;
      api('/api/account/enabled', { method:'POST', body: JSON.stringify({ platform:p, id:id, enabled:next }) })
        .then(function(){ return load(p); })
        .catch(function(e){ showErr(p, e); b.disabled = false; });
    };
  });

  document.querySelectorAll('[data-rename]').forEach(function(el){
    el.onclick = function(ev){ ev.stopPropagation(); startRename(el); };
  });
}

function renderV2ex(d){
  var box = $('#list-v2ex');
  state.data.v2ex = d;
  var list = d.accounts || [];
  $('#cntV2ex').textContent = ratioOf(list);
  var times = list.map(function(a){ return a.lastRun; }).filter(Boolean).sort();
  $('#lastRun-v2ex').textContent = times.length ? times[times.length-1].replace('T',' ').slice(5,16) : '—';
  if(!list.length){
    box.innerHTML = '<div class="empty">还没有账号，点右侧添加</div>';
    return;
  }
  box.innerHTML = '<table><thead><tr><th>备注</th><th>状态</th><th>余额</th><th>累计签到</th><th>上次运行</th><th></th></tr></thead><tbody>'
    + list.map(function(a){
        var tag = a.signedToday ? '<span class="tag t-ok">已签</span>' : '<span class="tag t-idle">今日未签</span>';
        var bal = a.gold == null ? '—' : a.gold + ' 金 ' + (a.copper == null ? '—' : a.copper) + ' 铜';
        return rowOpen(a)
          + '<td class="labcell" data-label="备注">' + labCellHtml('v2ex', a.id, a.label) + '</td>'
          + stateCellHtml(a, tag, a.lastMsg)
          + '<td class="num" data-label="余额">' + bal + '</td>'
          + '<td class="num" data-label="累计签到">' + (a.totalSigned ? a.totalSigned + ' 次' : '—') + '</td>'
          + '<td class="time" data-label="上次运行">' + (a.lastRun ? esc(a.lastRun.replace('T',' ').slice(5,16)) : '—') + '</td>'
          + opsHtml('v2ex', a)
          + '</tr>';
      }).join('') + '</tbody></table>';
  bindDel();
}

function renderDomain(d){
  var box = $('#list-domain');
  state.data.domain = d;
  var list = d.domains || [];
  /* 数字只算启用中的域名：分子是其中可注册的个数，停用的不进分子也不进分母 */
  var on = list.filter(isOn);
  $('#cntDomain').textContent = on.filter(function(x){ return x.available === true; }).length + '/' + on.length;
  /* 卡片右上角是最近一次检测的时间：新旧两种写法混在一起时按换算后的时刻取最晚的 */
  var times = list.map(function(x){ return domTimeMs(x.checkedAt); }).filter(function(ms){ return !isNaN(ms); });
  $('#lastRun-domain').textContent = times.length ? bjClock(Math.max.apply(null, times)) : '—';

  if(!list.length){
    box.innerHTML = '<div class="empty">还没有域名，在右侧添加一个</div>';
    return;
  }
  box.innerHTML = '<table><thead><tr><th>域名</th><th>状态</th><th>EPP 状态</th><th>到期时间</th><th>上次检测</th><th></th></tr></thead><tbody>'
    + list.map(function(x){
        var tag, hint = '';
        if(x.available === true){
          tag = '<span class="tag t-ok">可注册</span>';
        }else if(x.preDelete){
          tag = '<span class="tag t-warn">预删除</span>';
          hint = '即将被释放，可抢注';
        }else if(x.available === false){
          tag = '<span class="tag t-idle">已注册</span>';
        }else if(x.error){
          tag = '<span class="tag t-bad">检测失败</span>';
          hint = x.error;
        }else{
          tag = '<span class="tag t-warn">未检测</span>';
        }
        // EPP 状态是一串码，界面上只显示第一个，完整内容放 title
        var epp = x.status ? String(x.status).split(',')[0].replace(/\\s*https?:\\/\\/\\S+/, '') : '';
        /* 停用的域名：状态列只写「已停用」，整行置灰；EPP 状态、到期时间与上次检测时间照旧 */
        return rowOpen(x)
          + '<td class="labcell" data-label="域名">' + esc(x.name) + '</td>'
          + stateCellHtml(x, tag, hint)
          + '<td class="num" data-label="EPP 状态">' + (epp ? '<span title="' + esc(x.status) + '">' + esc(epp) + '</span>' : '—') + '</td>'
          + '<td class="num" data-label="到期时间">' + (x.expdate ? esc(x.expdate) : '—') + '</td>'
          + '<td class="time" data-label="上次检测">' + esc(domTimeText(x.checkedAt)) + '</td>'
          + domOpsHtml(x)
          + '</tr>';
      }).join('') + '</tbody></table>';

  bindDomainOps();
}

function renderStat(){
  var loaded = ['trae','wb','qoder','moss','atomgit','codearts','netease'].filter(function(k){ return state.data[k]; });
  if(!loaded.length){ $('#statAll').textContent = '—'; return; }
  var all = [];
  loaded.forEach(function(k){ all = all.concat(state.data[k].accounts || []); });
  /* 顶栏合计同样只算启用中的账号 */
  var n = signedOf(all);
  $('#statAll').textContent = n[0] + ' / ' + n[1];
}

/* ---------------- 加载与签到 ---------------- */

var API_URL = {
  list:  { trae:'/trae/api/list', wb:'/wb/api/list', qoder:'/qoder/api/list', moss:'/moss/api/list', atomgit:'/atomgit/api/list', codearts:'/codearts/api/list', netease:'/netease/api/list', v2ex:'/v2ex/api/list', domain:'/domain/api/list' },
  run:   { trae:'/trae/api/run?force=1', wb:'/wb/api/run?force=1', qoder:'/qoder/api/run?force=1', moss:'/moss/api/run?force=1', atomgit:'/atomgit/api/run?force=1', codearts:'/codearts/api/run?force=1', netease:'/netease/api/run?force=1', v2ex:'/v2ex/api/run?force=1', domain:'/domain/api/run' },
  rename:{ trae:'/trae/api/rename', wb:'/wb/api/rename', qoder:'/qoder/api/rename', moss:'/moss/api/rename', atomgit:'/atomgit/api/rename', codearts:'/codearts/api/rename', netease:'/netease/api/rename', v2ex:'/v2ex/api/rename' },
  remove:{ trae:'/trae/api/accounts/remove', wb:'/wb/api/remove', qoder:'/qoder/api/remove', moss:'/moss/api/remove', atomgit:'/atomgit/api/remove', codearts:'/codearts/api/remove', netease:'/netease/api/remove', v2ex:'/v2ex/api/remove' },
  name:  { trae:'Trae', wb:'WorkBuddy', qoder:'Qoder', moss:'MoSS', atomgit:'AtomGit', codearts:'CodeArts', netease:'网易云音乐', v2ex:'v2ex' }
};

function load(p){
  return api(API_URL.list[p])
    .then(function(d){
      if(p === 'trae') renderTrae(d);
      else if(p === 'wb') renderWb(d);
      else if(p === 'moss') renderMoss(d);
      else if(p === 'atomgit') renderAtomgit(d);
      else if(p === 'codearts') renderCodearts(d);
      else if(p === 'netease') renderNetease(d);
      else if(p === 'v2ex') renderV2ex(d);
      else if(p === 'domain') renderDomain(d);
      else renderQoder(d);
      renderStat();
      return true;
    })
    /* 不抛出：失败时把原因写进该面板的错误区，返回 false 让调用方知道这次没成 */
    .catch(function(e){ showErr(p, e); renderStat(); return false; });
}

function loadAll(){
  return Promise.all([load('trae'), load('wb'), load('qoder'), load('moss'), load('atomgit'), load('codearts'), load('netease'), load('v2ex'), load('domain')]);
}

/* ---------------- 手动刷新 ---------------- */

/* 请求再快，「刷新中…」也至少停留这么久：否则一闪而过，看起来像没反应 */
var REFRESH_BUSY_MS = 350;
/* 刷新完成后按钮短暂显示「已刷新」 */
var REFRESH_DONE_MS = 1400;

/* 用户点「刷新」：按钮走一遍 刷新中…（禁用）→ 已刷新 → 刷新。失败时原因由 load 写进该面板的错误区，按钮直接恢复 */
function refreshOne(p){
  var btns = document.querySelectorAll('[data-refresh="' + p + '"]');
  var started = Date.now();
  /* 上一轮的收尾（把「已刷新」改回「刷新」）不再生效，否则会把这一轮的「刷新中…」改回去 */
  var busy = false;
  btns.forEach(function(b){
    if(b.refreshing) busy = true;
    if(b.refreshTimer){ clearTimeout(b.refreshTimer); b.refreshTimer = null; }
  });
  /* 正在刷新时又调了一次：不重复发起请求。禁用的按钮本来也点不到，这里是保险 */
  if(busy) return Promise.resolve(false);
  btns.forEach(function(b){
    b.refreshing = true;
    if(b.dataset.idleClass === undefined) b.dataset.idleClass = b.className;
    b.disabled = true; b.textContent = '刷新中…'; b.className = b.dataset.idleClass;
  });
  var restore = function(b, ok){
    b.refreshing = false;
    b.disabled = false;
    b.className = b.dataset.idleClass;
    b.textContent = '刷新';
    if(!ok) return;
    b.textContent = '已刷新';
    b.className = (b.dataset.idleClass + ' done').trim();
    b.refreshTimer = setTimeout(function(){
      b.refreshTimer = null;
      b.textContent = '刷新';
      b.className = b.dataset.idleClass;
    }, REFRESH_DONE_MS);
  };
  return load(p)
    .then(function(ok){
      return new Promise(function(resolve){ setTimeout(resolve, Math.max(0, REFRESH_BUSY_MS - (Date.now() - started))); })
        .then(function(){ return ok; });
    })
    .then(function(ok){
      btns.forEach(function(b){ restore(b, ok); });
      return ok;
    })
    /* load 不会抛出；万一这里出了岔子，也不能把按钮永远留在「刷新中…」 */
    .catch(function(){
      btns.forEach(function(b){ restore(b, false); });
      return false;
    });
}

/* 运行中的文案按平台说：AtomGit 做的是每日任务，域名是检测，其余平台是签到 */
var RUN_BUSY = { atomgit:'运行中…', domain:'检测中…' };
function runOne(p){
  var btns = document.querySelectorAll('[data-run="' + p + '"]');
  /* 记下按钮原来的字：各面板的按钮不都叫「立即签到」，结束后要原样恢复 */
  btns.forEach(function(b){ b.disabled = true; if(!b.dataset.idle) b.dataset.idle = b.textContent; b.textContent = RUN_BUSY[p] || '签到中…'; });
  showErr(p, '');
  return api(API_URL.run[p], { method:'POST', body:'{}' })
    .then(function(d){
      if(p === 'domain'){
        var badDom = (d.results || []).filter(function(r){ return r.available === null; });
        if(badDom.length) showErr(p, badDom.map(function(r){ return r.name + ': ' + (r.error || '检测失败'); }).join('\\n'));
        return load(p);
      }
      var bad = (d.results || []).filter(function(r){ return r.state==='error' || r.state==='token_dead'; });
      if(bad.length) showErr(p, bad.map(function(r){ return r.label + ': ' + r.msg; }).join('\\n'));
      return load(p);
    })
    .catch(function(e){ showErr(p, e); })
    .then(function(){
      btns.forEach(function(b){ b.disabled = false; b.textContent = b.dataset.idle || '立即签到'; });
    });
}

function runAll(){
  var btn = $('#runAll');
  btn.disabled = true; btn.textContent = '签到中…';
  /* 全部平台的结果统一走 Toast：不写进任何单一平台的面板错误区 */
  toast('正在执行全部签到…', 'busy');
  api('/api/run-all?force=1', { method:'POST', body:'{}' })
    .then(function(d){
      var lines = [];
      ['trae','wb','qoder','moss','atomgit','codearts','netease','v2ex'].forEach(function(k){
        var r = d[k] || {};
        if(r.error){ lines.push((API_URL.name[k] || k) + ': ' + r.error); return; }
        (r.results || []).forEach(function(x){
          if(x.state==='error' || x.state==='token_dead') lines.push(x.label + ': ' + x.msg);
        });
      });
      if(lines.length) toast(lines, 'err');
      else if(d.stalled) toast('本轮未跑完：进度已停滞，将在下次调度时自动续跑', 'err');
      else if(d.pending) toast('部分签到仍在后台推进，完成后会自动发汇总通知');
      else toast('全部签到完成，各平台均无异常');
      return loadAll();
    })
    .catch(function(e){ toast(String(e.message || e), 'err'); })
    .then(function(){ btn.disabled = false; btn.textContent = '全部签到'; });
}

/* ---------------- 标签页 ---------------- */

document.querySelectorAll('.tab').forEach(function(t){
  t.onclick = function(){
    var p = t.dataset.tab;
    state.tab = p;
    document.querySelectorAll('.tab').forEach(function(x){ x.classList.toggle('on', x === t); });
    ['trae','wb','qoder','moss','atomgit','codearts','netease','v2ex','domain'].forEach(function(k){ $('#panel-' + k).hidden = p !== k; });
    /* 记到地址栏：F5 之后仍停在这个标签页 */
    history.replaceState(null, '', '#' + p);
  };
});

/* 从地址栏恢复上次选中的标签页（没有或无效时用默认的 Trae） */
(function(){
  var p = (location.hash || '').replace('#', '');
  if (['trae','wb','qoder','moss','atomgit','codearts','netease','v2ex','domain'].indexOf(p) >= 0 && p !== 'trae') {
    var t = document.querySelector('.tab[data-tab="' + p + '"]');
    if (t) t.click();
  }
})();

/* ---------------- Trae 扫码登录 ---------------- */

function startTraeQr(){
  var btn = $('#traeQr');
  var old = btn.textContent;
  btn.disabled = true; btn.textContent = '准备中…';
  $('#traeQrErr').textContent = '';
  return api('/trae/api/login/start', { method:'POST', body: '{}' })
    .then(function(d){
      var w = window.open(d.authUrl, 'trae-login', 'width=520,height=820');
      if(!w){
        $('#traeQrStatus').innerHTML = '新窗口被拦截了：<a href="' + esc(d.authUrl) + '" target="_blank" rel="noopener">点这里打开登录页</a>';
      }else{
        $('#traeQrStatus').textContent = '已打开登录页：扫码登录，页面跳到一个打不开的 127.0.0.1 地址后，复制地址栏的整段链接粘到下面。';
        /* 登录完成后弹窗就会被关掉，这时把光标送到输入框 */
        var watch = setInterval(function(){
          if(!w || w.closed){ clearInterval(watch); $('#traeQrUrl').focus(); }
        }, 1200);
      }
    })
    .catch(function(e){ $('#traeQrStatus').textContent = String(e.message || e); })
    .then(function(){ btn.disabled = false; btn.textContent = old; });
}

/** 把粘贴进来的授权链接交给后端换取令牌并绑定账号 */
function claimTrae(){
  var btn = $('#traeQrClaim');
  var url = $('#traeQrUrl').value.trim();
  if(!url || btn.disabled) return;
  $('#traeQrErr').textContent = '';
  btn.disabled = true; btn.textContent = '绑定中…';
  api('/trae/api/login/claim', { method:'POST', body: JSON.stringify({ url: url }) })
    .then(function(d){
      /* 同一个平台账号重新登录时凭据落回原记录，提示说「已更新」而不是「已保存为」 */
      $('#traeQrStatus').textContent = '登录成功，' + (d.updated ? '已更新「' + d.label + '」的登录凭据' : '已保存为「' + d.label + '」');
      $('#traeQrUrl').value = '';
      return load('trae');
    })
    .catch(function(e){ $('#traeQrErr').textContent = String(e.message || e); })
    .then(function(){ btn.disabled = false; btn.textContent = '绑定账号'; });
}

$('#traeQr').onclick = startTraeQr;

$('#traeQrClaim').onclick = claimTrae;

/* 粘上就直接绑定，省掉再点一次按钮 */
$('#traeQrUrl').addEventListener('paste', function(){
  setTimeout(function(){ if($('#traeQrUrl').value.trim()) claimTrae(); }, 0);
});

/* 回调页若与本控制台同源，子窗口会直接通知这里 */
window.addEventListener('message', function(e){
  if(e.origin !== location.origin) return;
  var d = e.data || {};
  if(d.type !== 'trae-login') return;
  if(d.ok){
    $('#traeQrStatus').textContent = '登录成功，' + (d.updated ? '已更新「' + (d.label || '') + '」的登录凭据' : '已保存为「' + (d.label || '') + '」');
    load('trae');
  }else{
    $('#traeQrStatus').textContent = '登录未完成，请重试';
  }
});

/* ---------------- WorkBuddy 扫码登录 ---------------- */

var wbState = '', wbTimer = null;
function stopWbQr(){ if(wbTimer){ clearInterval(wbTimer); wbTimer = null; } }

$('#wbQr').onclick = function(){
  stopWbQr();
  var btn = $('#wbQr');
  btn.disabled = true; btn.textContent = '获取中…';
  showErr('wb', '');

  /* 先同步开一个空窗口：官方登录页禁止被内嵌，只能整页打开；
     又因为后面要等接口返回，异步里再开窗会被弹窗拦截 */
  var win = window.open('about:blank', 'wb-login', 'width=640,height=880');

  api('/wb/api/login/start', { method:'POST', body:'{}' })
    .then(function(d){
      wbState = d.state;
      var opened = false;
      if(win && !win.closed){
        try { win.location.href = d.authUrl; opened = true; } catch(e) { opened = false; }
      }
      if(opened){
        $('#wbQrStatus').textContent = '已在新窗口打开登录页，用微信扫码并确认，本页会自动保存账号。';
      }else{
        $('#wbQrStatus').innerHTML = '新窗口被拦截了：'
          + '<a href="' + esc(d.authUrl) + '" target="_blank" rel="noopener">点这里打开登录页</a>';
      }
      btn.textContent = '添加账号';
      btn.disabled = false;

      var n = 0;
      wbTimer = setInterval(function(){
        if(n++ > 150){
          stopWbQr();
          $('#wbQrStatus').textContent = '二维码已过期，请点「添加账号」重试';
          return;
        }
        api('/wb/api/login/poll?state=' + encodeURIComponent(wbState)).then(function(r){
          if(r.status === 'ok'){
            stopWbQr();
            if(win && !win.closed){ try { win.close(); } catch(e){} }
            $('#wbQrStatus').textContent = '登录成功，' + (r.updated ? '已更新「' + r.label + '」的登录凭据' : '已保存为「' + r.label + '」');
            load('wb');
          }
        }).catch(function(e){
          stopWbQr();
          $('#wbQrStatus').textContent = String(e.message || e);
        });
      }, 2500);
    })
    .catch(function(e){
      if(win && !win.closed){ try { win.close(); } catch(err){} }
      showErr('wb', e);
      btn.textContent = '添加账号';
      btn.disabled = false;
    });
};

/* ---------------- Qoder 设备授权登录（国内版） ---------------- */

var qoderNonce = '', qoderTimer = null;
function stopQoderQr(){ if(qoderTimer){ clearInterval(qoderTimer); qoderTimer = null; } }

function bindQoderAdd(sel, region, regionName){
  var btn = $(sel);
  btn.onclick = function(){
    stopQoderQr();
    btn.disabled = true;
    var old = btn.textContent;
    btn.textContent = '获取中…';
    showErr('qoder', '');
    $('#qoderQrStatus').textContent = '正在向' + regionName + '申请设备授权…';

    /* 同步先开空窗口，避免接口返回后再开被拦截 */
    var win = window.open('about:blank', 'qoder-login', 'width=640,height=880');

    api('/qoder/api/login/start', { method:'POST', body: JSON.stringify({ region: region }) })
      .then(function(d){
        qoderNonce = d.nonce;
        var opened = false;
        if(win && !win.closed){
          try { win.location.href = d.authUrl; opened = true; } catch(e) { opened = false; }
        }
        if(opened){
          $('#qoderQrStatus').textContent = '已在新窗口打开' + regionName + '授权页，登录并确认后本页会自动保存账号。';
        }else{
          $('#qoderQrStatus').innerHTML = '新窗口被拦截了：'
            + '<a href="' + esc(d.authUrl) + '" target="_blank" rel="noopener">点这里打开' + regionName + '授权页</a>';
        }
        btn.textContent = old;
        btn.disabled = false;

        var n = 0;
        qoderTimer = setInterval(function(){
          if(n++ > 150){
            stopQoderQr();
            $('#qoderQrStatus').textContent = '授权超时，请重新点「添加账号（' + regionName + '）」';
            return;
          }
          api('/qoder/api/login/poll?nonce=' + encodeURIComponent(qoderNonce)).then(function(r){
            if(r.status === 'ok'){
              stopQoderQr();
              if(win && !win.closed){ try { win.close(); } catch(e){} }
              $('#qoderQrStatus').textContent = regionName + '登录成功，' + (r.updated ? '已更新「' + r.label + '」的登录凭据' : '已保存为「' + r.label + '」');
              load('qoder');
            }
          }).catch(function(e){
            stopQoderQr();
            $('#qoderQrStatus').textContent = String(e.message || e);
          });
        }, 2500);
      })
      .catch(function(e){
        if(win && !win.closed){ try { win.close(); } catch(err){} }
        showErr('qoder', e);
        btn.textContent = old;
        btn.disabled = false;
      });
  };
}

bindQoderAdd('#qoderAddCn', 'cn', '国内版');

/* ---------------- 事件绑定 ---------------- */

$('#loginbtn').onclick = function(){ login($('#pwd').value); };
$('#pwd').onkeydown = function(e){ if(e.key === 'Enter') login($('#pwd').value); };
/* 退出登录先确认（页面内的确认框）；登录失效时的 logout 不经过这里 */
$('#logout').onclick = function(){
  return askConfirm({ title:'退出登录', body:'退出后要重新输入登录密码才能进入控制台。', okText:'退出' })
    .then(function(yes){ if(yes) logout(''); });
};
$('#runAll').onclick = runAll;

document.querySelectorAll('[data-run]').forEach(function(b){
  b.onclick = function(){ runOne(b.dataset.run); };
});
document.querySelectorAll('[data-refresh]').forEach(function(b){
  b.onclick = function(){ refreshOne(b.dataset.refresh); };
});

/* 域名：一次添加一个，保存后立刻检测；回车同效 */
$('#domainAdd').onclick = function(){ addDomain(); };
$('#domainName').addEventListener('keydown', function(ev){ if(ev.key === 'Enter') addDomain(); });

$('#v2exAdd').onclick = function(){
  var btn = this;
  btn.disabled = true;
  $('#v2exCookieErr').textContent = '';
  api('/v2ex/api/add', { method:'POST', body:JSON.stringify({
    cookie:$('#v2exCookie').value.trim(), label:$('#v2exLabel').value.trim(), totpSecret:$('#v2exTotp').value.trim() }) })
    .then(function(){ $('#v2exCookie').value = ''; $('#v2exLabel').value = ''; $('#v2exTotp').value = ''; return load('v2ex'); })
    .catch(function(e){ $('#v2exCookieErr').textContent = String(e.message || e); })
    .then(function(){ btn.disabled = false; });
};

$('#mossAdd').onclick = function(){
  var btn = this;
  btn.disabled = true; btn.textContent = '保存并签到…';
  $('#mossCookieErr').textContent = '';
  api('/moss/api/add', { method:'POST', body:JSON.stringify({
    cookie:$('#mossCookie').value.trim(), label:$('#mossLabel').value.trim() }) })
    .then(function(d){
      $('#mossCookie').value = ''; $('#mossLabel').value = '';
      /* 保存即签到：账号一定存下了，签到没成只是这一次钱包请求没成，照实提示即可。
         同一个平台账号重新添加时凭据落回原记录，提示说「已更新」而不是「已保存为」 */
      var ok = d.state === 'checked';
      var head = d.updated ? '已更新「' + d.label + '」的登录凭据，' : '已保存为「' + d.label + '」，';
      /* 停用的账号只换凭据、不运行：不说成没签到 */
      if(d.disabled) toast(head + '账号处于停用状态，没有运行', false);
      else toast(head + (ok ? d.msg : '但签到没成功：' + (d.msg || d.state)), !ok);
      return load('moss');
    })
    .catch(function(e){ $('#mossCookieErr').textContent = String(e.message || e); })
    .then(function(){ btn.disabled = false; btn.textContent = '添加账号'; });
};

$('#atomgitAdd').onclick = function(){
  var btn = this;
  btn.disabled = true; btn.textContent = '保存并运行…';
  $('#atomgitCookieErr').textContent = '';
  api('/atomgit/api/add', { method:'POST', body:JSON.stringify({
    cookie:$('#atomgitCookie').value.trim(), label:$('#atomgitLabel').value.trim() }) })
    .then(function(d){
      $('#atomgitCookie').value = ''; $('#atomgitLabel').value = '';
      /* 保存即运行一轮：账号一定存下了，没全做成只是其中几步没成。
         提示照搬这一轮的结果说明：先点名没成功的步骤，后面是今日所得的总数与余额。
         同一个平台账号重新添加时凭据落回原记录，提示说「已更新」而不是「已保存为」 */
      var head = d.updated ? '已更新「' + d.label + '」的登录凭据，' : '已保存为「' + d.label + '」，';
      var tail = d.noRefresh ? '（未提供刷新令牌，访问令牌到期后需重新粘贴）' : '';
      var ok = d.state === 'checked' || d.state === 'skipped';
      /* 停用的账号只换凭据、不运行：不说成没成功 */
      if(d.disabled) toast(head + '账号处于停用状态，没有运行', false);
      else toast(head + (d.msg || d.state) + tail, !ok);
      return load('atomgit');
    })
    .catch(function(e){ $('#atomgitCookieErr').textContent = String(e.message || e); })
    .then(function(){ btn.disabled = false; btn.textContent = '添加账号'; });
};

$('#codeartsAdd').onclick = function(){
  var btn = this;
  btn.disabled = true; btn.textContent = '保存并领取…';
  $('#codeartsCookieErr').textContent = '';
  api('/codearts/api/add', { method:'POST', body:JSON.stringify({
    cookie:$('#codeartsCookie').value.trim(), label:$('#codeartsLabel').value.trim() }) })
    .then(function(d){
      $('#codeartsCookie').value = ''; $('#codeartsLabel').value = '';
      /* 保存即领取一轮：结果直接来自平台，没领成的原因原样提示 */
      var ok = d.state === 'checked' || d.state === 'skipped';
      toast('已保存为「' + d.label + '」，' + (d.msg || d.state), !ok);
      return load('codearts');
    })
    .catch(function(e){ $('#codeartsCookieErr').textContent = String(e.message || e); })
    .then(function(){ btn.disabled = false; btn.textContent = '添加账号'; });
};

$('#neteaseAdd').onclick = function(){
  var btn = this;
  btn.disabled = true; btn.textContent = '保存并签到…';
  $('#neteaseCookieErr').textContent = '';
  api('/netease/api/add', { method:'POST', body:JSON.stringify({
    cookie:$('#neteaseCookie').value.trim(), label:$('#neteaseLabel').value.trim() }) })
    .then(function(d){
      $('#neteaseCookie').value = ''; $('#neteaseLabel').value = '';
      /* 保存即签到一轮：结果直接来自平台，没签成的原因原样提示 */
      var ok = d.state === 'checked' || d.state === 'skipped';
      toast('已保存为「' + d.label + '」，' + (d.msg || d.state), !ok);
      return load('netease');
    })
    .catch(function(e){ $('#neteaseCookieErr').textContent = String(e.message || e); })
    .then(function(){ btn.disabled = false; btn.textContent = '添加账号'; });
};

/* 页面挂着过夜也能自动翻篇：只在日期真的变了才重新拉列表 */
var dayMark = bjToday();
setInterval(function(){
  var d = bjToday();
  if(d !== dayMark){ dayMark = d; if(state.tok) loadAll(); }
}, 60000);

var saved = localStorage.getItem(PWD_KEY);
if(saved) login(saved);
</script>

  <!-- 通知设置 -->
  <div class="nv-mask" id="nvModal" hidden>
    <div class="nv-card">
      <div class="nv-head">
        <h3>签到结果通知</h3>
        <button type="button" class="nv-x" id="nvClose">×</button>
      </div>
      <div class="nv-body">
        <div class="nv-pick">
          <label for="nvChannel">选择渠道</label>
          <select id="nvChannel">
            <option value="telegram">Telegram</option>
            <option value="qq">QQ 机器人</option>
            <option value="bark">Bark</option>
            <option value="lark">Lark</option>
            <option value="feishu">飞书</option>
            <option value="dingtalk">钉钉机器人</option>
            <option value="ntfy">ntfy</option>
          </select>
        </div>
        ${NOTIFY_FORM}
      </div>
      <div class="nv-foot">
        <button type="button" id="nvTest">发测试</button>
        <button type="button" class="pri" id="nvSave">保存</button>
      </div>
    </div>
  </div>
  <!-- 备份与迁移 -->
  <div class="nv-mask" id="bkModal" hidden>
    <div class="nv-card">
      <div class="nv-head">
        <h3>备份与迁移</h3>
        <button type="button" class="nv-x" id="bkClose">×</button>
      </div>
      <div class="nv-body">
        <section class="nv-sec bk-sec">
          <h4 class="bk-h">导出备份</h4>
          <p class="nv-tip">把全部平台的账号、通知配置和域名列表打成一个 JSON 文件。<b class="nv-warn">备份文件含全部凭据</b>，由下面的备份口令加密之后才会下载。口令不保存、也无法找回，请记牢，并妥善保管下载到的文件。</p>
          <div class="nv-row"><span>备份口令</span><input id="bkExportPwd" type="password" placeholder="至少 8 个字符，建议用密码管理器生成" autocomplete="off" aria-label="备份口令"></div>
          <div class="row"><button type="button" class="pri" id="bkExport">导出</button></div>
          <div class="err" id="bkExportErr"></div>
        </section>

        <section class="nv-sec bk-sec">
          <h4 class="bk-h">导入备份</h4>
          <p class="nv-tip"><b>合并</b>：只追加当前没有的账号，已有的账号与通知配置保持不动，域名列表取并集。<b>覆盖</b>：账号、通知配置、域名列表全部换成备份里的内容，备份之后新增的账号会被删除。</p>
          <div class="nv-row"><span>备份文件</span><input id="bkFile" type="file" accept=".json,application/json" aria-label="备份文件"></div>
          <div class="nv-row"><span>备份口令</span><input id="bkImportPwd" type="password" placeholder="导出时填的口令" autocomplete="off" aria-label="导入用的备份口令"></div>
          <div class="nv-enables">
            <label><input type="radio" name="bkMode" value="merge" checked> 合并（推荐）</label>
            <label><input type="radio" name="bkMode" value="replace"> 覆盖</label>
          </div>
          <div class="row"><button type="button" class="pri" id="bkImport">导入</button></div>
          <div class="err" id="bkImportErr"></div>
          <div class="bk-result" id="bkResult"></div>
        </section>
      </div>
    </div>
  </div>
  <!-- 确认对话框：要确认的事都走这里，不用浏览器原生的确认框 -->
  <div class="nv-mask cf-mask" id="cfMask" hidden>
    <div class="nv-card cf-card" role="alertdialog" aria-modal="true" aria-labelledby="cfTitle" aria-describedby="cfBody">
      <div class="nv-head">
        <h3 id="cfTitle">请确认</h3>
      </div>
      <div class="nv-body cf-body" id="cfBody"></div>
      <div class="nv-foot">
        <button type="button" id="cfCancel">取消</button>
        <button type="button" class="pri" id="cfOk">确定</button>
      </div>
    </div>
  </div>
  <div id="toast" class="toast" role="status" aria-live="polite"></div>
<script>
/* 通知弹窗的绑定放这里：它必须等上面的弹窗 DOM 解析完 */
(function(){
  var helperOs = (function(){
    var p = (navigator.userAgentData && navigator.userAgentData.platform) || navigator.platform || '';
    return /mac|linux/i.test(p) ? 'mac' : 'win';
  })();

  window.renderHelperCmds = function(){
    var el = document.getElementById('qqHelperCmd');
    var run = document.getElementById('qqHelperRun');
    if(el) el.textContent = (helperOs === 'mac' ? 'curl' : 'curl.exe') + ' -O ' + location.origin + '/qq/openid-helper.mjs';
    if(run) run.textContent = 'node openid-helper.mjs AppID AppSecret';
    var box = document.getElementById('qqHelperOs');
    if(box) box.querySelectorAll('button').forEach(function(b){
      b.classList.toggle('on', b.dataset.os === helperOs);
    });
    var note = document.getElementById('qqHelperNote');
    if(note){
      note.innerHTML = helperOs === 'mac'
        ? '两条<b>依次执行</b>即可（macOS / Linux 上也可以直接用 <code>&amp;&amp;</code> 连起来）。第二条里的 AppID / AppSecret 换成上面填的值，跑起来后 60 秒内给机器人发条私聊。'
        : '两条<b>分开执行</b>（PowerShell 5 不认 <code>&amp;&amp;</code>）。第二条里的 AppID / AppSecret 换成上面填的值，跑起来后 60 秒内给机器人发条私聊。';
    }
  };
  window.renderHelperCmds();

  var osBox = document.getElementById('qqHelperOs');
  if(osBox) osBox.querySelectorAll('button').forEach(function(b){
    b.onclick = function(){ helperOs = b.dataset.os; window.renderHelperCmds(); };
  });

  var chSel = document.getElementById('nvChannel');
  if(chSel) chSel.onchange = function(){ showChannel(chSel.value); };

  var open = document.getElementById('notifyOpen');
  if(open) open.onclick = nvOpen;

  var close = document.getElementById('nvClose');
  if(close) close.onclick = function(){ document.getElementById('nvModal').hidden = true; };

  var mask = document.getElementById('nvModal');
  if(mask) mask.addEventListener('click', function(ev){ if(ev.target === this) this.hidden = true; });

  document.querySelectorAll('.nv-copy[data-copy]').forEach(function(b){
    b.onclick = function(){
      var el = document.getElementById(b.dataset.copy);
      if(!el) return;
      var txt = el.value || el.textContent || '';
      var done = function(){ b.textContent = '已复制'; setTimeout(function(){ b.textContent = '复制'; }, 1400); };
      if(navigator.clipboard && navigator.clipboard.writeText){
        navigator.clipboard.writeText(txt).then(done, function(){ b.textContent = '复制失败'; });
      } else {
        if(el.select) el.select();
        try { document.execCommand('copy'); done(); } catch(e){ b.textContent = '复制失败'; }
      }
    };
  });

  var saveBtn = document.getElementById('nvSave');
  if(saveBtn) saveBtn.onclick = function(){
    saveBtn.disabled = true;
    toast('保存中…', 'busy');
    nvSave().then(function(d){
      toast(d.channels && d.channels.length
        ? '已保存，启用：' + d.channels.join(' / ')
        : '已保存，但还没有填完整启用的渠道', d.channels && d.channels.length ? 'ok' : 'warn');
    }).catch(function(e){
      toast('保存失败：' + String(e.message || e), true);
    }).then(function(){ saveBtn.disabled = false; });
  };

  var testBtn = document.getElementById('nvTest');
  if(testBtn) testBtn.onclick = function(){
    testBtn.disabled = true;
    toast('发送中…', 'busy');
    nvSave()
      .then(function(){ return api('/api/notify/test', { method:'POST', body:'{}' }); })
      .then(function(d){
        if(d.errors && d.errors.length) toast('部分失败：' + d.errors.join('；'), true);
        else toast('已发送到 ' + (d.channels || []).join(' / '));
      })
      .catch(function(e){ toast('发送失败：' + String(e.message || e), true); })
      .then(function(){ testBtn.disabled = false; });
  };
})();
</script>
<script>
/* 备份弹窗的绑定：备份口令只在输入框里过一遍，用完即清，绝不进 localStorage */
(function(){
  var NAME = { trae:'Trae', wb:'WorkBuddy', qoder:'Qoder', moss:'MoSS', atomgit:'AtomGit', codearts:'CodeArts', v2ex:'v2ex' };
  var NOTIFY = { imported:'已换成备份里的配置', kept:'保留当前配置', replaced:'已换成备份里的配置', none:'备份里没有通知配置' };
  /* 覆盖导入的确认说明：一段一行 */
  var REPLACE_WARN = [
    '覆盖导入会用备份内容替换当前的账号、通知配置与域名列表。',
    '备份之后新增的账号会被删除。',
    '确定继续吗？'
  ];

  var modal = document.getElementById('bkModal');
  var exportPwd = document.getElementById('bkExportPwd');
  var importPwd = document.getElementById('bkImportPwd');
  var fileInput = document.getElementById('bkFile');
  var exportErr = document.getElementById('bkExportErr');
  var importErr = document.getElementById('bkImportErr');
  var result = document.getElementById('bkResult');

  function close(){
    modal.hidden = true;
    exportPwd.value = '';
    importPwd.value = '';
  }

  /* 与 api() 同一套 401 与错误处理，但把响应原文留下来：导出拿到的就是文件本身 */
  function call(path, body){
    return fetch(path, {
      method:'POST',
      body:JSON.stringify(body),
      headers:{ 'Content-Type':'application/json', 'X-Admin-Token': state.tok }
    }).then(function(res){
      return res.text().then(function(text){
        var data = {};
        try { data = text ? JSON.parse(text) : {}; } catch(e){ data = {}; }
        if(res.status === 401){
          var msg = data.error || '登录已失效，请重新登录';
          close();
          logout(msg);
          throw new Error(msg);
        }
        if(!res.ok) throw new Error(data.error || ('HTTP ' + res.status));
        return { data:data, text:text, res:res };
      });
    });
  }

  function doExport(){
    var btn = document.getElementById('bkExport');
    exportErr.textContent = '';
    var pwd = exportPwd.value;
    if(Array.from(pwd).length < 8){ exportErr.textContent = '备份口令至少 8 个字符'; return; }
    btn.disabled = true; btn.textContent = '导出中…';
    call('/api/backup/export', { password:pwd })
      .then(function(r){
        var name = 'tasks-backup.json';
        var m = (r.res.headers.get('Content-Disposition') || '').match(/filename="([^"]+)"/);
        if(m) name = m[1];
        var url = URL.createObjectURL(new Blob([r.text], { type:'application/json' }));
        var a = document.createElement('a');
        a.href = url; a.download = name;
        document.body.appendChild(a); a.click(); a.remove();
        setTimeout(function(){ URL.revokeObjectURL(url); }, 2000);
        exportPwd.value = '';
        var warns = (r.data && r.data.warnings) || [];
        /* 有记录被跳过是「需要注意」，不是出错：每条提示单独一行 */
        var lines = ['已导出 ' + name + '：文件含全部凭据，请妥善保管'];
        warns.forEach(function(w){ lines.push(String(w)); });
        toast(lines, warns.length ? 'warn' : 'ok');
      })
      .catch(function(e){ exportErr.textContent = String(e.message || e); })
      .then(function(){ btn.disabled = false; btn.textContent = '导出'; });
  }

  function doImport(){
    var btn = document.getElementById('bkImport');
    importErr.textContent = '';
    result.textContent = '';
    var file = fileInput.files && fileInput.files[0];
    if(!file){ importErr.textContent = '请先选择备份文件'; return Promise.resolve(); }
    var mode = (document.querySelector('input[name="bkMode"]:checked') || {}).value;
    /* 覆盖会删数据：先用页面内的确认框说清楚删什么，取消了就什么都不做 */
    var ask = mode === 'replace'
      ? askConfirm({ title:'覆盖导入', body:REPLACE_WARN, okText:'覆盖导入', danger:true })
      : Promise.resolve(true);
    return ask.then(function(yes){
      if(!yes) return;
      btn.disabled = true; btn.textContent = '导入中…';
      return file.text()
        .then(function(text){
          /* 解析不了就原样交给接口，由它给出统一的错误原因 */
          var backup = text;
          try { backup = JSON.parse(text); } catch(e){}
          return call('/api/backup/import', { backup:backup, password:importPwd.value, mode:mode });
        })
        .then(function(r){
          var d = r.data;
          var lines = [];
          /* 按接口返回的平台逐行列出，名称表只管显示名：以后加了平台而漏改名称表，也不会少一行 */
          Object.keys(d.accounts || {}).forEach(function(p){
            var c = d.accounts[p];
            lines.push((NAME[p] || p) + '：' + (mode === 'merge' ? '新增 ' + c.added + '，跳过 ' + c.skipped : '写入 ' + c.added + '，移除 ' + c.removed));
          });
          lines.push('域名：' + (mode === 'merge' ? '新增 ' + d.domains.added + ' 个' : '已换成备份里的 ' + d.domains.imported + ' 个'));
          lines.push('通知配置：' + (NOTIFY[d.notify] || d.notify));
          result.textContent = lines.join('\\n');
          importPwd.value = '';
          toast(mode === 'merge' ? '合并导入完成' : '覆盖导入完成', 'ok');
          return loadAll();
        })
        /* 失败时不动已选的文件：改好口令直接再点一次就行 */
        .catch(function(e){ importErr.textContent = String(e.message || e); })
        .then(function(){ btn.disabled = false; btn.textContent = '导入'; });
    });
  }

  document.getElementById('backupOpen').onclick = function(){
    exportErr.textContent = '';
    importErr.textContent = '';
    result.textContent = '';
    modal.hidden = false;
  };
  document.getElementById('bkClose').onclick = close;
  modal.addEventListener('click', function(ev){ if(ev.target === this) close(); });
  document.getElementById('bkExport').onclick = doExport;
  document.getElementById('bkImport').onclick = doImport;

  /* 任何一处登录失效都会走到 logout：顺手关掉这里，别让口令留在登录页上面的弹窗里 */
  var rawLogout = window.logout;
  window.logout = function(msg){ close(); rawLogout(msg); };
})();
</script>
<script>
/* 确认对话框：要确认的事都走这里，不弹浏览器原生的确认框。askConfirm 返回 Promise，true 是用户确认了 */
var cfDone = null;
var cfBack = null;
function askConfirm(opt){
  opt = opt || {};
  var mask = document.getElementById('cfMask');
  if(!mask) return Promise.resolve(false);
  /* 同一时刻只留一个：上一个还没回答的按取消处理 */
  if(cfDone) finishConfirm(false);
  var title = document.getElementById('cfTitle');
  var body = document.getElementById('cfBody');
  var ok = document.getElementById('cfOk');
  var cancel = document.getElementById('cfCancel');
  title.textContent = opt.title || '请确认';
  body.textContent = '';
  (Array.isArray(opt.body) ? opt.body : [opt.body]).forEach(function(line){
    var p = document.createElement('p');
    p.textContent = String(line == null ? '' : line);
    body.appendChild(p);
  });
  if(opt.note){
    var note = document.createElement('p');
    note.className = 'cf-note';
    note.textContent = String(opt.note);
    body.appendChild(note);
  }
  ok.textContent = opt.okText || '确定';
  ok.className = opt.danger ? 'danger' : 'pri';
  cancel.textContent = opt.cancelText || '取消';
  /* 关掉后把焦点送回原来的地方；破坏性的操作先落在「取消」上，直接回车不会误确认 */
  cfBack = document.activeElement;
  mask.hidden = false;
  (opt.danger ? cancel : ok).focus();
  return new Promise(function(resolve){ cfDone = resolve; });
}
function finishConfirm(yes){
  var mask = document.getElementById('cfMask');
  if(mask) mask.hidden = true;
  var done = cfDone;
  cfDone = null;
  if(done) done(!!yes);
  if(cfBack){ try { cfBack.focus(); } catch(e){} }
  cfBack = null;
}
(function(){
  var mask = document.getElementById('cfMask');
  if(!mask) return;
  var cancel = document.getElementById('cfCancel');
  var ok = document.getElementById('cfOk');
  ok.onclick = function(){ finishConfirm(true); };
  cancel.onclick = function(){ finishConfirm(false); };
  /* 点遮罩按取消；Tab 只在两个按钮之间转，不会跑到后面的页面上 */
  mask.addEventListener('click', function(ev){ if(ev.target === this) finishConfirm(false); });
  mask.addEventListener('keydown', function(ev){
    if(ev.key !== 'Tab') return;
    var ring = [cancel, ok];
    var i = ring.indexOf(document.activeElement);
    ev.preventDefault();
    ring[(i + (ev.shiftKey ? -1 : 1) + ring.length) % ring.length].focus();
  });
  /* Esc 按取消：对话框没开着时不理会 */
  document.addEventListener('keydown', function(ev){
    if(ev.key === 'Escape' && cfDone){ ev.preventDefault(); finishConfirm(false); }
  });
  /* 登录失效会直接回到登录页：顺手把可能开着的确认框关掉 */
  var rawLogout = window.logout;
  window.logout = function(msg){ if(cfDone) finishConfirm(false); rawLogout(msg); };
})();
</script>



</body>
</html>`;
