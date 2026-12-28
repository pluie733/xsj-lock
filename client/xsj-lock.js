/*! xsj-lock · 小手机通用锁 · MIT License
 * 用法：
 *   <script>
 *     window.XSJLOCK = {
 *       api: 'https://你的worker.workers.dev',   // 必填：后端地址
 *       name: '我的小手机',                        // 锁屏上显示的名字
 *       domains: ['myphone.pages.dev'],           // 可选：只允许在这些域名上解锁
 *       payload: true,                            // 可选：解锁后从后端加载受保护的核心脚本
 *       theme: { bg:'#fbfaf8', ink:'#2e2a33', accent:'#c94a5a', radius:18 },
 *       contact: 'QQ 群 123456 领取激活码'          // 可选：锁屏底部的提示
 *     };
 *   </script>
 *   <script src="xsj-lock.js"></script>
 *   你的代码里：XSJLock.ready().then(() => { 启动你的 app });
 */
(function () {
  'use strict';
  var C = window.XSJLOCK || {};
  var T = Object.assign({ bg: '#fbfaf8', ink: '#2e2a33', soft: '#8d8794', accent: '#c94a5a', radius: 18, font: '-apple-system,"PingFang SC","Noto Sans SC",sans-serif' }, C.theme || {});
  var KEY = 'xsjlock:' + (C.name || location.host);
  var resolveReady, readyP = new Promise(function (r) { resolveReady = r; });
  var api = (C.api || '').replace(/\/$/, '');

  // ---------- 设备编号：同时存 localStorage / cookie / IndexedDB，清掉一处还能找回 ----------
  function rid() { var a = new Uint8Array(12); crypto.getRandomValues(a); return 'D' + Array.from(a, function (b) { return ('0' + b.toString(16)).slice(-2); }).join(''); }
  function getCookie(k) { var m = document.cookie.match(new RegExp('(?:^|; )' + k + '=([^;]*)')); return m ? decodeURIComponent(m[1]) : null; }
  function setCookie(k, v) { document.cookie = k + '=' + encodeURIComponent(v) + ';path=/;max-age=' + 60 * 60 * 24 * 3650 + ';SameSite=Lax'; }
  function idb(op, val) {
    return new Promise(function (res) {
      try {
        var r = indexedDB.open('xsjlock', 1);
        r.onupgradeneeded = function () { r.result.createObjectStore('kv'); };
        r.onsuccess = function () {
          var tx = r.result.transaction('kv', op === 'get' ? 'readonly' : 'readwrite'), st = tx.objectStore('kv');
          var q = op === 'get' ? st.get('device') : st.put(val, 'device');
          q.onsuccess = function () { res(q.result || null); }; q.onerror = function () { res(null); };
        };
        r.onerror = function () { res(null); };
      } catch (e) { res(null); }
    });
  }
  function deviceId() {
    var ls = null; try { ls = localStorage.getItem(KEY + ':dev'); } catch (e) {}
    var ck = getCookie('xsjlock_dev');
    return idb('get').then(function (db) {
      var id = ls || ck || db || rid();
      try { localStorage.setItem(KEY + ':dev', id); } catch (e) {}
      setCookie('xsjlock_dev', id); idb('put', id);
      return id;
    });
  }
  function getTok() { try { return localStorage.getItem(KEY + ':tok'); } catch (e) { return null; } }
  function setTok(t) { try { t ? localStorage.setItem(KEY + ':tok', t) : localStorage.removeItem(KEY + ':tok'); } catch (e) {} }

  // ---------- 域名检查 ----------
  function domainOk() {
    if (!C.domains || !C.domains.length) return true;
    var h = location.hostname;
    return C.domains.some(function (d) { return h === d || h.endsWith('.' + d); });
  }

  // ---------- 网络 ----------
  function post(path, body) {
    return fetch(api + path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
      .then(function (r) { return r.json().catch(function () { return { ok: false, why: 'http_' + r.status }; }); })
      .catch(function () { return { ok: false, why: 'network' }; });
  }
  var WHY = {
    invalid_code: '激活码不存在或已失效', used_on_other_device: '这个激活码已经在别的设备上用过了', code_expired: '激活码已过期',
    too_many: '尝试太频繁，请十分钟后再试', origin_not_allowed: '当前网址不是正版地址，无法解锁', revoked: '授权已被收回，请重新激活',
    device: '设备信息变了，请重新激活', network: '网络连不上，请稍后再试', bad_request: '请输入激活码', expired: '授权过期，请重新激活'
  };

  // ---------- 锁屏界面 ----------
  var root;
  function css() {
    var s = document.createElement('style');
    s.textContent = '#xsjlock{position:fixed;inset:0;z-index:2147483646;background:' + T.bg + ';color:' + T.ink + ';font-family:' + T.font + ';display:flex;align-items:center;justify-content:center;padding:24px}' +
      '#xsjlock .bx{width:min(340px,100%);text-align:center}' +
      '#xsjlock .ic{width:56px;height:56px;margin:0 auto 18px;border-radius:50%;border:1.5px solid ' + T.ink + ';display:flex;align-items:center;justify-content:center}' +
      '#xsjlock h1{font-size:20px;font-weight:600;margin:0 0 6px;letter-spacing:.06em}' +
      '#xsjlock p{font-size:13px;color:' + T.soft + ';margin:0 0 22px;line-height:1.6}' +
      '#xsjlock input{width:100%;font:16px/1.2 ui-monospace,Menlo,monospace;letter-spacing:.12em;text-align:center;text-transform:uppercase;padding:14px;border-radius:' + T.radius + 'px;border:1px solid rgba(0,0,0,.15);background:#fff;color:' + T.ink + ';outline:none;box-sizing:border-box}' +
      '#xsjlock input:focus{border-color:' + T.accent + '}' +
      '#xsjlock button{width:100%;margin-top:12px;padding:14px;border:0;border-radius:' + T.radius + 'px;background:' + T.ink + ';color:' + T.bg + ';font:600 15px ' + T.font + ';letter-spacing:.2em}' +
      '#xsjlock button:disabled{opacity:.5}' +
      '#xsjlock .er{min-height:20px;font-size:12px;color:' + T.accent + ';margin-top:12px}' +
      '#xsjlock .ft{margin-top:26px;font-size:11px;color:' + T.soft + ';letter-spacing:.05em}' +
      '#xsjlock .dv{margin-top:6px;font:10px ui-monospace,Menlo,monospace;color:' + T.soft + ';opacity:.7}';
    document.head.appendChild(s);
  }
  function showLock(msg, dev) {
    if (!root) {
      css(); root = document.createElement('div'); root.id = 'xsjlock';
      root.innerHTML = '<div class="bx"><div class="ic"><svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6"><rect x="5" y="10" width="14" height="10" rx="2"/><path d="M8 10V7a4 4 0 0 1 8 0v3"/></svg></div>' +
        '<h1></h1><p>请输入激活码。一个激活码只能在一台设备上使用。</p>' +
        '<input id="xsjlock-code" placeholder="XXXX-XXXX-XXXX-XXXX" maxlength="19" autocomplete="off" autocapitalize="characters" spellcheck="false">' +
        '<button id="xsjlock-go">解 锁</button><div class="er"></div><div class="ft"></div><div class="dv"></div></div>';
      document.documentElement.appendChild(root);
      root.querySelector('h1').textContent = C.name || '小手机';
      root.querySelector('.ft').textContent = C.contact || '';
      var inp = root.querySelector('input');
      inp.addEventListener('input', function () {
        var v = inp.value.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 16);
        inp.value = v.replace(/(.{4})(?=.)/g, '$1-');
      });
      inp.addEventListener('keydown', function (e) { if (e.key === 'Enter') go(); });
      root.querySelector('button').addEventListener('click', go);
    }
    root.style.display = 'flex';
    root.querySelector('.er').textContent = msg || '';
    if (dev) root.querySelector('.dv').textContent = '设备 ' + dev.slice(1, 9).toUpperCase();
  }
  function hideLock() { if (root) root.remove(); root = null; }

  var DEV;
  function go() {
    var btn = root.querySelector('button'), code = root.querySelector('input').value;
    if (!domainOk()) { root.querySelector('.er').textContent = WHY.origin_not_allowed; return; }
    btn.disabled = true; btn.textContent = '验证中…';
    post('/api/activate', { code: code, device: DEV }).then(function (r) {
      btn.disabled = false; btn.textContent = '解 锁';
      if (r.ok) { setTok(r.token); unlocked(r); }
      else root.querySelector('.er').textContent = WHY[r.why] || ('无法解锁（' + r.why + '）');
    });
  }

  // ---------- 受保护脚本 ----------
  function loadPayload() {
    if (!C.payload) return Promise.resolve();
    return fetch(api + '/api/payload', { headers: { 'x-lock-token': getTok() || '' } })
      .then(function (r) { if (!r.ok) throw new Error('payload'); return r.text(); })
      .then(function (js) { var s = document.createElement('script'); s.textContent = js; document.body.appendChild(s); });
  }

  var timer;
  function unlocked(r) {
    loadPayload().then(function () {
      hideLock(); window.XSJLock.info = { until: r.until || null, device: DEV }; resolveReady(window.XSJLock.info);
    }).catch(function () { showLock('核心内容加载失败，请检查网络后重试', DEV); });
    clearInterval(timer);
    timer = setInterval(recheck, 6 * 3600e3); // 每 6 小时复查一次，吊销后会重新上锁
  }
  function recheck() {
    var t = getTok(); if (!t) return;
    post('/api/verify', { token: t }).then(function (r) {
      if (r.ok) setTok(r.token);
      else if (r.why !== 'network') { setTok(null); location.reload(); }
    });
  }

  function start() {
    deviceId().then(function (dev) {
      DEV = dev;
      if (!domainOk()) { showLock(WHY.origin_not_allowed, dev); return; }
      if (!api) { showLock('未配置后端地址 XSJLOCK.api', dev); return; }
      var t = getTok();
      if (!t) { showLock('', dev); return; }
      showLock('正在验证…', dev);
      post('/api/verify', { token: t }).then(function (r) {
        if (r.ok) { setTok(r.token); unlocked(r); }
        else if (r.why === 'network' && C.offlineGrace !== false) { unlocked({}); } // 断网时允许离线使用
        else { setTok(null); showLock(WHY[r.why] || '请重新激活', dev); }
      });
    });
  }

  window.XSJLock = {
    ready: function () { return readyP; },
    logout: function () { setTok(null); location.reload(); },
    recheck: recheck,
    info: null,
    version: '1.0.0'
  };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start); else start();
})();
