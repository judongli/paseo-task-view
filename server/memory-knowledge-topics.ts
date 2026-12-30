import { rule, strength, relevance } from "./memory-knowledge-claims";
import { clean, type Fact } from "./memory-knowledge-evidence";

// Classify individual claims, not their parent task. Prefer the subject of the
// claim to incidental mentions in the rationale or the task's broad title.
const themes: [string, string, RegExp][] = [
  ["privacy", "隐私与权限", /权限|鉴权|认证|授权|登录|保密|隐私|脱敏|凭证|密码|密钥|安全|加密|permission|auth|privacy/i],
  ["performance", "性能与缓存", /性能|缓存|延迟|耗时|吞吐|限流|节流|防抖|负载|cache|latency/i],
  ["reliability", "可靠性与恢复", /重试|幂等|并发|超时|降级|容错|恢复|回滚|冲突|兜底|retry|timeout/i],
  ["storage", "数据存储与迁移", /存储|持久化|落盘|数据库|归档|迁移|备份|本地|离线|数据源|sqlite|storage/i],
  ["exchange", "导入与导出", /导出|导入|下载|上传|文件格式|export|import/i],
  ["search", "检索与筛选", /检索|搜索|查询|筛选|过滤|索引|排序|search|filter/i],
  ["contracts", "接口与兼容性", /接口|参数|协议|字段|契约|兼容|版本号|序列化|schema|\bapi\b|sdk/i],
  ["presentation", "视觉与布局", /视觉|布局|颜色|字号|间距|样式|宽度|高度|对齐|图标|动画|渲染|排版|像素|配色|css/i],
  ["interaction", "交互与导航", /交互|点击|操作入口|导航|按钮|弹窗|跳转|页面|面板|弹层|拖拽|滚动|快捷键|菜单|侧栏|抽屉|界面|\bui\b/i],
  ["communication", "消息与通知", /消息|通知|提醒|会话|推送|对话|沟通|回复|反馈|邮件|notification/i],
  ["automation", "自动化与调度", /自动|定时|调度|周期|触发|队列|轮询|批量|同步|增量|脚本|schedule/i],
  ["quality", "质量与验收", /验收|提审|审查|评审|审核|校验|验证|测试|回归|用例|覆盖率|检查|test|review/i],
  ["release", "交付与发布", /部署|发布|上线|打包|构建|交付|环境|灰度|提交|分支|deploy|release/i],
  ["collaboration", "协作与分工", /协作|职责|分工|角色|负责人|分配|委派|团队|协同|人员|成员|leader/i],
  ["lifecycle", "流程与状态", /流程|状态|阶段|进度|流转|生命周期|优先级|工作流|进展|步骤|任务|计划/i],
  ["content", "内容与文档", /文档|文字|文案|语言|命名|标题|摘要|报告|模板|记录|说明|内容|展示|格式|markdown/i],
  ["design", "方案与约束", /方案|架构|依赖|设计|边界|模块|框架|实现|策略|原则|规则|规范|标准|模式/],
];

export function theme(f: Fact) {
  for (const text of [rule(f), f.scope, f.text]) {
    let best: { slug: string; title: string; offset: number } | undefined;
    for (const [slug, title, re] of themes) {
      const offset = text.search(re);
      if (offset >= 0 && (!best || offset < best.offset)) best = { slug, title, offset };
    }
    if (best) return best;
  }
  return { slug: "practice", title: "业务约定与实践" };
}

const separator = " ｜ ";
export function row(f: Fact) {
  const fields = [
    "工作区 " + f.workspace, "事项 " + f.thing, f.review && "验收 " + f.review,
    f.replaces && "替代 " + f.replaces, f.historical && "历史补录", f.locator,
  ].filter(Boolean);
  return [
    "- " + [f.at, f.kind, f.scope, f.text].join(separator),
    ...(f.reason ? ["  - 依据：" + f.reason] : []),
    "  - 出处：" + fields.join(separator),
  ].join("\n");
}

// Read only our digest-checked history. No encoded state or second database.
export function priorFacts(body: string): Fact[] {
  const history = body.split("\n## 出处与变更明细\n")[1];
  return history.split("\n- ").slice(1).map(block => {
    const [head, ...lines] = block.trimEnd().split("\n");
    const [at, kind, scope, text] = head.replace(/^〔\d+〕/, "").split(separator);
    const reason = lines.find(s => s.startsWith("  - 依据："))?.slice(7) ?? "";
    const fields = lines.find(s => s.startsWith("  - 出处："))!.slice(7).split(separator);
    const field = (prefix: string) => fields.find(v => v.startsWith(prefix))?.slice(prefix.length) || "";
    const workspace = field("工作区 ");
    const thing = field("事项 ");
    const locator = fields.find(v => /^(?:Leader|消息|轮次|序号|epoch|时间) /.test(v)) ?? "";
    if (!workspace || !thing || !kind || text === undefined) throw new Error();
    return { at, kind: kind as Fact["kind"], scope, text, reason, workspace, thing, review: field("验收 "),
      replaces: field("替代 "), historical: fields.includes("历史补录"), locator };
  });
}

