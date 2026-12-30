'use strict'
const $ = (id) => document.getElementById(id)
const esc = (x) =>
  String(x ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
const paths = {
  clock: 'M3 4v6h6M3 10a9 9 0 1 1 2 8M12 7v6l4 2',
  plus: 'M12 4v16M4 12h16',
  up: 'M12 20V4M5 11l7-7 7 7',
  pen: 'M4 16 17 3l4 4L8 20l-5 1zM14 6l4 4',
  swap: 'M3 7h17l-4-4M21 17H4l4 4',
  close: 'M6 6l12 12M6 18 18 6',
  arrow: 'M3 12h17m-6-6 6 6-6 6',
  quote: 'M4 6h6v7l-4 5M4 6v7h6M14 6h6v7l-4 5M14 6v7h6',
}
const icon = (name) =>
  `<svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${paths[name]}"/></svg>`
document.querySelectorAll('[data-icon]').forEach((el) => (el.innerHTML = icon(el.dataset.icon)))
const btn = (act, label, value = '', cls = 'link') =>
  `<button type="button" class="${cls}" data-act="${act}" data-value="${esc(value)}">${label}</button>`
const stamp = (time) =>
  new Date(time).toLocaleString('zh-CN', {
    month: 'numeric',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  })
const pad = (i) => String(i + 1).padStart(2, '0')
const dialog = document.querySelector('dialog')
const key = 'office.desk.v1'
const SEC = 'secretary'
let state = { person: SEC, threads: {}, custom: [], notes: [], base: [] }
try {
  Object.assign(state, JSON.parse(localStorage.getItem(key)))
} catch {}
function save() {
  try {
    localStorage.setItem(key, JSON.stringify(state))
  } catch {
    $('status').hidden = false
    $('status').textContent = '浏览器无法保存，刷新可能丢失本次内容。'
  }
}
let tasks = [],
  offline = false,
  selected = ''
const task = (id) => tasks.find((t) => t.id === id)
const thread = (id) => (state.threads[id] ??= { messages: [], draft: '', tab: 0, caret: 0 })
const secretaryKey = (id) => SEC + ':' + id
const ownerKey = () => (state.person === SEC ? secretaryKey(state.target) : state.person)
const current = () => thread(ownerKey())
const active = () => task(state.person === SEC ? state.target : state.person)
const conversations = () => tasks.flatMap((t) => [t.id, secretaryKey(t.id)])
const isSecretary = (id) => id === SEC || id.startsWith(SEC + ':')
const taskId = (id) => (id.startsWith(SEC + ':') ? id.slice(SEC.length + 1) : id)
const nameOf = (id) => (isSecretary(id) ? '秘书' : task(id)?.leader || '任务负责人')
const notes = (t) => state.notes.filter((n) => n.id === t.id)
const question = (t) => notes(t).at(-1)?.pending ?? t.question
const latest = (t) =>
  [...thread(t.id).messages, ...thread(secretaryKey(t.id)).messages]
    .filter((m) => m.taskId === t.id && m.role === 'assistant' && !m.shared)
    .sort((a, b) => b.time - a.time)[0]?.content || t.brief
const materials = (t) =>
  t.materials.length ? t.materials : [{ title: '任务说明', body: t.brief, source: '任务摘要' }]
const label = (id) => nameOf(id) + ' · ' + task(taskId(id))?.title
const tabs = ['工作材料', '变更对照', '决策与验收', '各线进展']
const statusOf = (c) =>
  c.pending ? '回复中' : c.failed ? '可重试' : c.unread ? '新回复' : c.draft ? '草稿' : ''
function avatar(id) {
  const sec = id === SEC
  return `<svg viewBox="0 0 48 48" class="avatar" style="background:${sec ? '#dce8de' : '#ece1cd'}" aria-hidden="true">
  <path fill="#28483e" d="${sec ? 'M10 34Q7 7 24 7T38 34Z' : 'M12 23V12L24 6 36 11V24Z'}"/>
  <path fill="#fff6dc" stroke="#28483e" stroke-width="1.4" d="M14 18Q22 18 27 12L34 18V23A10 10 0 0 1 14 23Z"/>
  <path fill="#28483e" d="M6 48Q8 35 24 35T42 48"/>
  <path fill="#fff6dc" d="M17 36L24 43 31 36Z"/>
  <path stroke="#28483e" stroke-width="2" d="M20 21v2M28 21v2"/>
  <path stroke="#28483e" fill="none" d="M22 27q2 2 4 0${sec ? 'M16 22a4 4 0 1 0 8 0a4 4 0 1 0-8 0M24 22a4 4 0 1 0 8 0a4 4 0 1 0-8 0' : ''}"/></svg>`
}
function record(n) {
  return `<div class="block"><div class="meta">${stamp(n.time)} · 我的${esc(n.kind)}</div>${n.original ? `<div class="meta">原问题 · ${esc(n.original)}</div>` : ''}<div class="copy">${esc(n.text)}</div><small>${n.pending ? '仍待确认 · ' + esc(n.pending) : '已处理当时的待决问题'}</small></div>`
}
const plainReply = (text) => text.replace(/\*\*([^*]+?)\*\*/g, '$1')
function replayFacts(t) {
  const alt = alternatives[t.id]
  if (!alt) return []
  const gap = t.materials[2]?.body || ''
  const direction = t.id === 'web' ? '已拍板，不另建 downloads.json。' : ''
  return [
    '历史方案：' + direction + alt[2] + '。' + alt[3],
    '当时的证据缺口：' + (gap.length > 160 ? gap.slice(0, 160) + '…' : gap || '未提供'),
  ]
}
function summary(t, i) {
  const c = thread(t.id)
  const secretary = thread(secretaryKey(t.id))
  const recent = [...c.messages, ...thread(secretaryKey(t.id)).messages]
    .filter((m) => m.taskId === t.id)
    .sort((a, b) => b.time - a.time)[0]
  return `<div class="block"><div class="row"><span class="number">${pad(i)}</span><h3 class="grow">${esc(t.title)}</h3>${btn('person', '请负责人来', t.id, 'light')}</div>
  <div class="meta">${esc(t.leader)} · ${statusOf(c) || (latest(t) === t.brief ? '历史摘要' : '最新回复')}</div>
  <div class="copy">${esc(plainReply(recent?.role === 'assistant' ? recent.content : latest(t)))}</div>
  ${replayFacts(t).map((line) => `<p class="copy">${esc(line)}</p>`).join('')}
  ${recent?.role === 'user' ? `<div class="quote">最近追问 · ${esc(recent.content)}</div>` : ''}
  ${notes(t).length ? record(notes(t).at(-1)) : ''}
  <div class="row"><b class="grow">${question(t) ? (alternatives[t.id] && !notes(t).length ? '历史问题 · ' : '当前待决 · ') + esc(question(t)) : '暂无待决'}</b>${btn('target', secretary.draft ? '继续秘书草稿' : '与秘书讨论', t.id)}</div></div>`
}
// Align unchanged lines and pair adjacent deletions with insertions.
function compare(a, b) {
  const split = (s) =>
    String(s)
      .split(/\r?\n|(?<=[。；])/)
      .filter(Boolean)
  const x = split(a),
    y = split(b),
    rows = []
  const bounded = x.length * y.length < 500000 && x.length + y.length < 5000
  const dp = bounded ? Array.from({ length: x.length + 1 }, () => new Uint32Array(y.length + 1)) : null
  if (dp)
    for (let i = x.length - 1; i >= 0; i--)
      for (let j = y.length - 1; j >= 0; j--)
        dp[i][j] = x[i] === y[j] ? 1 + dp[i + 1][j + 1] : Math.max(dp[i + 1][j], dp[i][j + 1])
  let i = 0,
    j = 0
  while (i < x.length || j < y.length) {
    if (x[i] === y[j] || !dp) {
      rows.push([x[i++], y[j++]])
      continue
    }
    const left = [],
      right = []
    while ((i < x.length || j < y.length) && x[i] !== y[j]) {
      if (j === y.length || (i < x.length && dp[i + 1][j] >= dp[i][j + 1])) left.push(x[i++])
      else right.push(y[j++])
    }
    for (let k = 0; k < Math.max(left.length, right.length); k++) rows.push([left[k], right[k]])
  }
  return rows
    .map(
      ([l, r]) =>
        `<div class="${l !== r && l ? 'remove' : ''}">${esc(l)}</div><div class="${l !== r && r ? 'add' : ''}">${esc(r)}</div>`,
    )
    .join('')
}
// Editorial summaries of the alternatives described in the replay materials.
const alternatives = {
  e2e: [
    '沿用旧用例',
    '旧用例推导新用例，再会审代码。',
    '提议按源码建清单',
    '扫描 2.11 入口，实跑录制预期，会审时用故障注入检查断言。',
  ],
  win7: [
    '内嵌浏览器',
    '回到 VS Code 1.70.2，预计需要数周。',
    '改用随包浏览器',
    '内置 Bun 运行 Playwright MCP，驱动 Chromium 109。',
  ],
  mr52: [
    '方案 B · 延后修复',
    '先解除 Draft，五个 P2 问题留到后续。',
    '方案 A · 先修再审',
    '处理 F1–F5 与 F8，增加 10 条单测，流水线通过后解除 Draft。',
  ],
  web: [
    '另建下载清单',
    '增加 downloads.json，单独维护下载信息。',
    '扩展已有清单',
    '给 stable/manifest.json 追加 files，保留 schema_version 与客户端 latest.json。',
  ],
}
function comparison(t) {
  const list = materials(t).slice()
  if (list.length === 1 && list[0].body === t.brief) {
    const revisions = notes(t).map((n) => ({ title: n.kind + ' · ' + stamp(n.time), body: n.text }))
    list.push(...revisions)
    if (!revisions.length)
      return `<p class="copy">目前只有一份材料。保存决策或验收结论后，可与任务交代并排核对。</p>`
  }
  if (list.length === 1) list.unshift({ title: '任务摘要', body: t.brief })
  const [a, b] = current().pair?.every((i) => i < list.length) ? current().pair : [0, 1]
  const select = (i, index) =>
    `<select aria-label="${index ? '对照材料' : '基准材料'}" data-side="${index}">${list.map((m, k) => `<option value="${k}" ${i === k ? 'selected' : ''}>${esc(m.title)}</option>`).join('')}</select>`
  const alt = alternatives[t.id]
  const overview =
    alt && t.materials.length >= 3
      ? `<div class="options"><div><small>原路径或备选</small><h3>${alt[0]}</h3>${alt[1]}</div><div><small>历史方案</small><h3>${alt[2]}</h3>${alt[3]}</div></div>
    <div class="source">据材料 02 整理 · ${esc(list[1].source)}</div>
    <div class="block"><h3>当时还缺什么证据</h3><p class="copy">${esc(list[2].body)}</p>${btn('cite', '引用证据缺口', 2, 'light')}</div>`
      : ''
  return `${overview}<h3>原文对照</h3><p class="meta">按行或句子比较，左侧标出移除，右侧标出新增。</p><br>
    <div class="row">${select(a, 0)}${icon('arrow')}${select(b, 1)}</div>
    <div class="diff">${compare(list[a].body, list[b].body)}</div>`
}
function paper(restore = false) {
  const t = active(),
    c = current(),
    el = $('paper'),
    pos = restore ? c.scroll : 0
  $('pick').hidden = true
  $('tabs').innerHTML = tabs
    .map((s, i) => `<button data-act="tab" data-value="${i}" aria-pressed="${i === c.tab}">${s}</button>`)
    .join('')
  const files = materials(t)
  const heading = `<div class="row"><span class="eyebrow grow">${state.custom.includes(t) ? '新任务' : '历史回放'}　/　${esc(t.leader)}</span>${btn('switch', '换任务 ' + icon('swap'))}</div><h1>${esc(t.title)}</h1>`
  if (c.tab === 3) {
    el.innerHTML =
      `<div class="eyebrow">秘书简报　/　${tasks.length} 条工作线</div><h1>还有 ${tasks.filter(question).length} 件事待定</h1>` +
      tasks.map(summary).join('')
  } else if (c.tab === 2) {
    el.innerHTML =
      heading +
      btn('note', icon('pen') + '记一条', '', 'light') +
      (notes(t).length
        ? notes(t).reverse().map(record).join('')
        : '<p class="copy">尚无记录。只有你明确保存的决定与验收结果会出现在这里。</p>')
  } else if (c.tab === 1) {
    el.innerHTML = heading + comparison(t)
  } else {
    el.innerHTML =
      heading +
      `<p class="copy">${esc(t.brief)}</p><div class="meta">${files.length} 份材料　·　选中文字可引用提问</div>` +
      files
        .map(
          (
            m,
            i,
          ) => `<section class="block"><div class="row"><span class="number">${pad(i)}</span><h2 class="grow">${esc(m.title)}</h2>${btn('cite', icon('quote') + '引用', i)}</div>
      <div class="copy">${esc(m.body)}</div><div class="source">${esc(m.source)}</div></section>`,
        )
        .join('')
  }
  el.scrollTop = pos || 0
}

function entry(m, id) {
  const user = m.role === 'user'
  return `<div class="entry ${m.role}"><div class="meta">${esc(user ? '我' : nameOf(id))}　${stamp(m.time)}${m.title ? ' · ' + esc(m.title) : ''}${m.shared ? ' · 已附各线摘要' : ''}${m.incomplete ? ' · 暂无回复' : ''}</div>
    ${m.quote ? `<details class="quote"><summary>引用材料</summary>${esc(m.quote)}</details>` : ''}
    <div class="copy">${esc(user ? m.content : plainReply(m.content))}</div></div>`
}
function feed(bottom = true) {
  const c = current(),
    t = active(),
    sec = state.person === SEC,
    el = $('feed')
  const before = el.scrollTop
  const n = notes(t).at(-1)
  el.innerHTML = `<div class="eyebrow">${sec ? '秘书提要' : '负责人带来的材料'}　/　${n ? '个人记录' : state.custom.includes(t) ? '任务交代' : '历史回放'}</div>
    <h2 class="intro">${sec && question(t) ? '这件事还等你定' : esc(t.title)}</h2>
    ${question(t) ? `<div class="ask">${esc(question(t))}</div>` : `<div class="copy">已记录 · ${esc(n?.text || t.brief)}</div>`}
    <div class="row">${sec ? btn('person', '请 ' + esc(t.leader) + ' 来 ' + icon('arrow'), t.id, 'light') : btn('target', '与秘书讨论', t.id, 'light')}
    ${btn('tab', sec ? '各线进展 · ' + tasks.filter(question).length + ' 项待决' : '翻看材料', sec ? 3 : 0)}</div>
    ${c.messages.map((m) => entry(m, state.person)).join('')}
    ${c.pending ? '<div class="block meta">正在等模型回复，可能需要一分钟。可以先换人讨论。</div>' : ''}
    ${c.failed ? `<div class="block error">${esc(c.failed)}<div class="row">${btn('retry', '重新发送', '', 'light')}${btn('dismiss', '放弃重试')}</div></div>` : ''}`
  el.scrollTop = bottom ? el.scrollHeight : before
}
function alerts() {
  $('alerts').innerHTML = conversations()
    .filter((id) => id !== ownerKey() && (thread(id).unread || thread(id).pending || thread(id).failed))
    .map((id) =>
      btn(
        'person',
        esc(isSecretary(id) ? label(id) : nameOf(id)) + ' · ' + statusOf(thread(id)),
        id,
        'light',
      ),
    )
    .join('')
}
function editor() {
  const c = current()
  $('quote').innerHTML = c.quote
    ? `<div class="quote row"><span class="grow truncate" title="${esc(c.quote)}">${esc(c.quote)}</span>${btn('clear', '移除')}</div>`
    : ''
  $('send').disabled = !!c.pending || !c.draft.trim()
}
function render() {
  dialog.close()
  const c = current(),
    t = active()
  c.unread = false
  $('sharing').hidden = state.person !== SEC
  $('summaries').checked = false
  $('who').innerHTML =
    avatar(state.person) +
    `<div class="grow"><h2>${esc(nameOf(state.person))}</h2><div class="meta">${offline ? '缓存 · ' : ''}${state.person === SEC ? '当前 · ' + esc(t.title) : esc(t.title)}</div></div>` +
    btn('switch', icon('swap') + '换人')
  paper(true)
  feed()
  alerts()
  $('draft').value = c.draft
  $('draft').placeholder = '跟' + nameOf(state.person) + '说点什么…'
  editor()
  $('draft').setSelectionRange(c.caret, c.caret)
  save()
}
function choose(id, target) {
  state.person = isSecretary(id) ? SEC : id
  if (target) state.target = target
  else if (id.startsWith(SEC + ':')) state.target = taskId(id)
  render()
  $('draft').focus({ preventScroll: true })
}
function popup(title, html) {
  $('modal').innerHTML =
    `<div class="row"><h2 class="grow">${title}</h2>${btn('close', '关闭 ' + icon('close'))}</div>` + html
  if (!dialog.open) dialog.showModal()
}
function switcher() {
  popup(
    '请谁到桌前？',
    `<div class="scroll">${[SEC, ...tasks.map((t) => t.id)].map((id) => btn('person', avatar(id) + `<span class="grow"><b>${esc(nameOf(id))}</b><br><small>${esc(task(id)?.title || '各线进展和待决事项')}</small></span><small>${statusOf(thread(id === SEC ? secretaryKey(state.target) : id)) || (state.person === id ? '在桌前' : '')}</small>`, id, 'choice')).join('')}</div>`,
  )
}
function history(id = ownerKey()) {
  const ids = conversations()
  const all = ids
    .flatMap((k) => thread(k).messages.map((m) => ({ ...m, owner: k })))
    .concat(state.notes.map((n) => ({ ...n, owner: n.id })))
  const view = all
    .filter((m) => id === 'all' || m.owner === id || (m.kind && m.id === taskId(id)))
    .sort((a, b) => a.time - b.time)
  popup(
    '完整记录',
    `<select id="scope" aria-label="记录范围"><option value="all">全部记录</option>${ids.map((k) => `<option value="${esc(k)}" ${k === id ? 'selected' : ''}>${esc(label(k))}</option>`).join('')}</select>
    <div class="scroll" id="log">${view.map((m) => (m.kind ? `<h3>${esc(task(m.id)?.title)}</h3>` + record(m) : entry(m, m.owner))).join('') || '还没有对话或决定。'}</div>`,
  )
  $('scope').onchange = (e) => history(e.target.value)
  $('log').scrollTop = $('log').scrollHeight
}
function note() {
  const t = active()
  popup(
    '记录决定与验收',
    `<form class="scroll" id="decision"><p>${esc(t.title)}</p><br>
    <label>记录类型<select name="kind"><option>决策</option><option>验收通过</option><option>验收不通过</option></select></label>
    <div class="quote">${esc(question(t) || '当前没有待决问题')}</div>
    <label>我的结论<textarea name="text" required rows="4" autofocus>${esc(current().draft)}</textarea></label>
    <label>仍待确认的问题（留空表示当前问题已处理）<textarea name="pending" rows="2" placeholder="${esc(question(t))}"></textarea></label>
    <div class="row"><small class="grow">后续对话会参考这条记录，不会更改实际任务。</small><button class="primary">保存记录</button></div></form>`,
  )
  $('decision').onsubmit = (e) => {
    e.preventDefault()
    const f = new FormData(e.target)
    if (!f.get('text').trim()) return
    state.notes.push({
      id: t.id,
      time: Date.now(),
      kind: f.get('kind'),
      original: question(t),
      text: f.get('text').trim(),
      pending: f.get('pending').trim(),
    })
    current().tab = 2
    current().scroll = 0
    render()
  }
}
function create() {
  popup(
    '交代新任务',
    `<form class="scroll" id="create">
    <label>任务名称<input name="title" required autofocus maxlength="100"></label>
    <label>负责人<input name="leader" placeholder="默认由新任务负责人接手" maxlength="40"></label>
    <label>交代内容与材料<textarea required rows="5" name="brief" placeholder="目标、限制、交付物或验收标准…"></textarea></label>
    <label>先讨论什么（可选）<input name="question"></label>
    <small>仅用于对话试验，不创建实际任务。发送将经本机 Codex 调用模型，消耗额度。</small><br><br>
    <button class="primary">交给负责人并发送</button></form>`,
  )
  $('create').onsubmit = (e) => {
    e.preventDefault()
    const f = new FormData(e.target),
      get = (k) => f.get(k).trim()
    if (!get('title') || !get('brief')) return
    const t = {
      id: 'local-' + Date.now(),
      title: get('title'),
      leader: get('leader') || '新任务负责人',
      brief: get('brief'),
      question: get('question') || '如何安排第一步，哪些地方需要我确认？',
      materials: [{ title: '任务交代', body: get('brief'), source: '我的交代' }],
    }
    tasks.push(t)
    state.custom.push(t)
    choose(t.id)
    send(t.brief + '\n' + t.question)
  }
}
function context(t, quote, include) {
  const selected = [
    '本次引用：' + (quote || '无'),
    '当前任务个人记录（优先于历史材料）：' + JSON.stringify(notes(t)),
  ].join('\n')
  if (!include) return selected
  const lines = tasks.map((item) => {
    const last = thread(item.id).messages.at(-1)
    const note = notes(item).at(-1)
    const progress = latest(item)
    return [
      item.title + '（' + item.leader + '）',
      ...replayFacts(item),
      alternatives[item.id] && '历史问题：' + item.question,
      progress === item.brief && !alternatives[item.id] && '任务说明：' + item.brief.slice(0, 550),
      progress !== item.brief && '最近对话（仅供参考）：' + plainReply(progress).slice(0, 550),
      note && '最新个人记录：' + note.kind + ' · ' + note.text,
      (note || !alternatives[item.id]) && '当前待决：' + (question(item) || '已处理'),
      last?.role === 'user' && '最近追问：' + last.content.slice(0, 200),
    ].filter(Boolean).join('；')
  })
  return [selected, '工作线摘要：', ...lines].join('\n')
}
async function send(message, retry = false) {
  const id = ownerKey(),
    c = current(),
    t = active()
  if (c.pending || (!retry && !message.trim())) return
  const include = isSecretary(id) && $('summaries').checked
  $('summaries').checked = false
  const turn = retry
    ? c.messages.at(-1)
    : { role: 'user', content: message, title: t.title, taskId: t.id, quote: c.quote, time: Date.now() }
  if (!turn || turn.taskId !== t.id) return
  const history = c.messages
    .filter((m) => m !== turn && m.taskId === t.id && !m.incomplete && (include || !m.shared))
    .slice(-32)
    .map(({ role, content }) => ({ role, content }))
  const payload = {
    role: isSecretary(id) ? SEC : 'leader',
    task: t,
    message: turn.content,
    history,
    context: context(t, turn.quote, include),
  }
  if (include) payload.includeSummaries = true
  while (history.length && new Blob([JSON.stringify(payload)]).size > 124000) history.shift()
  turn.shared = include
  turn.incomplete = true
  if (!retry) {
    c.messages.push(turn)
    c.quote = ''
    c.draft = $('draft').value = ''
    c.caret = 0
  }
  c.pending = true
  c.failed = ''
  save()
  editor()
  feed()
  $('draft').focus({ preventScroll: true })
  try {
    const response = await fetch('/chat', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    })
    const data = await response.json()
    if (!response.ok || !data.reply?.trim()) throw Error(data.error || '没有收到有效回复')
    turn.incomplete = false
    c.messages.push({
      role: 'assistant',
      content: data.reply,
      time: Date.now(),
      title: t.title,
      taskId: t.id,
      shared: include,
    })
  } catch (e) {
    c.failed = '未收到回复，可重试。' + e.message
  } finally {
    c.pending = false
    c.unread = id !== ownerKey()
    save()
    if (!c.unread) {
      const el = $('feed')
      feed(el.scrollHeight - el.scrollTop - el.clientHeight < 90)
      $('send').disabled = !c.draft.trim()
    }
    if (current().tab === 3 && !getSelection().toString() && !$('paper').contains(document.activeElement))
      paper(true)
    alerts()
  }
}

