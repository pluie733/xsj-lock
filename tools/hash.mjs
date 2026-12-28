// 生成防二改用的文件指纹：node tools/hash.mjs 站点目录 xsj-lock.js app.js wx.js
// 输出一段 JSON，填进 wrangler.toml 的 INTEGRITY，或者在后台「文件指纹」里粘贴保存。
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join, basename } from 'node:path';
const [dir = '.', ...files] = process.argv.slice(2);
if (!files.length) { console.error('用法：node tools/hash.mjs 站点目录 xsj-lock.js app.js …'); process.exit(1); }
const out = {};
for (const f of files) out[basename(f) === 'xsj-lock.js' ? 'xsj-lock.js' : f] = createHash('sha256').update(readFileSync(join(dir, f))).digest('hex');
console.log(JSON.stringify(out));
