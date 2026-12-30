# Office 本机问答

在仓库根目录运行以下命令。无需安装 npm 依赖。已用 Node.js 22 和 Codex CLI 0.177.4 验证。若未登录，先运行 `codex login`。

```sh
codex login status
node prototype/office/server.mjs
```

在浏览器或 Paseo 中打开 [本机首页](http://localhost:47831/)。按 Ctrl+C 停止。若 localhost 只解析到 IPv6，可用 http://127.0.0.1:47831/ 。两个地址的浏览器存储相互独立。

## 发送前请确认

- 页面会在浏览器 localStorage 保存对话、草稿和记录。清除该站点数据可删除本地副本。能使用本机端口的其他程序也能读取静态案例或模拟请求，请勿放入机密文件。
- 发送会通过本机已登录的 Codex 调用远程模型，消耗账号额度，数据处理遵循该账号的服务设置。请先脱敏。服务不主动读取其他案例或项目文件来补充提示，也不记录问答正文。
- 发给模型的内容包括角色说明、当前任务及请求中列出的全部材料、问题、所选历史和上下文。引用一段文字不会自动排除同一任务的其他材料。
- 只有请求顶层同时传入 `"role":"secretary"` 和 `"includeSummaries":true`，才会把 context 中的工作线摘要一并发给模型。摘要可能含其他任务的进展、待决事项、记录和追问。服务只使用请求提供的摘要，不主动读取其他工作线。
- Leader 请求、未传开关、传入 false 或字符串 "true" 时，服务都会删除 context 中从行首「工作线摘要：」或「工作线摘要:」开始的内容。请将摘要放在上下文末尾。所有角色仍过滤带其他「【任务标题】」前缀的历史。自由文本和同名任务无法可靠区分，调用方应先按任务 ID 筛选。
- 每次调用都用独立临时目录，通过 stdin 输入，使用只读沙箱和临时会话，忽略用户配置及规则，禁用 shell、联网搜索、应用、插件、钩子和多代理，MCP 配置为空。遇到非文本、非推理的输出项即终止。CLI 仍可能维护登录状态、缓存或诊断日志。
- 秘书可拟协调消息，Leader 可核对事实和决策条件。假设推演和草稿都不代表真实行动。服务不会派人、发消息或提交变更。

## 接口与访问范围

仅监听 IPv4 回环。所有请求都必须通过 Host 校验。仅首页 `GET /` 的顶层文档导航（`Sec-Fetch-Mode: navigate` 且 `Sec-Fetch-Dest: document`）不限制 `Sec-Fetch-Site`，同站和跨站均可打开。其他请求仍受同源限制，不允许跨源加载资源、嵌入页面或调用问答。静态入口为 index.html、cases.json 和目录内的 CSS、JS、图片、字体，禁止目录遍历、软链接及服务源码。

`POST /chat` 必须携带与 Host 一致的 Origin 和 application/json。下面的示例会真实调用模型。

```sh
curl http://localhost:47831/chat \
  -H 'Origin: http://localhost:47831' \
  -H 'Content-Type: application/json' \
  -d '{"role":"leader","task":{"id":"demo","title":"试放映","leader":"小林","question":"能否开场","brief":"周五试映","materials":[{"title":"场地","body":"厅已订，字幕未验收。","source":"彩排记录"}]},"message":"那今晚能确认开场吗？请区分记录和假设。","history":[{"role":"user","content":"假设明早交字幕。"}],"context":"彩排复盘"}'
```

role 可选 secretary 或 leader。追问时按顺序传入 user 和 assistant 历史，首次可用空数组。成功返回 `{"reply":"…"}`，失败返回 `{"error":"…"}`。请求上限 128 KiB，同时最多两次调用，超额返回 429。单次调用超过 90 秒返回 504，客户端断开会终止调用。若返回 502，请检查 Codex 版本、登录状态和网络。
