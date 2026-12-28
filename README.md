# xsj-lock · 小手机通用锁

给 web 小手机（纯前端 HTML/JS 应用）加的一把通用锁。只需引入一个脚本，再部署一个免费的 Cloudflare Worker，就有：

- **锁屏**：没激活之前整个页面被盖住，可以换成你自己的配色。
- **一码一机**：激活码第一次使用就会绑定这台设备，别的设备再用会被拒绝（每个码允许几台设备可以自己设）。
- **只认正版域名**：后端只接受白名单域名发来的请求，前端也会检查域名。整站被拷贝到别的地址上，就解不开。
- **签名令牌**：用 HMAC-SHA256 签名，改本地数据没有用。每 6 小时复查一次，在后台吊销之后，对方下次打开就会重新上锁。
- **核心代码不进静态文件（可选）**：把最关键的脚本放在后端，只有验证通过才下发。拷贝走的副本里根本没有这部分代码。
- **后台**：生成激活码（可以设有效天数和备注）、吊销、恢复、换机（清空已绑定的设备）。
- **设备编号**：同时存在 localStorage、cookie 和 IndexedDB 三个地方，清掉其中一个还能找回来。

MIT 协议开源，可以随意使用和修改。

---

## 目录

```
client/xsj-lock.js   前端锁（引入这一个文件就行）
worker/index.js      后端（Cloudflare Worker + KV）
worker/wrangler.toml 部署配置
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
  theme: { bg: '#fbfaf8', ink: '#2e2a33', accent: '#c94a5a', radius: 18 }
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

## 四、后台

用浏览器打开 `admin/index.html`（也可以把它部署到任何地方），填入后端地址和 ADMIN_KEY，就可以：

- 批量生成激活码，最多 200 个，可以设天数和备注
- 吊销 / 恢复某个码
- 换机：清空设备绑定，让用户在新手机上重新激活

## 五、说实话：它能防什么、不能防什么

- ✅ 能防：整站拷贝到别的域名、激活码转卖或多人共用、本地改数据绕过、被吊销后继续用。
- ✅ 开了 `payload` 之后：拷贝的副本里缺核心代码，单靠改前端也跑不起来。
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

## License

MIT
