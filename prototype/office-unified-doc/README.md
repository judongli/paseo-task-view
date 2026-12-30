# 办公室统一文档：真实截图 / 多图对比 / 图内聚光

用真实的 `client/office-board.tsx`、`server/office-media.ts` 渲染一份含本地大截图、并排/滑块对比、图内指向的文档，light/dark 各截一遍，输出到 `prototype/screenshots/office-unified-doc/`。

```sh
# 依赖（esbuild / playwright / react-native-web）借用 prototype/office-preview 的 node_modules
PREVIEW_MODULES=<已装好依赖的仓库根> bun prototype/office-unified-doc/run.mjs
```

需要 Chrome 和 python3（Pillow，用来把 assets/screenshot.png 做成灰度的「后」图）。宿主只替换了 RPC 桥（`host.jsx`），媒体读取走真实的 `officeMedia`。

P2/P3：还会用 ffmpeg 造 30 秒测试录屏、用本地 demo.html（含本地图片）渲染 HTML 演示块与视频块。`ONLY=video-point SCHEME=light DEBUG=1` 可只跑单个用例。
