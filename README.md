# pi-codex-ip-retry

让 Pi 使用原生重试策略处理 ChatGPT Codex 偶发的 `Your IP is not authorized to make this request.` 错误。

```sh
pi install git:github.com/outmost9271/pi-codex-ip-retry@v0.1.0
```

已打开的会话执行 `/reload` 即可生效。只匹配内置 `openai-codex` 的这一条错误，不改变请求、网络出口或登录身份，也不自行发请求。持续出现同一错误时，Pi 达到重试上限后照常结束。

扩展在原错误后加一行 Pi 1.7.0 能识别的 `retry delay` 标记；开关、次数、指数退避及取消仍由 Pi 管理（见 `settings.json` 的 `retry`）。其他错误保持原样。已在 Pi 1.7.0 验证；升级 Pi 后可重新运行下方测试。

## 测试

在 `PATH` 中准备 `pi`，用 Node.js 22 运行 `npm test`。测试启动本地模拟上游，无需真实登录凭据，不修改个人配置。

## 卸载

```sh
pi remove git:github.com/outmost9271/pi-codex-ip-retry@v0.1.0
```
