import type { Fact } from "./memory-knowledge-evidence";

// Separate durable constraints from dispatches and status reports, even when
// both appear in a single decision. Never promote an unreviewed proposal.
const temporary = /转达|只读汇报|老板授权|按用户授权|执行并自验|未定|后续以|暂不|本 MR|今日推进|本周|本轮|这轮|仅本次|这一次|这次先|这次只|本次仅|本次只|临时|今晚|今早|今[天日]|当天|明[天早日]|昨天|刚才|即刻|立即|马上|限时|接手|接管|去找|另派|新派|派给|改派|指派|催办|转交|接力|私信|发给|已经|目前|本场|特批|切换.{0,12}模型|换模型|(?:改用|切换到|切到|改由).{0,30}(?:模型|接手|执行)|仅供审阅|只读调查|只读核查|尚未|待确认|待核实|待讨论|建议先|不重载|不改代码|授权.{0,16}(?:执行|实施|清理|开发|合入)|\d{1,2}[:：]\d\d.{0,5}(?:前|后)|^\d{1,2}[:：]\d\d|!\d{2,}|\b[0-9a-f]{8,}\b|\b(?:today|tomorrow|temporarily|this (?:run|round|time)|for now)\b/i;
const status = /^(?:已|现已|正在|当前|刚|完成|进展(?![图表])|状态(?![栏机])|进度|下一步|接下来|计划|安排|请|待|尚|预计|先去|同意|批准|收到|好的|完成了|本次|本阶段|本次任务|执行者|事故|问题|原 |首次|按授权|按正式授权|故障|实测|原一|修订|结论待)|(?:已 |已按|试用反馈|暂不定|先不改|先只读|只提 |暂时|待决定|待定|试点期间|先查|先核对|已撤|已在|已由|已向|已交|已提|已做|已改|已验|已合|已批|已审|已发|已完|已签|已授|已测|已跑|已核|已补|已修|已更|已清|已达|已重|已通|已拒|亲自|用量|是否可以|切换到|查清|补挂|选做法|选方案|想看|换做法|要求合入|合并请求|进度汇报)|[?？]$/;
const durable = /必须|始终|一律|每次|每当|每[日天周月]|默认|统一|固定|严禁|禁止|不能|不可|不得|不允许|不再|不应|不依赖|不提供|无需|只允许|只能|只读|只对|仅在|仅限|仅允许|优先|保留|沿用|采用|使用|改为|改用|上限|下限|至少|至多|超过|支持|避免|规则|约定|有效期|限制为|适用|复用|应当|负责|分工|条件|方可|才可|策略|\b(?:must|never|always|default|only|use|require)\b/i;

export function strength(text: string) {
  const role = /负责|职责|分工|权限|管理/.test(text) && /负责|协调|各自|由谁|统一|只允许/.test(text);
  return Number(role) * 3 + Number(/负责.{0,60}负责|协调.{0,60}负责|负责.{0,60}协调/.test(text)) * 4
    + Number(durable.test(text)) * 3 + Number(/必须|统一|禁止|不得|默认|始终|一律|上限|下限|仅允许|只允许/.test(text)) * 2
    - Number(/老板|用户要求|确认|批准|\d+\.\d+|执行者|方案 [A-Z]|修复|\bMR\b|补充|安排/.test(text));
}

const cache = new WeakMap<Fact, string>();
export function rule(f: Fact) {
  if (!cache.has(f)) cache.set(f, extract(f));
  return cache.get(f)!;
}

function extract(f: Fact) {
  if (f.kind !== "决定" && f.kind !== "通过") return "";
  if (/^\d{1,2}[-/]\d{1,2} |额度|用量|本轮|仅本次|切换模型|指定.{0,20}接手|(?:user_key|user_id|account_id)|^(?:换做法|取消做法)|→|(?:仅限?|只在?)本(?:轮|次)|本轮仅|本轮只|本轮不|临时授权|只做一次|临时决定|本次特例/.test(f.text)) return "";
  const sentences = f.text.replace(/[；;](?:先核对|先出|先查|先做|先看).+$/, "").split(/(?<=[。！？]|[.!?] )/u)
    .map(s => s.trim().replace(/^(?:(?:用户|老板|团队)(?:明确)?(?:确认了?|拍板|要求|决定|定|强调|指定|选择)|更正|纠正|定稿范围|约定|决定|已定)[，：: ]*/, ""))
    .filter(s => s.length >= 2 && !temporary.test(s) && !status.test(s) &&
      !/^(?:完成|通过|测试|好的|同意|不变|可以|待定|无|ok|done|approved)[。.!！]*$/i.test(s));
  // A following sentence often carries the boundary, owner or exception.
  if (sentences.some(s => durable.test(s)) || f.replaces || /纠偏|更正|纠正/.test(f.text)) {
    return sentences.join("");
  }
  if (sentences.length && f.kind === "通过" && f.reason && !status.test(f.reason) && durable.test(f.reason) &&
      !temporary.test(f.reason)) return f.reason;
  // Concise, explicit choices (including corrections) often have no modal verb.
  const first = sentences[0];
  if (!first || first.length > 32 || /怎么|请|后再|需要|执行者|收集|从一开始|老板|用户|审批|安排|要求|授权|下一|进行|调查|先跑|再做|先做|先查|讨论|确认|处理|补齐|跟进|推进|收尾|本次|执行|交给|当前|计划|落实|验证通过|合入|核实|核对|\d+[:：]\d+/.test(first)) return "";
  return f.kind === "决定" || /支持|可用|可在|能够|可以|具备|生效|可按|可从|可通过/.test(first) ? first : "";
}

