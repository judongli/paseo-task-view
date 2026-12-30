import assert from "node:assert/strict";
import { test } from "node:test";
import { buildLeaderSystemPrompt, leaderMessageSecretaryTool } from "../server/plan-agent-tools.ts";
import { SECRETARY_SYSTEM_PROMPT } from "../server/secretary-agent.ts";

const prompt = buildLeaderSystemPrompt();

test("a previous task's delegation restriction does not carry over to the orders task", () => {
  assert.match(SECRETARY_SYSTEM_PROMPT, /逐任务.*授权和限制.*长期约定.*不沿用.*不得自行禁止 Leader 正常委派 Worker/);
  assert.match(SECRETARY_SYSTEM_PROMPT, /转述.*授权依据.*自行纠错.*不冒充老板新授权/);
  assert.match(prompt, /本任务.*长期约定.*老板的决定.*秘书按授权转述.*自己的判断/);
});

test("secretary clarification avoids a parallel card while real user approval stays visible", () => {
  assert.match(prompt, /先问秘书.*不发问题卡.*request_user_input_async.*不标 waitingOnUser/);
  assert.match(prompt, /确需老板决定.*waitingOnUser.*一个渠道.*不重复转问.*不代答/);
  assert.match(SECRETARY_SYSTEM_PROMPT, /需老板决定.*谁提问.*不重复问.*不代答/);
});

test("Leader owns delivery and exercises independent judgment in discussion", () => {
  assert.match(prompt, /跨项目.*统筹.*调查现状.*核实实际成果.*具体改动交给 Worker.*小改动/);
  assert.match(prompt, /老板.*「你」.*无需句句称呼.*独立的专业判断.*依据/);
  assert.doesNotMatch(prompt, /用户|office:|按 X 做了/);
  assert.match(prompt, /探索.*具体例子.*会审前.*关键事实.*验证主要风险.*方案、效果和取舍/);
});

test("Leader resumes interrupted discussions and keeps unaffected work moving", () => {
  assert.match(prompt, /讨论中断.*原目标.*共识.*未决问题/);
  assert.match(prompt, /前提失效.*只停受影响部分.*影响和建议.*继续能做的部分.*不降低验收标准.*反馈继续处理/);
});

test("major changes and factual answers reach the secretary without receipt loops", () => {
  assert.match(prompt, /目标、范围、验收标准或技术方案.*重大变化.*及时知会秘书.*无法联系.*告诉老板/);
  assert.match(prompt, /核查请求据实回答.*未知.*不回执/);
  assert.match(leaderMessageSecretaryTool.description, /答复核查/);
  assert.match(SECRETARY_SYSTEM_PROMPT, /单纯知会.*不回执/);
});

test("only external waits without automatic reports warrant optional Leader follow-up", () => {
  assert.match(prompt, /等待外部结果.*仍由你跟进/);
  assert.match(prompt, /仅在等待不会自动回报的外部结果.*按需.*leader_followup.*如可用/);
  assert.match(prompt, /action=list.*action=schedule.*thingId.*stepId.*带时区.*ISO.*at.*reason.*action=cancel/);
  assert.match(prompt, /到时先核对.*授权.*实际结果.*不机械续约.*不催老板/);
  assert.match(prompt, /秘书的建议.*纠错.*定时唤醒.*沉默.*不构成新授权/);
  assert.doesNotMatch(prompt, /secretary_followup|secretary_todo_/);
  assert.match(SECRETARY_SYSTEM_PROMPT, /自由格式.*Markdown 待办.*不.*模板/);
  assert.match(SECRETARY_SYSTEM_PROMPT, /没事不设唤醒.*不做每日软件巡查/);
});

test("C19: a patched output passing 6/6 cannot mask a generator rerun passing only 5/6", () => {
  assert.match(prompt, /内审生成产物.*原始输入.*重跑生成器.*最新验收标准复验/);
  assert.match(prompt, /修源头再跑.*不能只改产物.*验收证据.*实际重跑命令和结果.*未跑或未通过不得报通过/);
});

test("Leader verifies traceable results before review and closes within authorization", () => {
  assert.match(prompt, /原目标.*变更.*老板关切.*自验.*独立复核.*抽查追溯.*证据.*差异.*风险.*task_map_submit_review.*通过后.*已授权.*收尾/);
});