function subject(f: Fact) {
  return JSON.stringify([f.workspace, f.thing]);
}
export function identity(f: Fact) {
  return JSON.stringify([subject(f), f.kind, f.review || f.at, f.kind === "决定" ? f.text : ""]);
}

export function mergeFacts(previous: Fact[], incoming: Fact[]) {
  const byId = new Map<string, Fact>();
  for (const f of [...previous, ...incoming]) {
    const key = identity(f);
    const old = byId.get(key);
    byId.set(key, old ? { ...f, locator: f.locator || old.locator, reason: f.reason || old.reason,
      scope: f.scope || old.scope } : f);
  }
  const facts = [...byId.values()].sort((a, b) => a.at.localeCompare(b.at) || identity(a).localeCompare(identity(b)));
  const replaced = new Set<Fact>();
  const uncertain = new Set<Fact>();
  const corrections = new Map<Fact, Fact>();
  const decisions = new Map<string, Fact[]>();
  const retired = new Map<string, string>();
  const last = new Map<string, Fact>();
  for (const f of facts) {
    if (f.historical) continue;
    if (f.kind === "撤回") retired.set(subject(f), f.at);
    if (f.kind === "决定") {
      const prior = decisions.get(subject(f)) ?? [];
      const explicit = /纠偏|纠正|更正|推翻|作废|取代|撤销|改口|废弃|不再用|不再使用|不要.{1,24}[，,。].*改/.test(f.text);
      if (f.replaces || explicit) {
        const negated = f.text.match(/(?:不要|不再使用|不再用|撤销|废弃|取消|禁止)([^，。；、,;\s]{2,20})/)?.[1];
        const matches = prior.filter(old => f.replaces ? old.at === f.replaces
          : negated && old.text.includes(negated) && !old.text.includes("不要" + negated));
        if (matches.length) {
          for (const old of matches) {
            replaced.add(old);
            corrections.set(old, f);
          }
        } else if (!f.replaces) {
          // A correction word alone does not bind a previous decision.
          // Require a concrete shared phrase in addition to the same facet.
          const tokens = (rule(f).replace(/默认|使用|必须|改为|统一|采用|更正|纠正|纠偏/g, " ")
            .match(/[A-Za-z][\w-]+|[\p{Script=Han}]{2,}/gu) ?? [])
            .flatMap(w => /^[a-z]/i.test(w) ? [w] : Array.from({ length: w.length - 1 }, (_, i) => w.slice(i, i + 2)));
          const possible = prior.filter(old => theme(old).slug === theme(f).slug && tokens.some(w => old.text.includes(w)));
          for (const old of possible) {
            uncertain.add(old);
            corrections.set(old, f);
          }
        }
      }
      prior.push(f);
      decisions.set(subject(f), prior);
    }
    if (f.kind !== "决定") last.set(subject(f), f);
  }
  const active = new Set(facts.filter(f => !f.historical && (!retired.has(subject(f)) || f.at > retired.get(subject(f))!) && rule(f) &&
    (f.kind === "决定" ? !replaced.has(f) && !uncertain.has(f) : f.kind === "通过" && last.get(subject(f)) === f)));
  // A project-wide default with two different values has no winning
  // timestamp across tasks. Preserve the evidence and surface the ambiguity.
  const defaults = new Map<string, Map<string, Fact[]>>();
  for (const f of active) {
    if (f.kind !== "决定") continue;
    const m = normalized(rule(f)).match(/^(.{0,30}(?:默认|上限|下限|有效期)[^\d一二三四五六七八九十百零两]{0,16})([\d.一二三四五六七八九十百零两]+)(毫秒|分钟|秒|小时|天|日|周|个月|次|条|个|%|mb|gb|ms)$/i);
    if (!m) continue;
    const slot = JSON.stringify([f.scope, m[1], m[3]]);
    const values = defaults.get(slot) ?? new Map<string, Fact[]>();
    const list = values.get(m[2]) ?? [];
    list.push(f);
    values.set(m[2], list);
    defaults.set(slot, values);
  }
  const conflicts = new Set<Fact>();
  for (const values of defaults.values()) {
    if (values.size < 2) continue;
    for (const list of values.values()) for (const f of list) {
      active.delete(f);
      conflicts.add(f);
    }
  }
  return { facts, active, corrections, uncertain, conflicts };
}

function normalized(text: string) {
  return text.toLowerCase().replace(/[\s。！!，,；;：:]/g, "");
}

