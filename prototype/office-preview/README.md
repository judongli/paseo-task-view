# OfficeScreen 浏览器预览

先在仓库根目录安装项目依赖，再执行以下命令。需要 Node.js 22 和 Chrome。

```sh
cd prototype/office-preview
npm install --no-package-lock
npm test
npm start
```

打开 http://127.0.0.1:4178/ ，默认显示聊天工作台。点「全景」或向左滑动切换，右滑返回。加 `?scenario=edge` 查看长文本与空值，加 `?scenario=empty` 查看无负责人的状态。源码修改后重新启动预览。可以设置 `PORT` 更换端口。

这是打包仓库中真实 OfficeScreen、讲解组件、房间和查询钩子的 React Native Web 预览。仅替换 Paseo 宿主，包括 RPC 快照和 Markdown 渲染器。数据是固定演示样例，不会发送消息或调用在线语音。浏览器测试检查按钮、横向滚轮与触屏往返、聊天纵向滚动、草稿、讲解段落和倍速，截图写入当前目录下的 `screenshots/`。未安装 Chrome 时可先执行 `npx playwright install chromium`，再用 `BROWSER_CHANNEL=chromium npm test`。

用 `?scenario=many` 检查超过四组时向右延伸的工位、同一负责人兼任协作、待分配和目录缺失。点气泡查看完整五项内容，点桌前工牌查看分工。轻点详情任意位置或按 Esc 返回原位置。

用 `?scenario=slow` 模拟第一组延迟 10 秒，其余三组可先查看。执行 `node verify-pixel.cjs` 可用本地变化的 RPC 样例验证打开预取、分组独立显示、定时刷新、新组出现、离开全景后停止轮询及返回时复用缓存，截图位于 `screenshots/pixel/`。

用 `?scenario=thirty` 预览 10 组 30 位成员，每组一名负责人和两名协作者。执行 `node verify-thirty.cjs` 在桌面和触屏尺寸下检查 5 组与 10 组的角色数量、编号范围（0–49）、唯一性、连续横滚和详情返回。每两列有一只猫，末尾单列也有一只，5 组共 2 只，10 组共 3 只。首尾截图和桌面中段截图写入 `screenshots/actors/`。
