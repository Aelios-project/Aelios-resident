# 发版（给维护的人）

住户设置页的「更新」装的是 git.dan9.si 上 `Aelios-project/Apt-127` **最新一个正式发布**里的三个文件。想让大家更新，就发一个版本：

```bash
git switch main && git pull
npm ci
FORGEJO_TOKEN=<有仓库写权限的令牌> node scripts/release.mjs --tag v1.2.0 --publish
```

- 仓库原名 `Aelios-resident`。没更新过的住户还去老地址查新版本，靠 Forgejo 自动跳转，所以**别再建叫这个名字的仓库**，建了它们就更新不了。
- 版本号只能往上走（`v主.次.补`），住户不装比自己旧的。
- 脚本对着本机的假 Cloudflare 跑一遍 `wrangler deploy`，原样留下它要上传的东西，不会碰真的 Cloudflare。
- `wrangler.jsonc` 里的 `code_update_strategy` 会跟着发布一起走，让住户立刻换成新代码；不写的话，正忙着的住户最多会在旧代码上再跑 5 分钟（[Cloudflare 的说明](https://developers.cloudflare.com/durable-objects/deployments/durable-objects-code-updates/)）。更新时正在写的回复会被打断。
- 签名私钥默认在 `~/.config/aelios-release/ed25519-private.pem`，公钥写在 `src/self-update.ts` 的 `RELEASE_KEYS`。**私钥丢了，所有住户都得按老办法手动更新一次才能换新钥匙**，所以要另存一份。换钥匙时先发一版把新公钥加进 `RELEASE_KEYS`（旧的先留着），下一版再用新钥匙签。
- 新版本要加新的绑定（KV、R2 之类需要先建资源的）时，一键更新装上后那个功能会缺资源，发布说明里写清楚。
