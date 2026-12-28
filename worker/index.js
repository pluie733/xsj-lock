// xsj-lock · Cloudflare Worker 后端
// 绑定：KV 命名空间 LOCK；Secret：SECRET（签名密钥）、ADMIN_KEY（后台口令）
// 变量：ALLOWED_ORIGINS（逗号分隔，例如 https://myphone.pages.dev,https://myphone.com）
//       TOKEN_HOURS（令牌有效小时数，默认 72）
//       MAX_DEVICES（每个激活码允许的设备数，默认 1）
// 可选：PAYLOAD（受保护的核心脚本，只在验证通过后下发；也可以放在 KV 的 payload 键里）
//       INTEGRITY（防二改：JSON，例如 {"xsj-lock.js":"sha256…","app.js":"sha256…"}，用 tools/hash.mjs 生成；也可以放在 KV 的 integrity 键里）
//       SHARE_LIMIT（防二贩：同一个码被几台别的设备尝试后自动冻结，默认 3）

const enc = new TextEncoder();
const b64u = (buf) => btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const b64uStr = (s) => b64u(enc.encode(s));
const unb64uStr = (s) => decodeURIComponent(escape(atob(s.replace(/-/g, '+').replace(/_/g, '/'))));

async function hmac(secret, data) {
  const key = await crypto.subtle.importKey('raw', enc.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return b64u(await crypto.subtle.sign('HMAC', key, enc.encode(data)));
}
async function sign(env, payload) {
  const body = b64uStr(JSON.stringify(payload));
  return body + '.' + (await hmac(env.SECRET, body));
}
async function unsign(env, token) {
  if (typeof token !== 'string' || !token.includes('.')) return null;
  const [body, sig] = token.split('.');
  const good = await hmac(env.SECRET, body);
  if (good.length !== sig.length) return null;
  let diff = 0; for (let i = 0; i < good.length; i++) diff |= good.charCodeAt(i) ^ sig.charCodeAt(i);
  if (diff) return null;
  try { return JSON.parse(unb64uStr(body)); } catch { return null; }
}


// ---- 防二传：记录盗版网址 ----
async function recordSeen(env, host, info) {
  if (!host) return;
  host = String(host).slice(0, 120);
  const k = 'seen:' + host; const r = JSON.parse((await env.LOCK.get(k)) || 'null') || { host, first: Date.now(), n: 0, codes: [] };
  r.n++; r.last = Date.now(); r.href = String(info.href || '').slice(0, 300); r.ua = String(info.ua || '').slice(0, 160); r.why = info.why || r.why;
  if (info.code && !r.codes.includes(info.code)) r.codes = r.codes.concat(info.code).slice(-20);
  if (info.device) r.device = info.device;
  await env.LOCK.put(k, JSON.stringify(r));
}
// ---- 防二改：比对文件指纹 ----
async function expected(env) {
  const raw = env.INTEGRITY || (await env.LOCK.get('integrity'));
  if (!raw) return null; try { return JSON.parse(raw); } catch { return null; }
}
async function integrityOk(env, h) {
  const exp = await expected(env); if (!exp) return true;
  if (!h || typeof h !== 'object') return false;
  return Object.keys(exp).every(f => h[f] && h[f] === exp[f]);
}
const hostOf = (o) => { try { return new URL(o).host; } catch { return o || ''; } };

function origins(env) { return (env.ALLOWED_ORIGINS || '').split(',').map(s => s.trim()).filter(Boolean); }
function cors(env, req) {
  const o = req.headers.get('Origin') || '';
  const ok = origins(env).includes(o);
  return {
    'Access-Control-Allow-Origin': ok ? o : 'null',
    'Access-Control-Allow-Headers': 'content-type,x-admin,x-lock-token,x-lock-h',
    'Access-Control-Allow-Methods': 'GET,POST,OPTIONS',
    'Vary': 'Origin',
  };
}
const json = (env, req, data, status = 200) => new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json; charset=utf-8', ...cors(env, req) } });

function newCode() {
  const A = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  const r = crypto.getRandomValues(new Uint8Array(16));
  let s = ''; for (let i = 0; i < 16; i++) { s += A[r[i] % A.length]; if (i % 4 === 3 && i < 15) s += '-'; }
  return s; // 例：K7QD-2MXP-9RTA-HC4N
}
const normCode = (c) => String(c || '').toUpperCase().replace(/[^A-Z0-9]/g, '').replace(/(.{4})(?=.)/g, '$1-');

// 简单限流：同一 IP 每 10 分钟最多 20 次激活尝试
async function limited(env, ip) {
  const k = 'rl:' + ip; const n = parseInt((await env.LOCK.get(k)) || '0', 10);
  if (n >= 20) return true;
  await env.LOCK.put(k, String(n + 1), { expirationTtl: 600 });
  return false;
}

async function issue(env, code, device, origin) {
  const hours = parseFloat(env.TOKEN_HOURS || '72');
  return sign(env, { c: code, d: device, o: origin, exp: Date.now() + hours * 3600e3 });
}

async function checkToken(env, req, token) {
  const p = await unsign(env, token);
  if (!p) return { ok: false, why: 'bad_token' };
  if (p.exp < Date.now()) return { ok: false, why: 'expired', p };
  if (p.o !== (req.headers.get('Origin') || '')) return { ok: false, why: 'origin' };
  const rec = JSON.parse((await env.LOCK.get('code:' + p.c)) || 'null');
  if (!rec || rec.revoked) return { ok: false, why: 'revoked' };
  if (rec.until && rec.until < Date.now()) return { ok: false, why: 'code_expired' };
  if (!rec.devices.includes(p.d)) return { ok: false, why: 'device' };
  return { ok: true, p, rec };
}

export default {
  async fetch(req, env) {
    const url = new URL(req.url);
    if (req.method === 'OPTIONS' && url.pathname === '/api/beacon') return new Response(null, { headers: { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'content-type', 'Access-Control-Allow-Methods': 'POST,OPTIONS' } });
    if (req.method === 'OPTIONS') {
      if (url.pathname.startsWith('/api/admin/')) return new Response(null, { headers: { 'Access-Control-Allow-Origin': req.headers.get('Origin') || '*', 'Access-Control-Allow-Headers': 'content-type,x-admin', 'Access-Control-Allow-Methods': 'GET,POST,OPTIONS' } });
      return new Response(null, { headers: cors(env, req) });
    }
    const origin = req.headers.get('Origin') || '';
    const isAdmin = url.pathname.startsWith('/api/admin/');

    // 防二传：盗版页面上报（允许任何来源）
    if (url.pathname === '/api/beacon' && req.method === 'POST') {
      const b = await req.json().catch(() => ({}));
      if (!origins(env).includes(origin)) await recordSeen(env, hostOf(origin) || b.host, { href: b.href, ua: req.headers.get('User-Agent'), device: b.device, why: b.why || 'beacon' });
      return new Response('{"ok":true}', { headers: { 'content-type': 'application/json', 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'content-type' } });
    }

    // 非白名单域名一律拒绝，并记下这个网址（防二传）
    if (!isAdmin && url.pathname.startsWith('/api/') && !origins(env).includes(origin)) {
      let code; if (url.pathname === '/api/activate') { try { code = normCode((await req.clone().json()).code); } catch {} }
      await recordSeen(env, hostOf(origin) || 'unknown', { href: req.headers.get('Referer'), ua: req.headers.get('User-Agent'), code, why: 'origin' });
      return json(env, req, { ok: false, why: 'origin_not_allowed' }, 403);
    }

    // ---- 激活 ----
    if (url.pathname === '/api/activate' && req.method === 'POST') {
      const ip = req.headers.get('CF-Connecting-IP') || '0';
      if (await limited(env, ip)) return json(env, req, { ok: false, why: 'too_many' }, 429);
      const { code, device, h } = await req.json().catch(() => ({}));
      const c = normCode(code);
      if (!(await integrityOk(env, h))) { await recordSeen(env, hostOf(origin) + ' (被改过)', { code: c, device, why: 'modified' }); return json(env, req, { ok: false, why: 'modified' }, 403); }
      if (!c || !device || String(device).length > 80) return json(env, req, { ok: false, why: 'bad_request' }, 400);
      const rec = JSON.parse((await env.LOCK.get('code:' + c)) || 'null');
      if (!rec || rec.revoked) return json(env, req, { ok: false, why: 'invalid_code' }, 403);
      if (rec.until && rec.until < Date.now()) return json(env, req, { ok: false, why: 'code_expired' }, 403);
      const max = parseInt(env.MAX_DEVICES || '1', 10);
      if (!rec.devices.includes(device)) {
        if (rec.devices.length >= max) {
          // 防二贩：记录别的设备的尝试，达到上限自动冻结
          rec.foreign = rec.foreign || [];
          if (!rec.foreign.includes(device)) rec.foreign.push(device);
          const lim = parseInt(env.SHARE_LIMIT || '3', 10);
          if (rec.foreign.length >= lim && !rec.revoked) { rec.revoked = true; rec.autoRevoked = 'sharing'; rec.revokedAt = Date.now(); }
          await env.LOCK.put('code:' + c, JSON.stringify(rec));
          return json(env, req, { ok: false, why: rec.revoked ? 'frozen_sharing' : 'used_on_other_device' }, 403);
        }
        rec.devices.push(device); rec.firstUse = rec.firstUse || Date.now();
        if (rec.days && !rec.until) rec.until = Date.now() + rec.days * 86400e3;
        await env.LOCK.put('code:' + c, JSON.stringify(rec));
      }
      return json(env, req, { ok: true, token: await issue(env, c, device, origin), until: rec.until || null, note: rec.note || '', mark: c.slice(-4) });
    }

    // ---- 校验并续期 ----
    if (url.pathname === '/api/verify' && req.method === 'POST') {
      const { token, h } = await req.json().catch(() => ({}));
      if (!(await integrityOk(env, h))) { const pp = await unsign(env, token); await recordSeen(env, hostOf(origin) + ' (被改过)', { code: pp && pp.c, device: pp && pp.d, why: 'modified' }); return json(env, req, { ok: false, why: 'modified' }, 403); }
      const r = await checkToken(env, req, token);
      if (!r.ok && r.why !== 'expired') return json(env, req, { ok: false, why: r.why }, 403);
      if (!r.ok) { // 过期但签名有效：重新查库后续期
        const p = r.p; const rec = JSON.parse((await env.LOCK.get('code:' + p.c)) || 'null');
        if (!rec || rec.revoked || !rec.devices.includes(p.d) || p.o !== origin) return json(env, req, { ok: false, why: 'revoked' }, 403);
        if (rec.until && rec.until < Date.now()) return json(env, req, { ok: false, why: 'code_expired' }, 403);
        return json(env, req, { ok: true, token: await issue(env, p.c, p.d, origin), until: rec.until || null, note: rec.note || '', mark: p.c.slice(-4) });
      }
      return json(env, req, { ok: true, token: await issue(env, r.p.c, r.p.d, origin), until: r.rec.until || null, note: r.rec.note || '', mark: r.p.c.slice(-4) });
    }

    // ---- 受保护的核心脚本：验证通过才下发 ----
    if (url.pathname === '/api/payload') {
      const r = await checkToken(env, req, req.headers.get('x-lock-token'));
      if (!r.ok) return json(env, req, { ok: false, why: r.why }, 403);
      let h = null; try { h = JSON.parse(req.headers.get('x-lock-h') || 'null'); } catch {}
      if (!(await integrityOk(env, h))) return json(env, req, { ok: false, why: 'modified' }, 403);
      const js = env.PAYLOAD || (await env.LOCK.get('payload')) || '';
      return new Response(js, { headers: { 'content-type': 'text/javascript; charset=utf-8', 'cache-control': 'no-store', ...cors(env, req) } });
    }

    // ---- 后台 ----
    if (isAdmin) {
      if (!env.ADMIN_KEY || req.headers.get('x-admin') !== env.ADMIN_KEY) return json(env, req, { ok: false, why: 'unauthorized' }, 401);
      const adminHeaders = { 'Access-Control-Allow-Origin': origin || '*', 'Access-Control-Allow-Headers': 'content-type,x-admin', 'Access-Control-Allow-Methods': 'GET,POST,OPTIONS' };
      const aj = (d, s = 200) => new Response(JSON.stringify(d), { status: s, headers: { 'content-type': 'application/json; charset=utf-8', ...adminHeaders } });
      if (url.pathname === '/api/admin/codes' && req.method === 'POST') {
        const { n = 1, days = 0, note = '' } = await req.json().catch(() => ({}));
        const out = [];
        for (let i = 0; i < Math.min(200, Math.max(1, n)); i++) {
          const c = newCode();
          await env.LOCK.put('code:' + c, JSON.stringify({ created: Date.now(), days: +days || 0, note: String(note).slice(0, 60), devices: [], revoked: false }));
          out.push(c);
        }
        return aj({ ok: true, codes: out });
      }
      if (url.pathname === '/api/admin/revoke' && req.method === 'POST') {
        const { code, revoke = true, reset = false } = await req.json().catch(() => ({}));
        const c = normCode(code); const rec = JSON.parse((await env.LOCK.get('code:' + c)) || 'null');
        if (!rec) return aj({ ok: false, why: 'not_found' }, 404);
        rec.revoked = !!revoke; if (reset) rec.devices = [];
        await env.LOCK.put('code:' + c, JSON.stringify(rec));
        return aj({ ok: true, code: c, rec });
      }
      if (url.pathname === '/api/admin/list') {
        const list = []; let cursor;
        do {
          const r = await env.LOCK.list({ prefix: 'code:', cursor }); cursor = r.list_complete ? null : r.cursor;
          for (const k of r.keys) list.push({ code: k.name.slice(5), ...(JSON.parse((await env.LOCK.get(k.name)) || '{}')) });
        } while (cursor && list.length < 1000);
        return aj({ ok: true, list });
      }
      if (url.pathname === '/api/admin/seen') {
        const list = []; const r = await env.LOCK.list({ prefix: 'seen:' });
        for (const k of r.keys) list.push(JSON.parse((await env.LOCK.get(k.name)) || '{}'));
        list.sort((a, b) => (b.last || 0) - (a.last || 0));
        return aj({ ok: true, list });
      }
      if (url.pathname === '/api/admin/integrity' && req.method === 'POST') {
        const { files } = await req.json().catch(() => ({}));
        if (files && typeof files === 'object') await env.LOCK.put('integrity', JSON.stringify(files)); else await env.LOCK.delete('integrity');
        return aj({ ok: true, integrity: files || null });
      }
      return aj({ ok: false, why: 'not_found' }, 404);
    }

    return new Response('xsj-lock ok', { headers: { 'content-type': 'text/plain; charset=utf-8' } });
  },
};