function cite(text) {
  current().quote = active().title + ' · ' + text
  $('pick').hidden = true
  getSelection().removeAllRanges()
  editor()
  save()
  $('draft').focus()
}
$('paper').onmouseup = () => {
  const s = getSelection()
  selected = s.toString().trim()
  if (
    current().tab === 3 ||
    !selected ||
    !$('paper').contains(s.anchorNode) ||
    !$('paper').contains(s.focusNode)
  )
    return
  const rect = s.getRangeAt(0).getBoundingClientRect()
  const pick = $('pick')
  pick.style.left = Math.max(4, Math.min(rect.left, innerWidth - 135)) + 'px'
  pick.style.top = Math.max(6, Math.min(rect.bottom + 5, innerHeight - 48)) + 'px'
  pick.hidden = false
}
$('pick').onclick = () => cite(selected)
document.addEventListener('pointerdown', (e) => {
  if (e.target !== $('pick')) $('pick').hidden = true
})
$('paper').onscroll = () => {
  $('pick').hidden = true
  current().scroll = $('paper').scrollTop
  save()
}
$('paper').onchange = (e) => {
  const c = current()
  c.pair ??= [0, 1]
  c.pair[Number(e.target.dataset.side)] = Number(e.target.value)
  paper(true)
  save()
}
$('draft').oninput = (e) => {
  current().draft = e.target.value
  current().caret = e.target.selectionStart
  save()
  editor()
}
$('draft').onselectionchange = (e) => {
  if (document.activeElement === e.target) {
    current().caret = e.target.selectionStart
    save()
  }
}
$('draft').onkeydown = (e) => {
  if (e.key === 'Enter' && !e.shiftKey && !e.isComposing && e.keyCode !== 229) {
    e.preventDefault()
    send(current().draft)
  }
}
$('composer').onsubmit = (e) => {
  e.preventDefault()
  send(current().draft)
}
document.addEventListener('click', (e) => {
  const b = e.target.closest('button[data-act]')
  if (!b) return
  const { act, value } = b.dataset
  const c = current()
  switch (act) {
    case 'switch':
      switcher()
      break
    case 'person':
      choose(value)
      break
    case 'target':
      choose(SEC, value)
      current().tab = 0
      paper()
      save()
      break
    case 'tab':
      c.tab = Number(value)
      c.scroll = 0
      paper()
      save()
      break
    case 'note':
      note()
      break
    case 'new':
      create()
      break
    case 'close':
      dialog.close()
      break
    case 'history':
      history()
      break
    case 'clear':
      c.quote = ''
      editor()
      save()
      break
    case 'cite': {
      const m = materials(active())[Number(value)]
      cite(m.title + '\n' + m.body)
      break
    }
    case 'retry':
      send('', true)
      break
    case 'dismiss':
      c.failed = ''
      feed()
      save()
      break
    case 'reload':
      location.reload()
      break
  }
})
function dateLabel() {
  $('today').textContent = new Date().toLocaleDateString('zh-CN', {
    month: 'long',
    day: 'numeric',
    weekday: 'long',
  })
}
async function start() {
  document.querySelectorAll('header button').forEach((b) => (b.disabled = true))
  dateLabel()
  document.addEventListener('visibilitychange', dateLabel)
  try {
    const r = await fetch('/cases.json', { cache: 'no-store' })
    const list = await r.json()
    if (!r.ok || !Array.isArray(list) || !list.length) throw Error()
    state.base = list
  } catch {
    offline = true
  }
  tasks = [...state.base, ...state.custom]
  if (!tasks.length) {
    $('status').innerHTML =
      '未能读取 /cases.json，请确认办公室服务已启动。' + btn('reload', '重新加载', '', 'light')
    return
  }
  for (const c of Object.values(state.threads)) {
    if (c.pending) {
      c.pending = false
      c.failed = '页面刷新中断了等待，原问题可重试。重新发送可能再次消耗额度。'
    }
  }
  if (!task(state.target)) state.target = (tasks.find(question) || tasks[0]).id
  if (!task(state.person)) state.person = SEC

  document.querySelectorAll('header button').forEach((b) => (b.disabled = false))
  $('status').hidden = true
  document.querySelector('main').hidden = false
  render()
  if (current().draft) $('draft').focus({ preventScroll: true })
}
start()
