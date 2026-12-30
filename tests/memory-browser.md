# 秘书记忆浏览验收

## 只读检查已生成的备份

把路径替换为直接包含 Markdown 文件的备份目录，档案名用实际文件名。用 `--bindings` 指定含 `workspaces.json` 和 `projects.json` 的可信清单目录。可在档案名后指定同项目的专题文件名。省略时打开首个生成专题。

```sh
HOME="$(mktemp -d)" bun tests/memory-browser.browser.mjs --backup \
  "/备份/memory" --bindings "/备份/目录清单" \
  "project-0123456789abcdef.md" "topic-0123456789abcdef-search.md"
```

脚本使用 `MemoryStore.previewDocuments()` 和真实浏览 RPC，不启动生成器、文件管理或定时任务。服务端按项目标记和文件名哈希校验归属，只将选中项目传给浏览器。清单按项目 ID 关联在用工作区，保留后台和子工作区排除条件。省略清单时只有可信归档绑定可授权生成文件。档案名、Markdown 和项目名称都不能建立绑定。指定专题缺失或归属不符会报错。

首行输出独立的临时截图目录，包含 `backup-overview.png`（项目首屏）、`backup-profile.png`（档案）、`backup-topic-card.png`（专题卡片）和 `backup-topic.png`（专题正文首屏）。截图可能包含项目内容，请按备份的保密要求保管。

## 隔离回归

在仓库根目录执行。依赖本项目和 `prototype/office-preview` 已安装的依赖、Bun、Chrome。浏览器使用本地打包的界面和隔离的 RPC 服务端，不连接运行中的 Paseo。

```sh
(
  set -e
  export HOME="$(mktemp -d)"
  export PASEO_HOME="$HOME/.paseo" USERPROFILE="$HOME"
  bun tests/memory-browser.browser.mjs --generated
  bun tests/memory-browser.browser.mjs
  bun test tests/memory-browse*.test.mjs tests/project-memory.test.mjs
)
```

- 第一条用隔离工作区和任务事件调用 `syncProjectKnowledge`。重新打开磁盘上的 MemoryStore，核对项目档案、专题数、标题、结论和来源追索。抽屉保持打开时再次生成，等待 15 秒轮询并检查搜索输入仍在。生成失败或没有专题会直接报错。
- 第二条覆盖旧专题、大量任务、检索返回、窄屏、深色模式及原文件编辑草稿。两次浏览各自打印截图目录，测试结束后清理临时记忆目录。
- 最后一条包括独立子进程的调度检查。每条路径用全新 HOME，通过插件打开钩子拿到工具，检查成功收起和实际取代的待更新标记，提前触发防抖计时器并核对生成的档案。普通创建和失败的收起不应触发调度。