const words = new Intl.Segmenter("zh", { granularity: "word" });
const generic = /^(?:失败|早上|晚上|开始|原生|feat|commit|连续|自主|每天|大小|对照|真实|每日|一线|处理|情况|身份|这个|一个|所有|独立|实际|数量|怎么|发现|明确|因此|使用|采用|调整|配置|方式|方案|选择|工作|任务|项目|功能|实现|产品|业务|系统|规则|直接|进行|提供|按照|用户|需要|不再|禁止|不能|避免|默认|必须|统一|优先|保持|允许|自动|手动|只读|可以|支持|保留|继续|仅限|规定|现在|当前|后续|第一|前提|通过|不变|不同|其他|提交|执行|完成|负责|结果|改为|新增|判定|文件|已有|范围|要求|确认|相关|同一|决定|没有|限制|这次|最终|作为|修改|检查|验证|不要|增加|问题|计划|正常|不会|只用|固定|原来|修复|定稿|时间|全部|每次|存在|如果|只有|否则|展示|设置|同时|老板|工作区|设计|更新|补充|改用|沿用|之前|之后|比较|不得|阶段|复用|读取|内容|标准|流程|启动|默认值|适用|判断|状态|实施|主要|主动|持续|完整|跟进|推进|切换|授权|老师|修好|基于|正式|此后|最新|合并|回读|审批|批准|后面|现有|本次|首次|临时|拍板|如何|自己|还有|运行|打开|收口|只做|两个|稳定|每个|哪个|重点|大家|任何|建立|小时|只要|一份|一次|显示|准备|user|main|only|the|and|for|not|must|with|leader|worker|true|false)$/i;

// Recurrence across goals and decision scopes is independent of the number
// of times a single task was edited. Preserve common compounds split by ICU.
export function domains(goals: Set<string>, facts: Fact[]) {
  const sources = [...new Set([...goals, ...facts.map(f => f.scope), ...facts.map(rule)])].filter(Boolean);
  const counts = new Map<string, number>();
  for (const source of sources) {
    const terms = new Set<string>();
    for (const { segment, index } of words.segment(source)) {
      if (!/^(?:\p{Script=Han}{2,7}|[A-Za-z][A-Za-z0-9_-]{2,19})$/u.test(segment) ||
          generic.test(segment) || /^(?:第|一|两|三|四|五|六|七|八|九|十)|^[A-Z]+\d+$/.test(segment)) continue;
      terms.add(segment);
      const tail = source[index + segment.length];
      if (/^[室台图页端表栏包库单群器线机卡流盘站区集]$/.test(tail)) terms.add(segment + tail);
    }
    for (const term of terms) counts.set(term, (counts.get(term) ?? 0) + 1);
  }
  const score = ([word, count]: [string, number]) => count * (word.length > 2 ? 1.3 : 1);
  const sorted = [...counts].filter(([, n]) => n >= 2).sort((a, b) => score(b) - score(a) || a[0].localeCompare(b[0]));
  const chosen: string[] = [];
  for (const [w, n] of sorted) {
    if (chosen.some(term => term.toLowerCase() === w.toLowerCase())) continue;
    if (sorted.some(([other, k]) => other !== w && other.startsWith(w) && k > n * 0.55)) continue;
    chosen.push(w);
    if (chosen.length === 7) break;
  }
  return chosen;
}

export function mentions(text: string, word: string) {
  if (/^[a-z]/i.test(word)) return new RegExp("\\b" + word + "\\b", "i").test(text);
  return text.includes(word);
}

export function relevance(text: string, terms: string[]) {
  return terms.reduce((score, word, i) => score + (mentions(text, word) ? 1 / Math.sqrt(i + 1) : 0), 0);
}

export function focus(items: Set<string>, terms: string[]) {
  const score = (s: string) => relevance(s, terms) + Number(/^(?:让|确保|支持|帮助|实现|使)/.test(s)) * 1.25
    - Number(s.length > 90 || /^(?:清掉|解除|修好|排查|升级|调整|替换|增加|改造)|重制|调研|排查|重构/.test(s)) * 1.4
    - Number(temporary.test(s) || /老板|授权|换做法|这次|按要求|立刻|尽快|!\d+|正在|^修复|换成|^将.{0,40}改为/.test(s)) * 2;
  const ordered = [...items].sort((a, b) => score(b) - score(a) || a.localeCompare(b));
  const picked: string[] = [];
  for (const text of ordered) {
    if (picked.length && (score(text) < 0 || picked.some(t => t.slice(0, 12) === text.slice(0, 12)))) continue;
    picked.push(text);
    if (picked.length === 3) break;
  }
  return picked;
}
