# Task Workbench & Secretary (`paseo-task-view`)

A Paseo plugin that adds a task-centric sidebar, a goal-driven Progress Map panel, and a full-screen Secretary hub (`⌘M`) with optional Jev System One policy routing.

See [OVERVIEW.md](./OVERVIEW.md) ([中文说明](./OVERVIEW.zh-CN.md)) for full capabilities, architecture, and data-flow details.

## Install

### Option 1: From the Paseo Plugin Registry (after approval)

```bash
paseo plugin add judongli/paseo-task-view
```

### Option 2: Direct GitHub install (available immediately)

```bash
paseo plugin add git:judongli/paseo-task-view
```

### Option 3: Local development checkout

```bash
paseo plugin add /path/to/paseo-task-view
paseo plugin reload paseo-task-view
```

## Development

```bash
npm install
npm run typecheck
npm pack --dry-run --ignore-scripts
```
