# xsj-lock · 小手机通用锁

给 web 小手机（纯前端 HTML/JS 应用）加的一把通用锁。只需引入一个脚本，再部署一个免费的 Cloudflare Worker，就有：

- **锁屏**：没激活之前整个页面被盖住，可以换成你自己的配色。
- **一码一机**：激活码第一次使用就会绑定这台设备，别的设备再用会被拒绝（每个码允许几台设备可以自己设）。
- **只认正版域名**：后端只接受白名单域名发来的请求，前端也会检查域名。整站被拷贝到别的地址上，就解不开。
- **签名令牌**：用 HMAC-SHA256 签名，改本地数据没有用。每 6 小时复查一次，在后台吊销之后，对方下次打开就会重新上锁。
- **核心代码不进静态文件（可选）**：把最关键的脚本放在后端，只有验证通过才下发。拷贝走的副本里根本没有这部分代码。
- **后台**：生成激活码（可以设有效天数和备注）、吊销、恢复、换机（清空已绑定的设备）。
- **设备编号**：同时存在 localStorage、cookie 和 IndexedDB 三个地方，清掉其中一个还能找回来。
- **防二传**：小手机被拷到别的网址后，只要有人在那里打开或者尝试激活，就会自动上报。后台的「盗版网址」里能看到网址、次数、最近时间，以及对方用过哪些码，可以直接当投诉证据。
- **防二改**：会给 `xsj-lock.js` 和你指定的文件算 SHA-256 指纹，跟后端存的正版指纹对不上就解不开。被改过的副本也会被记进盗版网址。开了 payload 的话，改过的副本也拿不到核心代码。
- **防二贩**：一个码被别的设备尝试到一定次数（默认 3 台），会自动冻结，后台标成「疑似转卖」。还可以开买家水印：屏幕上铺一层很淡的「备注 · 码尾号 · 设备号」，转卖的截图和录屏都能查到是哪个码流出去的。水印被删掉会自动补回来。

MIT 协议开源，可以随意使用和修改。

---

## 目录

```
client/xsj-lock.js   前端锁（引入这一个文件就行）
worker/index.js      后端（Cloudflare Worker + KV）
worker/wrangler.toml 部署配置
tools/hash.mjs       生成防二改用的文件指纹
admin/index.html     后台页面（可以直接用浏览器打开）
demo/index.html      接入示例
```

## 一、部署后端（大约 5 分钟）

1. 注册 Cloudflare（免费），在电脑上装好 Node.js。
2. 下载本仓库，然后在 `worker` 目录里执行：

```bash
npx wrangler login
npx wrangler kv namespace create LOCK      # 把返回的 id 填进 wrangler.toml
npx wrangler secret put SECRET             # 输入一长串随机字符（签名用，千万不要泄露）
npx wrangler secret put ADMIN_KEY          # 后台口令
```

3. 编辑 `wrangler.toml` 里的 `ALLOWED_ORIGINS`，改成你小手机的正式地址，比如 `https://myphone.pages.dev`。有好几个地址就用英文逗号隔开，结尾不要加 `/`。
4. 执行 `npx wrangler deploy`，会得到一个后端地址，形如 `https://xsj-lock.xxx.workers.dev`。

> 国内访问 `workers.dev` 可能不稳定。建议在 Worker 设置里绑定你自己的域名。

## 二、接入小手机

在小手机的 `index.html` 里，放在其他脚本前面：

```html
<script>
window.XSJLOCK = {
  api: 'https://xsj-lock.xxx.workers.dev',
  name: '我的小手机',
  domains: ['myphone.pages.dev'],
  payload: false,
  contact: '激活码请到 QQ 群 xxxx 领取',
  theme: { bg: '#fbfaf8', ink: '#2e2a33', accent: '#c94a5a', radius: 18 },
  integrity: ['app.js', 'wx.js'],   // 防二改：要校验的文件（相对网址），xsj-lock.js 自己会自动加进去
  watermark: true                   // 防二贩：买家水印；watermarkOpacity 可调淡浓，默认 0.05
};
</script>
<script src="xsj-lock.js"></script>
```

然后把你 app 的启动代码放进：

```js
XSJLock.ready().then(info => {
  startMyPhone();   // 你原来的启动函数
});
```

其他接口：`XSJLock.logout()` 退出激活，`XSJLock.recheck()` 立即复查，`XSJLock.info` 是 `{ until, device }`。

## 三、把核心代码放到后端（推荐，防扒最有效）

1. 把 app 里最关键的一段代码（比如聊天、存档的核心逻辑）单独打包成 `core.js`，并从静态文件里删掉。
2. 存进 KV：`npx wrangler kv key put --binding=LOCK payload --path=core.js`
3. 前端配置里设 `payload: true`。

这样一来，只有激活过的正版设备能拿到这段代码，扒下来的副本是残缺的。

## 四、开启防二改

每次发布新版小手机之后：

```bash
node tools/hash.mjs 你的站点目录 xsj-lock.js app.js wx.js
```

把输出的 JSON 粘贴到后台的「文件指纹」里保存（也可以写到 wrangler.toml 的 `INTEGRITY` 变量里）。文件名要和前端 `integrity` 里写的一模一样。

> 注意：更新了文件却忘了更新指纹，正版用户也会解不开。

## 五、后台

用浏览器打开 `admin/index.html`（也可以把它部署到任何地方），填入后端地址和 ADMIN_KEY，就可以：

- 批量生成激活码，最多 200 个，可以设天数和备注
- 吊销 / 恢复某个码（被自动冻结的码也在这里恢复）
- 换机：清空设备绑定，让用户在新手机上重新激活
- 查看盗版网址，保存文件指纹

## 六、说实话：它能防什么、不能防什么

- ✅ 能防：整站拷贝到别的域名（还会被记录下来）、激活码转卖或多人共用（会自动冻结，水印能追到源头）、改文件、本地改数据绕过、被吊销后继续用。
- ✅ 开了 `payload` 之后：拷贝的副本里缺核心代码，单靠改前端也跑不起来。
- ⚠️ 指纹是由前端算出来再交给后端的，所以高手可以伪造，它只能挡住普通的改版。真正可靠的是 payload：核心代码只在后端，二改版没有。
- ⚠️ 防不了：一个已经激活的人，自己把核心代码从浏览器里抠出来再分发。前端代码只要到了用户手里，就不可能 100% 保密。通用锁做的事是把破解成本抬高，并且让你能追到是哪个码、在后台吊销。
- ⚠️ 激活码只走 HTTPS 明文传输，请不要拿它当密码用。

## 接口

| 路径 | 说明 |
|---|---|
| `POST /api/activate` `{code, device}` | 激活，返回 `token` |
| `POST /api/verify` `{token}` | 校验并续期 |
| `GET /api/payload`（请求头 `x-lock-token`） | 下发受保护脚本 |
| `POST /api/admin/codes` `{n, days, note}`（请求头 `x-admin`） | 生成激活码 |
| `POST /api/admin/revoke` `{code, revoke, reset}` | 吊销 / 恢复 / 换机 |
| `GET /api/admin/list` | 列出所有激活码 |
| `POST /api/beacon` | 盗版页面上报（任何来源都能调用） |
| `GET /api/admin/seen` | 盗版网址记录 |
| `POST /api/admin/integrity` `{files}` | 保存 / 清空文件指纹 |

## License

MIT
