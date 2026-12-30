const paths={
plus:'M12 5v14M5 12h14',sun:'M12 2v2m0 16v2M2 12h2m16 0h2M5 5l1 1m12 12 1 1M5 19l1-1M18 6l1-1M17 12a5 5 0 1 1-10 0 5 5 0 1 1 10 0',reset:'M4 10a8 8 0 1 1 1 7M4 4v6h6',file:'M5 3h9l5 5v13H5zM14 3v5h5M9 12h6m-6 4h5',layers:'M3 7l9-5 9 5-9 5zM3 12l9 5 9-5M3 17l9 5 9-5',code:'M8 6l-6 6 6 6m8-12 6 6-6 6M14 4l-4 16',grid:'M3 3h7v7H3zM14 3h7v7h-7zM3 14h7v7H3zM14 14h7v7h-7z',down:'M6 9l6 6 6-6',next:'M9 6l6 6-6 6',up:'M12 20V4m-7 7 7-7 7 7',clock:'M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0M12 7v5l3 2',bookmark:'M6 3h12v18l-6-4-6 4z',chat:'M3 4h18v13H9l-6 4zM8 9h8m-8 4h5',check:'M4 12l5 5L20 6',arrow:'M4 12h16m-6-6 6 6-6 6',box:'M3 4h18v5H3zM5 9v11h14V9M10 13h4'}
const icon=k=>'<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round"><path d="'+paths[k]+'"/></svg>'
document.querySelectorAll('[data-i]').forEach(b=>b.innerHTML=icon(b.dataset.i))
const $=id=>document.getElementById(id), esc=x=>String(x??'').replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;')
const key='shiye.day.offline.v2'
function init(){
let tasks=[]
function add(name,title,owner,stage,why,rec,yes,alt,docs,proof,impact){
tasks.push({id:tasks.length,name,title,owner,stage,why,rec,yes,alt,docs,proof,impact,log:[],draft:'',side:'',tab:-1})
}
add('E2E 用例可信度','E2E 用例，怎样才算可信？','小禾','共创','昨天停在「跑绿了，并不代表用户真的完成了操作」。你想先找一条反例，再决定可信的标准。','先看「导出报告」。如果下载的是空文件，这条用例仍然会通过。','按结果断言推进','先扩大抽样',[
['导出报告','E2E-042 · 断网后重试下载。现有检查只等到「导出成功」提示。注入 0 字节文件后，测试依然通过。\n拟补充：打开文件，核对报告 ID、列名和 12 行测试数据。'],
['登录回放','E2E-018 · 登录后刷新页面，使用当前会话读取个人资料，核对用户名。令牌失效时，断言在读取资料处失败。'],
['续传记录','E2E-061 · 上传到 64% 时断网，恢复后等待进度 100%。服务端缺一片时进度仍为 100%，还需核对文件摘要。']
],'注入空文件和缺失分片后，旧断言都没报警。登录用例能识别失效会话。','先补两条反例，再把结果断言写进评审清单，约半天。')
add('Win10 验证变更','Win10 能改用虚拟机验证吗？','陈默','变更','原计划用三台真机回归。两台被发布组占用，按原方案要等到周四。','安装和升级先在虚拟机上跑，留一台真机验证驱动。今天就能拿到首轮结果。','同意混合验证','保留原方案',[
['资源排期','实验室 · W10-01 可用，02 / 03 周四 10:00 归还。虚拟机池有 4 个干净快照，均为 22H2。'],
['覆盖差异','12 条用例中，静默安装、覆盖升级、卸载等 10 条可迁移。USB 枚举和驱动签名 2 条必须保留真机，不能用虚拟设备结果替代。']
],'用同一安装包对照了两组日志，10 条安装路径一致。USB 枚举和驱动签名仍缺真机记录。','纯真机要多等两天。混合方案今天可跑完 10 条，另 2 条由陈默在 W10-01 补齐。')
add('官网下载入口','官网默认下载哪个版本？','林夏','轻决策','首屏同时放了三个下载按钮。客服这周收到 7 次选错架构的反馈。','主按钮提供 Windows x64，旁边保留「其他版本」。','采用 x64 默认','并列展示',[
['访问统计','近 7 天 1,200 次下载中，x64 占 91%，ARM64 占 6%，x86 占 3%。统计按下载包区分。'],
['入口文案','主按钮「下载 Windows x64」\n次入口「其他版本与校验码」\n展开后列出 ARM64、x86 和离线包。']
],'7 张工单里 5 张是误选 x86，另外 2 张是 ARM 用户没找到对应包。','默认 x64 会让其他架构多点一次。保留显眼的次入口可减少误选。')
add('Win7 技术评审','Win7 要保留独立安装器吗？','周屿','评审','新版运行时最低要求 Win10。存量客户里，仍有 18 台 Win7 设备需要离线更新。','冻结旧运行时，单独维护签名安装包，只修阻断问题。','批准独立包','退回再评估',[
['技术方案','单独构建 legacy 分支，固定运行时 109。安装前检查 SP1 与 SHA-2 支持，缺补丁时停止并展示说明。'],
['兼容报告','6 台 SP1 样机，4 台安装通过，2 台缺 KB4474419。补丁齐全后均能启动。旧运行时已停止安全更新。']
],'旧运行时停止安全更新，独立包仅适合隔离网络。另有 12 台客户设备尚未核实补丁。','独立包每月多半天回归。退回后先向客户确认升级窗口和网络隔离。')
add('SDLC 流程验收','SDLC 交付符合原方案吗？','许宁','验收','评审、发布两道门禁已经上线试跑。请核对异常路径能否追溯。','建议打回补证。紧急放行有审批人，却没有记录放行原因。','通过验收','打回补证',[
['原方案','① 未评审禁止合并。\n② 发布必须关联构建号。\n③ 紧急放行必须记录审批人、原因与时间。'],
['实际实现','① 受保护分支开启强制评审。\n② 发布单自动写入构建号。\n③ 放行弹窗的原因字段仍可留空。'],
['验收证据','MR-821 · 无评审，合并被拒 ✓\nREL-307 · 构建 #1842 已关联 ✓\nAUD-19 · approver=许宁，16:08，reason="" ✗']
],'AUD-19 留下了审批人和时间，原因为空。前两项分别由 MR-821、REL-307 证实。','通过会接受审计缺口。打回后把原因改为必填，再复跑空值和正常放行两条路径。')
const rest=[
['崩溃日志脱敏','顾言','日志里还会泄露本地路径吗？','复核 20 份日志，2 份异常堆栈仍带用户名。','在写盘前统一替换用户目录。','样本 D-17：异常堆栈绕过了现有的上传过滤器。'],
['安装包瘦身','周屿','离线语言包是否拆分？','安装包从 86 MB 增至 124 MB。','保留中英文，其他语言按需安装。','去掉 8 个低频语言后包体为 92 MB，离线用户需要单独下载。'],
['灰度回滚演练','陈默','回滚窗口能缩到五分钟吗？','上轮恢复耗时 9 分钟。','预热旧版本镜像，再演练一次。','时间线 R-12：拉取镜像 6 分钟，切换流量 3 分钟。'],
['埋点口径对齐','林夏','下载成功以哪个事件为准？','点击量与实际传输量相差 14%。','分别记录点击与完整传输。','CDN 日志中 206 分段请求会重复计数，先按请求标识去重。'],
['CI 偶发失败','小禾','重试是否掩盖了失败？','本周 8 次首轮失败，重试后全绿。','保留首轮结果并标记不稳定用例。','流水线 #908：并发写入同一路径导致冲突，串行复跑通过。'],
['离线文档索引','许宁','帮助页需要本地搜索吗？','内网机器打不开在线帮助。','先打包常见故障和错误码索引。','最近 30 张工单有 21 张能按错误码直接定位。'],
['证书续期提醒','顾言','提前多久提醒签名证书续期？','现有提醒只提前 7 天。','改为提前 30 天通知维护人。','上次审批用了 12 个工作日，设备寄送另需 3 天。']]
rest.forEach(([n,o,t,w,r,e])=>add(n,t,o,'调研',w,r,'按建议推进','继续调研',[['调研记录',e],['下一步',r]],e,w))
return {tasks,main:0,open:1,day:0,bg:true,closed:false,scroll:0}
}
let s
try{s=JSON.parse(localStorage.getItem(key))}catch{}
s ||= init()
let timer,failed=false
function save(){try{localStorage.setItem(key,JSON.stringify(s))}catch{if(!failed){failed=true;toast('浏览器限制了本地保存，本次仅在内存中运行')}}}
function toast(msg){clearTimeout(timer);$('toast').textContent=msg;$('toast').style.display='block';timer=setTimeout(()=>$('toast').style.display='none',3000)}
const task=id=>s.tasks[id],current=()=>task(s.main),pending=t=>t.log.some(l=>l.due),status=t=>pending(t)?'待答':t.fresh?t.stage+' · 新进展':t.stage
const btn=(a,label,id='',cls='')=>'<button class="'+cls+'" data-a="'+a+'" data-id="'+id+'">'+label+'</button>'
const stamp=()=>new Date(Date.now()+s.day*86400000).toLocaleString('zh-CN',{month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit'})
function list(){
const group=(label,arr,a)=>arr.length?'<div>'+ (a?btn(a,icon(s[a]?'down':'next')+label+'　'+arr.length,'','group'):'<div class="group">'+label+'　'+arr.length+'</div>')+(!a||s[a]?arr.map(t=>btn('select',icon(['layers','grid','file','code','box'][t.id]||'file')+'<span>'+esc(t.name)+'</span>'+(pending(t)||t.fresh||isDecision(t)?'<i title="'+status(t)+'" class="dot '+(pending(t)?'wait':t.fresh?'fresh':'')+'"></i>':''),t.id,'task '+(t.id===s.main?'active':''))).join(''):'')+'</div>':''
$('nav').innerHTML=group('桌面上',s.tasks.filter(t=>!t.done&&(t.id<5||t.id>=12||t.pin||t.id===s.main)))+group('后台跟进',s.tasks.filter(t=>!t.done&&t.id>=5&&t.id<12&&!t.pin&&t.id!==s.main),'bg')+group('已收工',s.tasks.filter(t=>t.done),'closed')
}
function isDecision(t){return !t.done&&t.stage!=='执行'&&(t.id>0&&t.id<5||t.pin||t.stage==='验收')}
function docs(t){
return '<div class="docs"><div class="tabs">'+t.docs.map(([name],i)=>btn('doc',icon('file')+esc(name),t.id+'-'+i,t.tab===i?'on':'')).join('')+'</div>'+(t.tab>=0?'<p>'+esc(t.docs[t.tab][1])+'</p>':'')+'</div>'
}
function log(t,side=false){
return t.log.map(l=>l.event?'<p class="meta green">'+esc(l.time)+'　'+esc(l.event)+'</p>':'<div class="thread"><small>'+esc(l.time)+' · 我问'+esc(t.owner)+'</small><p>'+esc(l.q)+'</p><small>缘由 · '+esc(l.reason)+'</small>'+(l.due?'<p class="green">正在核对材料…</p>':'<p><strong>'+esc(t.owner)+'　</strong>'+esc(l.answer)+'</p>')+'</div>').join('')
}
function choices(t,side){
if(t.done)return btn('reopen','重新打开',t.id,'outline')
if(t.stage==='执行')return '<p class="mark">正在执行 · 完成后送回验收</p>'
return '<div class="actions">'+(pending(t)?'<span class="tag">等回复后再决定</span>':btn('yes',esc(t.yes),t.id,'primary')+btn('alt',esc(t.alt),t.id,'outline'))+(side?btn('ask',icon('chat')+'追问',t.id,'link'):'')+'</div>'
}
function compose(t,side){
let k=side?'side':'draft'
return '<div class="compose"><textarea id="'+k+'" data-task="'+t.id+'" placeholder="'+(side?'追问'+t.owner+'，例如还有哪些风险？':'接着想，或让秘书帮你查证…')+'">'+esc(t[k])+'</textarea><div class="row">'+(side?btn('cancel','收起草稿',t.id,'meta'):'<small>发给 '+esc(t.owner)+'　·　Enter 发送</small>')+btn(k,icon('up'),t.id,'primary send').replace('<button','<button aria-label="发送" title="发送"')+'</div></div>'
}
function renderMain(bottom=false){
const t=current(),p=$('paper'),pos=s.scroll
$('top').innerHTML=icon('layers')+'<span class="cut">工作桌　/　'+esc(t.name)+'</span><span class="tag">'+status(t)+'</span>'+btn('history',icon('clock')+'历程 '+t.log.length,t.id,'push')
let origin=t.id===0&&!t.changed
let last=t.log.at(-1)
let point=last?(last.event|| (last.due?'等'+t.owner+'回复「'+last.q+'」':t.owner+'回复了「'+last.q+'」')):t.why
p.innerHTML='<article><div class="mark row">'+icon('bookmark')+(s.day?'第 '+(s.day+1)+' 天 · 接着上次':origin&&!last?'昨日断点　·　18:42':'上次停在这里')+'</div><h1>'+esc(t.title)+'</h1><div class="note">'+esc(point)+(last&&!t.done?'<br><strong>下一步　</strong>'+esc(pending(t)?'等待核对，可先处理右侧事项':t.rec):'')+'</div>'+
'<div class="chat"><div class="row"><i class="seal"></i><strong>'+esc(t.owner)+'</strong><small>'+(t.id===0?'技术秘书':'任务跟进')+'</small></div><p>'+esc(last&&!origin?t.why:'')+'</p>'+
(origin?'<p>我复查了昨天的三条用例。只有一条能在结果出错时，真的把错误拦下来。</p><table><tr><th>用例</th><th>现在检查什么</th><th>能否拦住错误</th></tr><tr><td>登录后刷新</td><td>会话与用户名</td><td>能</td></tr><tr><td>导出报告</td><td>成功提示</td><td class="bad">漏掉空文件</td></tr><tr><td>断点续传</td><td>进度到 100%</td><td class="bad">漏掉缺失分片</td></tr></table>':'')+
(t.done?'': '<p><strong class="green">建议　</strong>'+esc(t.rec)+'</p>')+docs(t)+log(t)+choices(t,false)+'</div></article>'
$('base').innerHTML='<div>'+(!t.done?compose(t,false):'<div class="row green">'+icon('check')+'已收工 · 材料和决定已保留</div>')+'<div class="hint">离线演示 · 模拟数据与回复 · '+(failed?'仅本次有效':'自动保存在本机')+'</div></div>'
p.scrollTop=bottom?p.scrollHeight:pos;s.scroll=p.scrollTop
}
function rail(reveal=false){
let all=s.tasks.filter(t=>t.id!==s.main&&isDecision(t)),r=$('rail'),pos=r.scrollTop
$('head').innerHTML='<strong>待你决定</strong><span class="count">'+all.length+'</span><small class="push">'+(all.filter(pending).length?all.filter(pending).length+' 项待答':'')+'</small>'
r.innerHTML=all.map(t=>{
let open=s.open===t.id
return '<div id="item'+t.id+'" class="item '+(open?'open':'')+'">'+btn('expand','<div class="line"><span class="tag">'+status(t)+'</span><small>'+t.owner+'</small>'+(t.side?'<small>草稿</small>':'')+'<span class="push">'+icon(open?'down':'next')+'</span></div><h2>'+esc(t.title)+'</h2>',t.id)+(open?'<div class="detail"><p>'+esc(t.why)+'</p><div class="suggest"><strong>秘书建议</strong>'+esc(t.rec)+'</div>'+btn('materials',icon('file')+(t.show?'收起材料':'查看材料 · '+t.docs.length),t.id,'link')+(t.show?docs(t):'')+log(t)+(t.log.length&&!pending(t)?'<p><strong>待决定　</strong>'+esc(t.yes)+'，还是'+esc(t.alt)+'？</p>':'')+choices(t,true)+(t.ask?compose(t,true):'')+'</div>':'')+'</div>'
}).join('')||'<div class="item green">暂时没有待决定的事项</div>'
r.scrollTop=pos
if(reveal&&$('item'+s.open))r.scrollTop=$('item'+s.open).getBoundingClientRect().top-r.getBoundingClientRect().top+r.scrollTop
}
function draw(main=true,bottom=false,reveal=false){
const a=document.activeElement,id=a.id,start=a.selectionStart,end=a.selectionEnd,tid=a.dataset.task
list();if(main)renderMain(bottom);rail(reveal)
if(id&&$(id)&&tid&&$(id).dataset.task===tid&&a!==$(id)){$(id).focus({preventScroll:true});$(id).setSelectionRange(start,end)}
save()
}
function answer(t,l){
const q=l.q
let material=t.docs.find(([n])=>q.includes(n)||q.includes(n.slice(0,2)))
if(t.id===0&&!t.changed){
if(/标准|可信|定义|规则/.test(q))return '把可信拆成三项：准备可复现的数据，检查用户拿到的结果，再故意制造一次错误，确认测试会失败。导出用例目前只检查提示，后两项都缺。'
if(/续传|分片|上传/.test(q))return t.docs[2][1]
if(/登录|会话/.test(q))return t.docs[1][1]
if(/文件|导出|反例|怎么/.test(q))return t.docs[0][1]
}
if(material)return material[1]
if(/时间|多久|风险|影响|代价|成本|谁|何时|什么时候|如果|排期|为什么/.test(q))return t.impact+' '+t.proof
if(/方案|建议|怎么|如何|步骤|替代/.test(q))return t.rec+' '+t.impact
return (l.source?l.source+'\n':'')+t.proof+' '+t.impact
}
function send(t,k){
let q=t[k].trim()
if(!q)return $(k).focus()
t.log.push({time:stamp(),q,reason:t.why,source:t.tab>=0?t.docs[t.tab][1]:'',due:Date.now()+4500})
t[k]='';t.ask=false;t.fresh=false
if(t.id>=5)t.pin=true
draw(t===current(),true)
if(k==='draft')$('draft').focus()
else $('item'+t.id)?.scrollIntoView({block:'nearest'})
toast('已发给'+t.owner+'，可以继续处理其他事')
}
function event(t,msg){t.log.push({time:stamp(),event:msg})}
function finishWork(t){
t.archive ||= []
t.archive.push({why:t.why,docs:t.docs})
if(t.id>=12&&!t.changeHandled){
delete t.work
t.changeHandled=true;t.stage='变更';t.fresh=true;t.pin=true
t.why='执行时发现，原交代没有指定异常样例。仅核对正常路径可能漏掉失败情况。'
t.rec='增加一条异常样例，验证失败后能否恢复。'
t.yes='追加异常验证';t.alt='维持原范围'
t.impact='维持原范围只核对正常路径，异常情况留待下一轮。'
t.proof='当前清单只有正常样例，异常恢复尚未列为验收项。'
t.docs=[['原方案',t.plan],['变更说明',t.rec+' '+t.impact]]
t.tab=1;t.show=true;event(t,'执行中提出变更，等你确认');return
}
delete t.work
let fix=t.fix,old=t.plan
t.stage='验收';t.pin=true;t.fresh=true;t.changed=true
t.title=t.name+' · '+(fix?'复验':'验收')
t.why='已按「'+old+'」提交模拟结果，请核对交付。'
let result=[
'导出新增文件内容断言，续传新增摘要比对。','10 条安装路径在虚拟机通过，2 条驱动路径真机通过。','首屏改为 Windows x64，其他版本放在同屏次入口。','独立安装包已加入 SP1 和补丁检查。','放行原因已改为必填，空白输入也会被拦截。'
][t.id]||'已整理交付清单，记录范围与遗留风险：'+old
let evidence=['E2E-042 空文件、E2E-061 缺片均如期失败，正常文件通过。','VM-22H2 · 10/10；W10-01 · USB 枚举与签名 2/2。','WEB-13 · x64 直达，ARM64 和 x86 二次点击可达。','LEG-7 · 4 台直接启动，2 台缺补丁时正确阻止。','AUD-20 · 空值提交被拒。AUD-21 · 原因「紧急修复」与审批人、时间均已写入。'][t.id]||'模拟交付记录 #'+(100+t.id)+' · 已登记「'+t.name+'」的范围、建议与待确认项。仅供演示，未执行真实操作。'
if(t.id>=12){
result=t.variant?'已按原范围核对正常路径。':'已核对正常路径，追加异常与恢复检查。'
evidence='模拟检查单 #'+t.id+' · '+t.name+'\n正常样例：通过。'+(t.variant?'异常样例：未纳入。':'异常样例：中断后重试，状态恢复。')
}
if(t.variant&&t.id===1){result='保留三台真机回归，排期延至周四。';evidence='W10-01 至 03 · 12 条回归均已通过。'}
if(t.variant&&t.id===2){result='保留并列入口，补充架构说明。';evidence='WEB-14 · 3 个入口分别指向对应架构。'}
if(fix&&t.id!==4){result+=' 已补充复核记录。';evidence+=' 复核批次 '+t.log.length+'，已二次核对。'}
t.docs=[['原方案',old],['实际实现',result],['验收证据',evidence]]
t.proof=evidence;t.impact=result;t.rec=result+' 请对照验收证据。';t.yes='通过验收';t.alt='打回补证';t.tab=1;t.show=true
event(t,fix?'已补证，等待复验':'执行完成，等待验收')
}
function decide(t,yes){
if(pending(t)||t.done||t.work)return
let choice=yes?t.yes:t.alt,accept=t.stage==='验收'
event(t,'已决定 · '+choice)
t.fresh=false;t.ask=false
if(accept&&yes){
t.done=true;t.stage='已收工';s.closed=true
}else if(!yes&&!accept&&t.stage!=='变更'&&![1,2].includes(t.id)){
t.stage='调研';t.pin=true;t.original ||= t.rec;t.rec='补充调研后再评审。'+t.impact
t.log.push({time:stamp(),q:choice+'，还缺什么？',reason:t.why,due:Date.now()+4200})
}else{
if(!accept)t.variant=!yes
t.plan=accept?t.docs[0][1]:choice+' · '+(yes?t.rec:t.impact)
t.fix=accept;t.stage='执行';t.work=Date.now()+6500;t.rec='正在跟进「'+choice+'」，完成后送回验收。'
}
if(t.id===s.open&&!isDecision(t))s.open=s.tasks.find(x=>isDecision(x)&&x!==current())?.id??-1
draw(t===current(),true,true)
toast(t.name+' · '+choice+(t.done?'，已收工':pending(t)?'，正在调研':'，执行中'))
}
function tick(force=false){
let updated=[]
for(let t of s.tasks){
if(t.work&&(force||Date.now()>=t.work)){finishWork(t);updated.push(t)}
for(let l of t.log)if(l.due&&(force||Date.now()>=l.due)){
delete l.due;l.answer=answer(t,l);t.fresh=true;updated.push(t)
if(t.stage==='调研'){t.stage='评审';t.rec=t.original||t.rec;t.yes='确认执行';t.alt='继续调研'}
}
}
if(updated.length){
let p=$('paper'),near=p.scrollHeight-p.scrollTop-p.clientHeight<90
draw(updated.includes(current()),near)
toast(updated.map(t=>t.name).join('、')+' · 有新进展')
}
}
function popup(title,body,ok,label){
$('modal').innerHTML='<h2>'+esc(title)+'</h2>'+body+'<div class="actions">'+btn('close','关闭','','push outline')+(ok?btn(ok,label,'','primary'):'')+'</div>'
$('modal').showModal()
}
function create(){
let q=$('job').value.trim()
if(!q)return $('job').focus()
let id=s.tasks.length,rec='先确认交付范围，再用一个可复现的样例验收。'
let t={id,name:q.slice(0,16),title:q,why:q,stage:'调研',owner:'小禾',rec:'已接下任务，正在拆解交付要求。',original:rec,docs:[['交代原文',q],['调研提纲','明确涉及对象与使用场景，列出成功条件和例外路径。']],proof:'「'+q.slice(0,45)+'」已拆成范围确认、样例验证、结果复核三步。',impact:'需要先确认样例和完成标准。',log:[],side:'',draft:'',pin:true,tab:-1,yes:'确认执行',alt:'继续调研'}
s.tasks.push(t);s.open=id
t.log.push({time:stamp(),q,reason:'新任务 · 先调研可行路径',due:Date.now()+4000})
$('modal').close();draw(false,false,true);toast('已交给小禾调研 · 主对话已保留')
}
document.addEventListener('click',e=>{
let b=e.target.closest('button');if(!b)return
let a=b.dataset.a,[id,i]=b.dataset.id?.split('-').map(Number)||[],t=task(id)
switch(a){
case 'new':popup('交代新任务','<textarea id="job" placeholder="要做什么？有什么背景或限制？"></textarea>','create','交给秘书');break
case 'create':create();break
case 'close':$('modal').close();break
case 'reset':popup('重置工作桌？','<p>清除本机的模拟任务、草稿和决定，恢复到初始场景。</p>','clear','确认重置');break
case 'clear':s=init();$('modal').close();draw(true,false,true);$('nav').scrollTop=0;toast('已恢复初始工作桌');break
case 'day':tick(true);s.day++;s.scroll=0;draw();toast('已到次日 · 未完成的决定和草稿都在');break
case 'select':if(s.main!==id){current().pos=$('paper').scrollTop;s.main=id;s.scroll=t.pos||0}t.fresh=false;if(s.open===id)s.open=-1;draw();break
case 'closed':case 'bg':s[a]=!s[a];list();save();break
case 'expand':s.open=s.open===id?-1:id;t.fresh=false;draw(false,false,true);break
case 'materials':t.show=!t.show;if(t.show&&t.tab<0)t.tab=0;draw(false);break
case 'doc':t.tab=t.tab===i?-1:i;t.fresh=false;draw(t===current());break
case 'ask':case 'cancel':t.ask=a==='ask';t.fresh=false;draw(false);$('side')?.focus();break
case 'draft':case 'side':send(t,a);break
case 'yes':case 'alt':decide(t,a==='yes');break
case 'reopen':t.done=false;t.stage='验收';event(t,'重新打开验收');draw(true,true);break
case 'history':popup('任务历程',(t.archive||[]).map(x=>'<details><summary>'+esc(x.why)+'</summary>'+x.docs.map(([n,d])=>'<strong>'+esc(n)+'</strong><p>'+esc(d)+'</p>').join('')+'</details>').join('')+'<p>'+esc(t.title)+'</p><p>'+esc(t.why)+'</p>'+log(t));break
}
})
document.addEventListener('input',e=>{
let el=e.target
if(el.dataset.task){task(el.dataset.task)[el.id]=el.value;save()}
})
document.addEventListener('keydown',e=>{
if(e.isComposing)return
if((e.ctrlKey||e.metaKey)&&e.key.toLowerCase()==='k'&&!$('modal').open){e.preventDefault();document.querySelector('.new').click()}
if(e.key==='Enter'&&!e.shiftKey&&e.target.dataset.task){e.preventDefault();send(task(e.target.dataset.task),e.target.id)}
})
$('paper').onscroll=()=>{s.scroll=$('paper').scrollTop;save()}
draw();tick();setInterval(()=>tick(),400)