// Distinct supporting tasks carry more weight than repeated edits in one task.
export function ranked(facts: Fact[], terms: string[] = []) {
  const claims = new Map<string, { fact: Fact; tasks: Set<string> }>();
  for (const f of facts) {
    const key = f.kind + normalized(rule(f));
    const tasks = claims.get(key)?.tasks ?? new Set<string>();
    tasks.add(f.workspace);
    claims.set(key, { fact: f, tasks });
  }
  const weight = ({ fact, tasks }: { fact: Fact; tasks: Set<string> }) =>
    tasks.size * 10 + Number(fact.kind === "决定") * 3 + Number(!!fact.reason) +
    strength(rule(fact)) + relevance(rule(fact), terms) * 3;
  return [...claims.values()].sort((a, b) => weight(b) - weight(a) || b.fact.at.localeCompare(a.fact.at));
}

// Select a lead without reordering the evidence or changing topic membership.
// Repeated role names alone (e.g. 负责人) are not assignments of responsibility.
export function leadFact(claims: ReturnType<typeof ranked>, level: "project" | "topic") {
  let best: Fact | undefined;
  let priority = level === "project" ? 0 : -2;
  for (const { fact } of claims) {
    const text = rule(fact);
    const local = /过滤|筛选|候选|名单|截断|参数|阈值|页数|条数|字段|像素|超时|本次|临时|本轮|\d+\s*(?:ms|px|秒|分钟|条)/i.test(text);
    const purpose = /(?:项目|产品|团队|平台|系统|角色|核心|整体|总体)的?定位|定位(?:为|是|[：:])|(?:长期|总体|核心|最终)目标|使命|愿景|(?:明确|确认|确立).{1,16}定位[。；，]|职责边界/.test(text);
    const roles = /(?:负责(?!人)|承担|协调|分工|管理).{1,100}(?:负责(?!人)|承担|协调|决策权|验收权|拍板)/.test(text);
    const score = local ? -1 : purpose ? 2 : roles ? 1 : 0;
    if (score > priority) {
      best = fact;
      priority = score;
    }
  }
  return best;
}

export function conclusion(f: Fact) {
  return (f.kind === "决定" ? "已定" : "已验收") + " · " + clean(rule(f), 235);
}

export function topicBody(title: string, facts: Fact[], active: Set<Fact>, terms: string[], corrections: Map<Fact, Fact>, uncertain: Set<Fact>, conflicts: Set<Fact>) {
  const claims = ranked(facts.filter(f => active.has(f)), terms);
  const main = leadFact(claims, "topic");
  const refs = (f: Fact) => "〔" + (facts.indexOf(f) + 1) + "〕";
  const scopes = [...new Set(facts.filter(f => active.has(f)).map(f => f.scope).filter(Boolean))];
  const changes = facts.filter(f => corrections.has(f) || f.replaces || f.kind === "打回" || f.kind === "撤回" || f.kind === "提审");
  const reasons = claims.filter(c => c.fact.reason).slice(0, 5);
  return [
    "# " + title,
    main ? conclusion(main) : facts.some(f => conflicts.has(f)) ? "待核，记录中的默认值或限额不一致。" : "仅保留历史依据，当前没有可沿用的结论。",
    "", "## 结论",
    ...claims.slice(0, 8).map(({ fact, tasks }) => "- " + rule(fact) + (fact.kind === "通过" ? "（已验收）" : "") +
      (tasks.size > 1 ? "（" + tasks.size + " 个任务一致）" : "") + refs(fact)),
    ...facts.filter(f => conflicts.has(f)).map(f => "- 待核 · " + rule(f) + refs(f)),
    ...(!main && !facts.some(f => conflicts.has(f)) ? ["旧记录已失效或仅供回溯。"] : []),
    "", "## 原因",
    ...(reasons.length ? reasons.map(({ fact }) => "- " + fact.reason + refs(fact)) : ["原始记录未说明原因。"]),
    "", "## 适用范围",
    scopes.slice(0, 5).join("；") || "限出处所列事项。",
    "", "## 历史变更",
    ...(changes.length ? changes.slice(-6).map(f => "- " + f.at + " " +
      (uncertain.has(f) ? "待核，后有纠偏" : corrections.has(f) ? "已被 " + corrections.get(f)!.at + " 纠正" : f.replaces ? "替代 " + f.replaces : f.kind) + " · " + clean(f.text, 72) + refs(f)) :
      ["首次记录于 " + facts[0].at + "，共 " + facts.length + " 条依据。"]),
    "", "## 出处与变更明细",
    "按时间顺序列出原始依据。历史记录仅供回溯，以结论区为准。",
    ...facts.map((f, i) => row(f).replace("- ", "- 〔" + (i + 1) + "〕")), "",
  ].join("\n");
}
