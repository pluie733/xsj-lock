// xsj-lock · Cloudflare Worker 后端
// 绑定：KV 命名空间 LOCK；Secret：SECRET（签名密钥）、ADMIN_KEY（后台口令）
// 变量：ALLOWED_ORIGINS（逗号分隔，例如 https://myphone.pages.dev,https://myphone.com）
//       TOKEN_HOURS（令牌有效小时数，默认 72）
//       MAX_DEVICES（每个激活码允许的设备数，默认 1）
// 可选：PAYLOAD（受保护的核心脚本，只在验证通过后下发；也可以放在 KV 的 payload 键里）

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

function origins(env) { return (env.ALLOWED_ORIGINS || '').split(',').map(s => s.trim()).filter(Boolean); }
function cors(env, req) {
  const o = req.headers.get('Origin') || '';
  const ok = origins(env).includes(o);
  return {
    'Access-Control-Allow-Origin': ok ? o : 'null',
    'Access-Control-Allow-Headers': 'content-type,x-admin,x-lock-token',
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
    if (req.method === 'OPTIONS') {
      if (url.pathname.startsWith('/api/admin/')) return new Response(null, { headers: { 'Access-Control-Allow-Origin': req.headers.get('Origin') || '*', 'Access-Control-Allow-Headers': 'content-type,x-admin', 'Access-Control-Allow-Methods': 'GET,POST,OPTIONS' } });
      return new Response(null, { headers: cors(env, req) });
    }
    const origin = req.headers.get('Origin') || '';
    const isAdmin = url.pathname.startsWith('/api/admin/');

    // 非白名单域名一律拒绝（防止被拷贝到别的域名上继续用）
    if (!isAdmin && url.pathname.startsWith('/api/') && !origins(env).includes(origin)) {
      return json(env, req, { ok: false, why: 'origin_not_allowed' }, 403);
    }

    // ---- 激活 ----
    if (url.pathname === '/api/activate' && req.method === 'POST') {
      const ip = req.headers.get('CF-Connecting-IP') || '0';
      if (await limited(env, ip)) return json(env, req, { ok: false, why: 'too_many' }, 429);
      const { code, device } = await req.json().catch(() => ({}));
      const c = normCode(code);
      if (!c || !device || String(device).length > 80) return json(env, req, { ok: false, why: 'bad_request' }, 400);
      const rec = JSON.parse((await env.LOCK.get('code:' + c)) || 'null');
      if (!rec || rec.revoked) return json(env, req, { ok: false, why: 'invalid_code' }, 403);
      if (rec.until && rec.until < Date.now()) return json(env, req, { ok: false, why: 'code_expired' }, 403);
      const max = parseInt(env.MAX_DEVICES || '1', 10);
      if (!rec.devices.includes(device)) {
        if (rec.devices.length >= max) return json(env, req, { ok: false, why: 'used_on_other_device' }, 403);
        rec.devices.push(device); rec.firstUse = rec.firstUse || Date.now();
        if (rec.days && !rec.until) rec.until = Date.now() + rec.days * 86400e3;
        await env.LOCK.put('code:' + c, JSON.stringify(rec));
      }
      return json(env, req, { ok: true, token: await issue(env, c, device, origin), until: rec.until || null, note: rec.note || '' });
    }

    // ---- 校验并续期 ----
    if (url.pathname === '/api/verify' && req.method === 'POST') {
      const { token } = await req.json().catch(() => ({}));
      const r = await checkToken(env, req, token);
      if (!r.ok && r.why !== 'expired') return json(env, req, { ok: false, why: r.why }, 403);
      if (!r.ok) { // 过期但签名有效：重新查库后续期
        const p = r.p; const rec = JSON.parse((await env.LOCK.get('code:' + p.c)) || 'null');
        if (!rec || rec.revoked || !rec.devices.includes(p.d) || p.o !== origin) return json(env, req, { ok: false, why: 'revoked' }, 403);
        if (rec.until && rec.until < Date.now()) return json(env, req, { ok: false, why: 'code_expired' }, 403);
        return json(env, req, { ok: true, token: await issue(env, p.c, p.d, origin), until: rec.until || null });
      }
      return json(env, req, { ok: true, token: await issue(env, r.p.c, r.p.d, origin), until: r.rec.until || null });
    }

    // ---- 受保护的核心脚本：验证通过才下发 ----
    if (url.pathname === '/api/payload') {
      const r = await checkToken(env, req, req.headers.get('x-lock-token'));
      if (!r.ok) return json(env, req, { ok: false, why: r.why }, 403);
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
      return aj({ ok: false, why: 'not_found' }, 404);
    }

    return new Response('xsj-lock ok', { headers: { 'content-type': 'text/plain; charset=utf-8' } });
  },
};
