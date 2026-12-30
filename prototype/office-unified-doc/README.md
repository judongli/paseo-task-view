# 办公室统一文档：真实截图 / 多图对比 / 图内聚光

用真实的 `client/office-board.tsx`、`server/office-media.ts` 渲染一份含本地大截图、并排/滑块对比、图内指向的文档，light/dark 各截一遍，输出到 `prototype/screenshots/office-unified-doc/`。

```sh
# 依赖（esbuild / playwright / react-native-web）借用 prototype/office-preview 的 node_modules
PREVIEW_MODULES=<已装好依赖的仓库根> bun prototype/office-unified-doc/run.mjs
```

需要 Chrome 和 python3（Pillow，用来把 assets/screenshot.png 做成灰度的「后」图）。宿主只替换了 RPC 桥（`host.jsx`），媒体读取走真实的 `officeMedia`。

P2/P3：还会用 ffmpeg 造 30 秒测试录屏、用本地 demo.html（含本地图片）渲染 HTML 演示块与视频块。`ONLY=video-point SCHEME=light DEBUG=1` 可只跑单个用例。

## Leader 写法速查

整个讲解是**一份 Markdown 文档**，所有内容都写进 `show` 的 `markdown` 里；`point` / `steps[].anchor` 指向其中任意位置。本地文件一律写**绝对路径**，服务端在 show 时登记。

| 想展示 | Markdown 写法 | anchor 写法 |
|---|---|---|
| 真实截图 | `![登录页](/abs/shot.png)`（单独成行） | `登录页`；图内位置再给 `x,y`（0–1，左上为原点） |
| 多图对比 | 同一行 `![前](/a.png) ![后](/b.png)`，可切并排/滑块 | `前` 或 `后`（指其中一张），配 `x,y` 落在该张图内 |
| 可交互 HTML | ```` ```html id=login ```` 围栏内联；或空围栏 ```` ```html id=login src=/abs/demo.html ````（HTML 里的本地图自动内联） | `login#.cta`（块名#CSS 选择器）；没命中只滚到块 |
| 录屏 | `![录屏](/abs/rec.mp4)`（mp4/mov/webm，≤200MB） | `录屏@0:12` 跳到该秒并暂停；`录屏@0:05-0:08` 播放这一段 |
| 代码差异 | ```` ```diff id=fix ```` + 标准 unified diff | `fix:L42`（新文件行号）；`fix:-L39`（旧行号） |
| 流程图 | ```` ```mermaid id=pipeline ```` 里写 `graph TD` + `A[甲] --> B(乙)`（只支持简单 A-->B 链，按流向排成纵向步骤；更复杂的语法原样显示为代码） | 节点文字，如 `乙`；或块名 `pipeline` |
| 表格 | 普通 Markdown 表格 | 单元格里的文字 |
| 文字 / 标题 / 代码 | 普通 Markdown | 文档中唯一的原文短语 |

通用规则：`label` 写批注；`mark` 可选 `point` / `circle` / `underline`；块名没写时按序号自动取 `html1`、`diff1`（mermaid 为 `flow1`）；锚点没命中不报错，只是不聚光。
