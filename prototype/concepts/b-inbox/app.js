(() => {
const $ = (s, r = document) => r.querySelector(s);
const esc = (t) => String(t).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const SRC = window.BOARD_DATA;

/* ---------- state ---------- */
const KIND = {
  ask:    { rank: 0, tag: "等你拍板", head: "拍板", glyph: "问", cls: "k-ask" },
  review: { rank: 1, tag: "等你验收", head: "验收", glyph: "验", cls: "k-review" },
  stuck:  { rank: 2, tag: "停着没动", head: "卡住", glyph: "停", cls: "k-stuck" },
  news:   { rank: 3, tag: "好消息",   head: "好消息", glyph: "喜", cls: "k-news" },
};
const STATE_LABEL = { ask: "等你拍板", review: "等你验收", run: "处理中", idle: "停着", done: "已验收" };
const STATE_CLS = { ask: "k-ask", review: "k-review", run: "k-run", idle: "k-stuck", done: "k-done" };

const S = {
  leaders: SRC.leaders.map((l) => ({ ...l, thread: l.thread.map((m) => ({ ...m })), steps: [...l.steps], typing: false })),
  items: [],
  sel: null,            // {t:'item', id} | {t:'leader', id} | null (clear screen)
  rejecting: false,
  handled: 0,
  epoch: 0,
  clock: 1,
  undo: null,
};
SRC.leaders.forEach((l) => {
  if (l.state === "ask") S.items.push({ id: l.id + ":ask", lid: l.id, kind: "ask", age: l.updatedMin });
  if (l.state === "review") S.items.push({ id: l.id + ":review", lid: l.id, kind: "review", age: l.updatedMin });
  if (l.state === "idle") S.items.push({ id: l.id + ":stuck", lid: l.id, kind: "stuck", age: l.updatedMin });
});
S.items.push({ id: "cdn:news", lid: "cdn", kind: "news", age: 30, text: "两个 MR 合入，v1.10 已发布" });
S.items.forEach((i) => { i.done = false; i.snoozed = false; });

const L = (id) => S.leaders.find((l) => l.id === id);
const draft = {};
const queue = () => S.items.filter((i) => !i.done && !i.snoozed).sort((a, b) => KIND[a.kind].rank - KIND[b.kind].rank || b.age - a.age);
const snoozed = () => S.items.filter((i) => !i.done && i.snoozed);
const itemOf = (lid) => S.items.find((i) => i.lid === lid && !i.done);
const stamp = () => { const m = S.clock++; return "12:" + String(m).padStart(2, "0"); };
const age = (m) => (m < 1 ? "刚刚" : m < 60 ? m + " 分钟" : m < 1440 ? Math.round(m / 60) + " 小时" : Math.round(m / 1440) + " 天");
const parseStep = (s) => { const i = s.lastIndexOf(":"); return { text: s.slice(0, i), f: s.slice(i + 1) }; };
const progress = (l) => { const st = l.steps.map(parseStep); return { done: st.filter((x) => x.f === "d").length, total: st.length }; };

/* ---------- actions (all undoable) ---------- */
function snapshot() { return JSON.stringify({ leaders: S.leaders, items: S.items, sel: S.sel, handled: S.handled }); }
function restore(s) { const o = JSON.parse(s); Object.assign(S, o, { rejecting: false }); S.epoch++; S.leaders.forEach((l) => (l.typing = false)); }

function commit(label, fn, { advance = true } = {}) {
  const snap = snapshot();
  const q = queue();
  const idx = S.sel && S.sel.t === "item" ? q.findIndex((i) => i.id === S.sel.id) : -1;
  fn();
  S.undo = { snap, label };
  S.rejecting = false;
  if (advance) {
    const after = queue();
    const next = after[Math.min(Math.max(idx, 0), after.length - 1)];
    S.sel = next ? { t: "item", id: next.id } : null;
  }
  toast(label);
  renderAll();
}
function undo() {
  if (!S.undo) return;
  restore(S.undo.snap);
  S.undo = null;
  hideToast();
  renderAll();
}
function say(l, who, text) { l.thread.push({ who, at: stamp(), text, fresh: true }); }
function reply(l, text) {
  const ep = S.epoch;
  l.typing = true;
  renderThread();
  setTimeout(() => {
    if (ep !== S.epoch) return;
    l.typing = false;
    say(l, "leader", text);
    renderThread();
    renderTop(); renderQueue();
  }, 1200);
}
function finish(it) { it.done = true; S.handled++; }

function answer(it, i) {
  const l = L(it.lid), o = l.ask.options[i];
  commit(`已选「${o.label}」· ${l.name} 继续推进`, () => {
    finish(it);
    l.state = "run"; l.activity = "收到你的决定，继续推进"; l.updatedMin = 0;
    l.steps = l.steps.map((s) => (s.endsWith(":w") ? s.slice(0, -1) + "d" : s));
    say(l, "boss", `你：选了「${o.label}」`);
    reply(l, `好，按「${o.label}」来，我接着做。`);
  });
}
function approve(it) {
  const l = L(it.lid);
  commit(`已通过「${l.name}」`, () => {
    finish(it); l.state = "done"; l.updatedMin = 0;
    say(l, "boss", "你：验收通过");
  });
}
function reject(it, reason) {
  const l = L(it.lid);
  commit(`已打回「${l.name}」· 原因已发给它`, () => {
    finish(it);
    l.state = "run"; l.activity = "按你的意见返工"; l.updatedMin = 0;
    l.steps.push(`返工：${reason.slice(0, 16)}:c`);
    say(l, "boss", `你：打回 — ${reason}`);
    reply(l, "收到，我先复现你说的问题，修好再重新提交验收。");
  });
}
function urge(it) {
  const l = L(it.lid);
  commit(`已催「${l.name}」`, () => {
    finish(it); l.state = "run"; l.activity = "被催了，正在排查卡点"; l.updatedMin = 0;
    say(l, "boss", "你：催一下，现在卡在哪？");
    reply(l, "我先把能做的做掉，卡点稍后用一句话回你。");
  });
}
function ack(it) { commit("好消息已收", () => finish(it)); }
function snooze(it) {
  commit(`已放到「稍后」· ${L(it.lid).name}`, () => { it.snoozed = true; });
}
function sendTo(l, text) {
  const it = itemOf(l.id);
  const stuck = it && it.kind === "stuck";
  const fn = () => {
    say(l, "boss", "你：" + text);
    if (stuck) { finish(it); l.state = "run"; l.activity = "收到指示，开始动"; l.updatedMin = 0; }
    const r = { ask: "收到，你的补充我记下了；选项还等你拍板。", review: "收到，我会把这条补进验收标准再核一遍。", run: "收到，已并入当前步骤。", idle: "收到，我先动起来。", done: "好的。需要我重新打开这件吗？" };
    reply(l, r[stuck ? "idle" : l.state]);
  };
  if (stuck) commit(`已发给「${l.name}」· 它动起来了`, fn);
  else { const snap = snapshot(); fn(); S.undo = { snap, label: "" }; renderThread(); renderTop(); renderQueue(); renderRosterOnly(); }
}
function newTask(text) {
  const name = text.length > 14 ? text.slice(0, 14) + "…" : text;
  const l = { id: "n" + Date.now(), state: "run", name, project: "新任务", thing: text, activity: "刚接到任务，正在拆步骤", steps: ["理解需求:c", "拆分步骤:t", "开工:t"], updatedMin: 0, thread: [], typing: false, isNew: true };
  commit(`已新开「${name}」`, () => {
    S.leaders.push(l);
    say(l, "boss", "你：" + text);
    reply(l, "收到，我先理解需求并拆步骤，拆好会告诉你。");
    S.sel = { t: "leader", id: l.id };
  }, { advance: false });
}

/* ---------- toast ---------- */
let toastTimer;
function toast(label) {
  const el = $("#toast");
  el.innerHTML = `<span>${esc(label)}</span><button type="button" data-act="undo">撤销 <kbd>Z</kbd></button>`;
  el.hidden = false;
  el.style.animation = "none"; void el.offsetWidth; el.style.animation = "";
  clearTimeout(toastTimer);
  toastTimer = setTimeout(hideToast, 7000);
}
function hideToast() { $("#toast").hidden = true; }

/* ---------- render ---------- */
function renderAll() { renderTop(); renderQueue(); renderDetail(); renderKeys(); }
function renderRosterOnly() { renderTop(); }

function renderTop() {
  const q = queue().length;
  const v = SRC.sinceLastVisit;
  const dots = S.leaders.map((l) => {
    const p = progress(l), pct = p.total ? (p.done / p.total) * 100 : 0;
    const need = l.state === "ask" || l.state === "review";
    const selected = (S.sel && ((S.sel.t === "leader" && S.sel.id === l.id) || (S.sel.t === "item" && S.items.find((i) => i.id === S.sel.id)?.lid === l.id)));
    const c = { ask: "var(--ask)", review: "var(--review)", run: "var(--run)", idle: "var(--stuck)", done: "var(--news)" }[l.state];
    const tip = `${l.name} · ${STATE_LABEL[l.state]} · ${p.done}/${p.total} 步`;
    return `<button class="rdot ${need ? "need" : ""} ${selected ? "sel" : ""} ${l.isNew ? "new" : ""}" style="--c:${c}" data-act="leader" data-id="${l.id}" data-tip="${esc(tip)}" aria-label="${esc(tip)}">
      <span class="pip ${l.state === "idle" ? "hollow" : ""}"><i style="width:${l.state === "done" ? 100 : pct}%"></i></span>
      ${l.state === "done" ? '<span class="tick">✓</span>' : ""}</button>`;
  }).join("");
  $("#top").innerHTML = `
    <div class="t-count ${q ? "" : "zero"}"><b>${q || "清零"}</b><span>${q ? "件在等你" : "没有人在等你"}${snoozed().length ? ` · 稍后 ${snoozed().length}` : ""}</span></div>
    <div class="roster"><span class="roster-label">全部 LEADER · ${S.leaders.length}</span>${dots}</div>
    <div class="since"><span>距上次 ${esc(SRC.lastVisit)}</span><span>完成 <b>${v.stepsDone + S.handled}</b> 步</span><span>新问 <b>${v.newAsks}</b></span><span>合入 <b>${v.merged}</b></span></div>`;
}

function rowSub(it) {
  const l = L(it.lid);
  if (it.kind === "ask") return l.ask ? l.ask.q : "";
  if (it.kind === "review") return l.review ? l.review.conclusion : "";
  if (it.kind === "stuck") return l.idleReason || "";
  return it.text;
}
function rowHtml(it, n, snz) {
  const l = L(it.lid), k = KIND[it.kind];
  const sel = S.sel && S.sel.t === "item" && S.sel.id === it.id;
  return `<button class="row ${k.cls} ${sel ? "sel" : ""} ${snz ? "snz" : ""}" data-act="item" data-id="${it.id}">
    <span class="g">${k.glyph}</span>
    <span><span class="name">${esc(l.name)}</span><span class="sub">${esc(rowSub(it))}</span></span>
    <span class="meta"><span>${age(it.age)}</span>${snz ? "<span>稍后</span>" : ""}</span></button>`;
}
function renderQueue() {
  const q = queue();
  let html = "";
  ["ask", "review", "stuck", "news"].forEach((kind) => {
    const g = q.filter((i) => i.kind === kind);
    if (!g.length) return;
    const k = KIND[kind];
    html += `<div class="q-head ${k.cls}">${k.head} <span class="n">${g.length}</span></div>` + g.map((i) => rowHtml(i)).join("");
  });
  const sn = snoozed();
  if (sn.length) html += `<div class="q-head" style="--c:var(--ink-3)">稍后 <span class="n">${sn.length}</span></div>` + sn.map((i) => rowHtml(i, 0, true)).join("");
  const doneList = S.items.filter((i) => i.done);
  if (!q.length && doneList.length) html = `<div class="q-head" style="--c:var(--news)">收件箱是空的 · 已处理 <span class="n">${doneList.length}</span></div>` + doneList.map((i) => `<div class="row done-row" style="--c:var(--news);--cb:var(--news-bg);--ci:var(--news-ink)"><span class="g">✓</span><span><span class="name">${esc(L(i.lid).name)}</span><span class="sub">${esc(STATE_LABEL[L(i.lid).state])}</span></span><span></span></div>`).join("") + html;
  const list = $("#queue");
  const top = list.scrollTop;
  list.innerHTML = html;
  list.scrollTop = top;
}

function stepsHtml(l) {
  const st = l.steps.map(parseStep), p = progress(l);
  const mark = { d: "✓", c: "", w: "", t: "" };
  return `<div class="sec-h">步骤进展 <span>${p.done}/${p.total}</span></div><ol class="steps">${st.map((s) => `<li class="step ${s.f}"><span class="m">${mark[s.f]}</span><span>${esc(s.text)}${s.f === "w" ? " · 等你" : ""}</span></li>`).join("")}</ol>`;
}
function threadHtml(l) {
  const items = l.thread.map((m) => {
    const boss = m.who === "boss";
    const txt = boss ? m.text.replace(/^你：/, "") : m.text;
    const f = m.fresh ? " new" : ""; m.fresh = false;
    return `<li class="msg ${boss ? "boss" : ""}${f}"><span class="av">${boss ? "我" : esc(l.name[0])}</span><div class="bub">${esc(txt)}<time>${esc(m.at)}</time></div></li>`;
  }).join("");
  const ty = l.typing ? `<li class="msg typing"><span class="av">${esc(l.name[0])}</span><div class="bub"><i></i><i></i><i></i></div></li>` : "";
  return `<div class="sec-h">和 ${esc(l.name)} 的对话</div><ol class="thread">${items}${ty}</ol>`;
}
function renderThread() {
  const cur = currentLeader();
  const el = $("#thread-col");
  if (!cur || !el) return;
  el.innerHTML = threadHtml(cur);
  $("#steps-col").innerHTML = stepsHtml(cur);
  const last = el.querySelector(".thread > li:last-child");
  if (last) last.scrollIntoView({ block: "nearest", behavior: "auto" });
}
function currentLeader() {
  if (!S.sel) return null;
  if (S.sel.t === "leader") return L(S.sel.id);
  const it = S.items.find((i) => i.id === S.sel.id);
  return it ? L(it.lid) : null;
}

const shotColors = [["oklch(80% .08 255)", "oklch(92% .05 255)", "86%"], ["oklch(80% .08 155)", "oklch(92% .05 155)", "62%"], ["oklch(82% .1 62)", "oklch(93% .05 70)", "74%"]];

function heroHtml(it, l) {
  if (it) {
    const k = KIND[it.kind];
    const head = `<div class="d-kicker ${k.cls}"><span class="tag">${k.tag}</span><span class="age">${it.kind === "news" ? "" : "已等 "}${age(it.age)}${it.kind === "news" ? "前" : ""}</span></div>
      <div class="d-who"><b>${esc(l.name)}</b> · ${esc(l.project)} · ${esc(l.thing)}</div>`;
    if (it.kind === "ask") {
      const opts = l.ask.options.map((o, i) => `<li><button class="opt ${o.recommended ? "recm" : ""}" data-act="opt" data-i="${i}"><kbd>${i + 1}</kbd><span class="lab"><span>${esc(o.label)}${o.hint ? `<span class="hint">${esc(o.hint)}</span>` : ""}</span>${o.recommended ? '<span class="rec">推荐</span>' : ""}</span><span class="go">选它 ↵</span></button></li>`).join("");
      return `<div class="hero ${k.cls}">${head}<h1>${esc(l.ask.q)}</h1><p class="why">${esc(l.ask.why)}</p><ol class="opts">${opts}</ol></div>`;
    }
    if (it.kind === "review") {
      const r = l.review, c = r.criteria, bad = c.passed < c.total;
      const seg = Array.from({ length: c.total }, (_, i) => `<i class="${i < c.passed ? "ok" : ""}"></i>`).join("");
      const shots = r.shots.map((s, i) => { const c3 = shotColors[i % 3]; return `<figure class="shot" style="--c1:${c3[0]};--c2:${c3[1]};--w:${c3[2]}"><div class="img"><u></u><u></u></div><figcaption class="cap">${esc(s)}</figcaption></figure>`; }).join("");
      const rej = S.rejecting ? `<div class="reject"><label for="rj">打回原因 · 会原样发给 ${esc(l.name)}</label><textarea id="rj" placeholder="哪里不对？一句话就行" aria-label="打回原因"></textarea>
        <div class="chips">${["截图对不上结论", "漏了边界情况", "没实机验证"].map((t) => `<button type="button" class="chip" data-act="chip" data-t="${t}">${t}</button>`).join("")}</div>
        <div class="rj-row"><span><kbd>↵</kbd> 发出 · <kbd>Esc</kbd> 取消</span><button type="button" class="btn pri" style="padding:6px 14px" data-act="rj-send">打回并发出</button></div></div>` : "";
      return `<div class="hero ${k.cls}">${head}<h1 class="sm">${esc(r.conclusion)}</h1>
        <div class="meter ${bad ? "warn" : ""}">${seg}<span>${bad ? `验收标准 ${c.passed}/${c.total} · 还有 ${c.total - c.passed} 条没达成，通过前看一眼` : `验收标准 ${c.passed}/${c.total} 全部达成`}</span></div>
        <div class="shots">${shots}</div>
        <div class="acts"><button class="btn pri good" data-act="approve"><kbd>A</kbd>${bad ? "仍然通过" : "通过"}</button><button class="btn bad" data-act="reject"><kbd>R</kbd>打回…</button><button class="btn ghost" data-act="snooze"><kbd>E</kbd>稍后</button></div>${rej}</div>`;
    }
    if (it.kind === "stuck") {
      const deps = (l.dependsOn || []).map((id) => { const d = L(id); return `<span class="dep ${STATE_CLS[d.state]}" style="--cb:var(--paper-3);--ci:var(--ink-2)">${esc(d.name)}<em>${STATE_LABEL[d.state]}</em></span>`; }).join("");
      const waiting = (l.dependsOn || []).filter((id) => L(id).state !== "done").length;
      return `<div class="hero ${k.cls}">${head}<h1 class="sm">${esc(l.idleReason)}</h1>
        <p class="why">已停 ${age(l.updatedMin)}${l.dependsOn ? `，还在等 ${waiting} 件` : "，没有任何人在等它"}。</p>
        ${deps ? `<div class="deps">${deps}</div>` : ""}
        <div class="acts"><button class="btn pri" data-act="urge"><kbd>U</kbd>催一下</button><button class="btn ghost" data-act="snooze"><kbd>E</kbd>稍后</button></div></div>`;
    }
    return `<div class="hero ${k.cls}">${head}<h1 class="sm">${esc(it.text)}</h1>
      <div class="acts"><button class="btn pri good" data-act="ack"><kbd>A</kbd>知道了</button><button class="btn ghost" data-act="snooze"><kbd>E</kbd>稍后</button></div></div>`;
  }
  const cls = STATE_CLS[l.state];
  return `<div class="hero ${cls}"><div class="d-kicker ${cls}"><span class="tag">${STATE_LABEL[l.state]}</span><span class="age">${l.updatedMin ? age(l.updatedMin) + "前有动静" : "刚刚有动静"}</span></div>
    <div class="d-who"><b>${esc(l.name)}</b> · ${esc(l.project)}</div><h1 class="sm">${esc(l.thing)}</h1>
    ${l.state === "run" ? `<div class="working"><span>${esc(l.activity || "进行中")}</span><span class="bar"></span></div>` : l.state === "done" ? '<p class="why">你已验收通过，这件事结了。</p>' : ""}
    ${!queue().length ? '<button class="back-clear" data-act="clear">← 回到清零画面</button>' : ""}</div>`;
}

function renderDetail() {
  const el = $("#detail");
  if (!S.sel) return renderClear(el);
  const it = S.sel.t === "item" ? S.items.find((i) => i.id === S.sel.id) : null;
  const l = currentLeader();
  el.innerHTML = `<div class="d-scroll" id="dscroll">${heroHtml(it, l)}
    <div class="d-cols"><section id="steps-col">${stepsHtml(l)}</section><section id="thread-col">${threadHtml(l)}</section></div></div>
    <form class="composer" id="composer" autocomplete="off"><input id="cmp" type="text" placeholder="对「${esc(l.name)}」追问或补充指示…" aria-label="对 ${esc(l.name)} 说一句"><button class="send" type="submit">发送 <kbd>↵</kbd></button></form>`;
  const cmp = $("#cmp");
  cmp.value = draft[l.id] || "";
  cmp.addEventListener("input", () => (draft[l.id] = cmp.value));
  if (S.rejecting) setTimeout(() => $("#rj") && $("#rj").focus(), 0);
}

function renderClear(el) {
  const work = S.leaders.filter((l) => l.state === "run");
  const sn = snoozed().length;
  el.innerHTML = `<div class="clear"><svg class="ring" viewBox="0 0 84 84" fill="none" stroke="var(--news)" stroke-width="4" stroke-linecap="round" stroke-linejoin="round"><circle cx="42" cy="42" r="40" transform="rotate(-90 42 42)"/><path d="M26 43l11 11 21-23"/></svg>
    <h1>清零。</h1>
    <p class="sub">没有人在等你拍板了。这一轮你处理了 <b>${S.handled}</b> 件。</p>
    ${sn ? `<button class="snz-link" data-act="unsnooze">稍后里还有 ${sn} 件 · 重新打开</button>` : ""}
    <div class="w-h">此刻正在干活 · ${work.length} 位 LEADER</div>
    <div class="w-grid">${work.map((l) => { const p = progress(l); return `<button class="wcard" data-act="leader" data-id="${l.id}"><b>${esc(l.name)}</b><span class="act">${esc(l.activity || l.thing)}</span><span class="pb"><i style="width:${(p.done / p.total) * 100}%"></i></span><span class="ft"><span>${p.done}/${p.total} 步</span><span>${l.updatedMin ? age(l.updatedMin) + "前" : "刚刚"}</span></span></button>`; }).join("")}</div></div>`;
}

function renderKeys() {
  const it = S.sel && S.sel.t === "item" ? S.items.find((i) => i.id === S.sel.id) : null;
  const k = (key, t) => `<span><kbd>${key}</kbd>${t}</span>`;
  let ctx = "";
  if (it) ctx = { ask: k("1–3", "选项") + k("E", "稍后"), review: k("A", "通过") + k("R", "打回") + k("E", "稍后"), stuck: k("U", "催一下") + k("E", "稍后"), news: k("A", "知道了") + k("E", "稍后") }[it.kind];
  $("#keys").innerHTML = `${k("J", "下一件")}${k("K", "上一件")}${ctx}${k("↵", "对 Leader 说话")}${k("N", "新开任务")}${k("Z", "撤销")}<span class="sp">总控台 · ⌘M</span>`;
}

/* ---------- selection ---------- */
function select(sel) { S.sel = sel; S.rejecting = false; renderAll(); }
function move(d) {
  const q = queue();
  if (!q.length) return;
  const cur = S.sel && S.sel.t === "item" ? q.findIndex((i) => i.id === S.sel.id) : -1;
  const n = cur < 0 ? (d > 0 ? 0 : q.length - 1) : Math.max(0, Math.min(q.length - 1, cur + d));
  select({ t: "item", id: q[n].id });
}
const curItem = () => (S.sel && S.sel.t === "item" ? S.items.find((i) => i.id === S.sel.id) : null);

/* ---------- events ---------- */
document.addEventListener("click", (e) => {
  const b = e.target.closest("[data-act]");
  if (!b) return;
  const a = b.dataset.act, it = curItem();
  if (a === "item") select({ t: "item", id: b.dataset.id });
  else if (a === "leader") { const lit = itemOf(b.dataset.id); select(lit ? { t: "item", id: lit.id } : { t: "leader", id: b.dataset.id }); }
  else if (a === "opt" && it) answer(it, +b.dataset.i);
  else if (a === "approve" && it) approve(it);
  else if (a === "reject") startReject();
  else if (a === "chip") { const ta = $("#rj"); ta.value = (ta.value ? ta.value + "；" : "") + b.dataset.t; ta.focus(); }
  else if (a === "rj-send") sendReject();
  else if (a === "urge" && it) urge(it);
  else if (a === "ack" && it) ack(it);
  else if (a === "snooze" && it) snooze(it);
  else if (a === "undo") undo();
  else if (a === "clear") select(null);
  else if (a === "unsnooze") { S.items.forEach((i) => (i.snoozed = false)); const q = queue(); S.sel = q[0] ? { t: "item", id: q[0].id } : null; renderAll(); }
});
function startReject() { if (!curItem() || curItem().kind !== "review") return; S.rejecting = true; renderDetail(); }
function sendReject() {
  const ta = $("#rj"), it = curItem();
  if (!ta || !it) return;
  const v = ta.value.trim();
  if (!v) { ta.focus(); ta.style.borderColor = "var(--stuck)"; return; }
  reject(it, v);
}
document.addEventListener("submit", (e) => {
  e.preventDefault();
  if (e.target.id === "composer") {
    const inp = $("#cmp"), v = inp.value.trim(), l = currentLeader();
    if (!v || !l) return;
    draft[l.id] = ""; inp.value = "";
    sendTo(l, v);
  } else if (e.target.id === "newtask") {
    const inp = $("#nt-input"), v = inp.value.trim();
    if (!v) return;
    inp.value = ""; inp.blur();
    newTask(v);
  }
});
document.addEventListener("keydown", (e) => {
  const t = e.target, typing = t.matches && t.matches("input,textarea");
  if (typing) {
    if (e.key === "Escape") { if (t.id === "rj") { S.rejecting = false; renderDetail(); } else t.blur(); }
    else if (t.id === "rj" && e.key === "Enter" && !e.shiftKey && !e.isComposing) { e.preventDefault(); sendReject(); }
    return;
  }
  if (e.metaKey || e.ctrlKey || e.altKey) return;
  const it = curItem(), k = e.key.toLowerCase();
  if (k === "j" || k === "arrowdown") { e.preventDefault(); move(1); }
  else if (k === "k" || k === "arrowup") { e.preventDefault(); move(-1); }
  else if (k === "z") undo();
  else if (k === "n") { e.preventDefault(); $("#nt-input").focus(); }
  else if (k === "enter") { if (document.activeElement.closest && document.activeElement.closest("button")) return; e.preventDefault(); const c = $("#cmp"); if (c) c.focus(); }
  else if (k === "escape") { if (S.rejecting) { S.rejecting = false; renderDetail(); } else if (!queue().length && S.sel) select(null); }
  else if (it) {
    if (it.kind === "ask" && /^[1-9]$/.test(k) && L(it.lid).ask.options[+k - 1]) answer(it, +k - 1);
    else if (it.kind === "review" && k === "a") approve(it);
    else if (it.kind === "review" && k === "r") { e.preventDefault(); startReject(); }
    else if (it.kind === "stuck" && k === "u") urge(it);
    else if (it.kind === "news" && k === "a") ack(it);
    else if (k === "e") snooze(it);
  }
});

const first = queue()[0];
S.sel = first ? { t: "item", id: first.id } : null;
renderAll();
window.__inbox = S;
})();
