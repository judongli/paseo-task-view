const $=id=>document.getElementById(id)
const icons={
brand:'M3 8 12 3l9 5-9 5z M3 12l9 5 9-5 M3 16l9 5 9-5',
source:'M5 3h10l4 4v14H5z M14 3v5h5 M9 12h6 M9 16h4',
reset:'M3 11a9 9 0 1 1 2 7 M3 4v7h7',
sound:'M3 9h4l5-5v16l-5-5H3z M16 8q4 4 0 8 M19 5q7 7 0 14',
arrow:'M4 12h16m-6-6 6 6-6 6', up:'M5 19 19 5M6 5h13v13',done:'M4 12l5 5L20 6'}
function icon(n){return '<svg width="'+(n==='brand'?26:17)+'" viewBox="0 0 24 24" fill="none" stroke="'+(n==='brand'?'#ffca83':'currentColor')+'" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="'+icons[n]+'"/></svg>'}
for(const [id,label] of Object.entries({brand:'交接现场',source:'记录来源',reset:'重演'}))$(id).innerHTML=icon(id)+label
const gold='#ffca83',mint='#71e8cc'
function mark(lead){
 return '<svg class="mark" viewBox="0 0 80 80" fill="none" stroke="currentColor" stroke-linecap="round">'+(lead?
 '<g stroke-width="2"><rect x="16" y="16" width="48" height="48" rx="13" stroke-dasharray="48 23"/><rect x="22" y="22" width="36" height="36" rx="8" transform="rotate(45 40 40)"/></g><path stroke-width="3" d="M31 37v6m6-14v22m6-18v14m6-11v8"/>':
 [6,14,28,44,25,54,36,20,31,13,5].map((h,i)=>'<path style="animation-delay:-'+i*.32+'s" stroke-width="3.6" d="M'+(5+i*7)+' '+(40-h/2)+'v'+h+'"/>').join(''))+'</svg>'
}
const t=(x,y,s,c='',anchor='start')=>'<text x="'+x+'" y="'+y+'" class="'+c+'" text-anchor="'+anchor+'">'+s+'</text>'
const line=(d,color='#7892ad66',w=1,cls='')=>'<path d="'+d+'" stroke="'+color+'" stroke-width="'+w+'" fill="none" stroke-linecap="round" class="'+cls+'"/>'
const rect=(x,y,w,h,r,fill,stroke='none')=>'<rect x="'+x+'" y="'+y+'" width="'+w+'" height="'+h+'" rx="'+r+'" fill="'+fill+'" stroke="'+stroke+'"/>'
const hit=(a,x,y,w,h,body,label)=>'<g class="hit" role="button" tabindex="0" aria-label="'+label+'" data-act="'+a+'"><rect class="zone" x="'+x+'" y="'+y+'" width="'+w+'" height="'+h+'" rx="12"/>'+body+'</g>'
function folder(x,y,c){
return '<g transform="translate('+x+' '+y+')" stroke="'+c+'" stroke-width="1.6" stroke-linejoin="round"><path fill="'+c+'22" d="M0 34V5Q0 1 4 1H18L25 8H45Q49 8 49 13V36H0Z"/><path d="M5 14H54L49 37Q49 40 45 40H2Z" fill="#142537"/><path d="M5 14H54L49 37Q49 40 45 40H2Z" fill="'+c+'35"/></g>'
}
const paths=['/work/web','/archive/web'],expected=paths[0]
function compare(path){return [path.split('/').pop()===expected.split('/').pop(),path===expected]}
let scene='open',choice=1,job='idle',rows=[],timer,review='',decision='',caption='',voice,enabled=false
function diagram(full=false){
 const same=choice===0,pass=compare(paths[choice])[+full],col=pass?mint:gold
 return paths.map((p,i)=>{
 const y=68+i*122,c=i?gold:mint
 return hit('pick'+i,24,y-48,342,100,
 rect(26,y-46,338,96,11,i===choice?c+'0d':'transparent',i===choice?c+'88':'#8096b633')+
 folder(48,y-16,c)+t(123,y-9,i?'同名项目 B':'目标项目 A','muted')+t(122,y+24,p,'code')+
 '<circle cx="338" cy="'+y+'" r="8" fill="none" stroke="'+(i===choice?c:'#718396')+'"/>'+(i===choice?'<circle cx="338" cy="'+y+'" r="4" fill="'+c+'"/>':''),'选中 '+p)
 }).join('')+
 [0,1].map(i=>line('M366 '+(68+i*122)+' C430 '+(68+i*122)+' 408 129 462 129',i===choice?(i?gold:mint):'#58728d55',2,i===choice?'flow':'')).join('')+
 hit('rule',454,33,260,195,
 t(584,58,full?'新规则 · 比完整路径':'旧规则 · 只比目录名','muted','middle')+
 rect(466,83,236,92,46,'#0a1525','#7995b899')+
 t(584,138,full?paths[choice]:'web = web',full?'code':'code large','middle')+
 t(584,210,full?'目标  /work/web':'根路径被忽略 ↗',full?'muted':'gold','middle'),'切换判断规则')+
 line('M703 129H805m-8-7 8 7-8 7',col,1.8)+
 hit('why',814,27,204,207,
 '<circle cx="913" cy="88" r="33" fill="'+col+'12" stroke="'+col+'88"/>'+
 line(pass?'M898 88l10 10 20-21':'M902 77l22 22m0-22-22 22',col,3)+
 t(913,166,pass?'通过':'拒绝',pass?'large mint':'large gold','middle')+
 t(913,205,same?'选对了':pass?'选错却放行':'拦住了误选',same?'muted':'gold','middle')+
 (!same&&pass?line('M849 215Q906 205 974 214M876 218Q931 212 957 216',gold,1.5):''),'解释判定结果')
}
function outcome(){
return t(35,40,'选中的项目','muted')+t(413,40,'应当','muted')+t(585,40,'旧 · 目录名','muted')+t(810,40,'新 · 完整路径','muted')+line('M32 60H1008M32 132H1008M32 204H1008')+
 rows.map(([a,b],i)=>{
 const y=105+i*72
 return hit('pick'+i,25,y-43,990,68,t(35,y,paths[i],'code')+t(413,y,i?'拒绝':'通过')+t(585,y,a?(i?'通过 × 误放':'通过'):'拒绝',i?'gold':'')+t(810,y,b?'通过 ✓':'拒绝 ✓','mint'),'回看 '+paths[i])
 }).join('')+t(35,241,'仅比较路径字符串 · 未启动应用，也未执行真实 E2E','muted')+t(1005,241,'点任一行回看 ↗','muted','end')
}
function records(){
return hit('source',24,12,990,103,t(46,57,'17:56','gold code')+t(189,57,'「原用例很可能完全不适用了。」','large')+line('M230 73Q419 67 603 73',gold,2),'查看来源')+
line('M40 116H1000')+hit('source',24,125,990,124,t(46,169,'21:04','gold code')+t(189,169,'「就这样说吧。用例怎么设计出来。')+t(210,211,'并且不需要人去验证就可信。」'),'查看来源')
}
function mr(history){
if(history)return line('M88 121H949','#637f99',2)+['16:42','17:28','17:34','17:35','17:37','17:53'].map((time,i)=>{
let x=90+i*171
return '<circle cx="'+x+'" cy="121" r="6" fill="'+(i>2?mint:gold)+'"/>'+t(x,89,time,'code','middle')+t(x,167,['飞书已回复','只查 GitLab','你提醒','读到回复','你选一起修','CI 全绿'][i],'','middle')+t(x,201,['可合入','漏看飞书','查飞书','5 条 P2','F1–F5 和 F8',''][i],'muted','middle')
}).join('')
return line('M512 26V184M35 191H1005')+
hit('git',24,16,472,160,t(50,53,'GitLab   /   17:25','muted')+t(50,108,'CI 已通过','large mint')+line('M246 97l7 7 15-17',mint,3)+t(50,155,'17:28  只查了这里，漏了审查回复。','muted'),'解释 GitLab 记录')+
hit('fei',528,16,477,160,t(550,53,'飞书   /   16:42    ·    O 老师回复摘要','muted')+t(550,108,'可合入，有 5 条 P2','large gold')+line('M696 121Q788 114 861 120',gold,2)+t(550,155,'17:35  才读到，比回复晚了 53 分钟。','muted'),'解释飞书记录')+
t(50,234,'待定范围','muted')+t(176,235,'F1 – F5')+t(289,235,'＋','muted')+t(340,235,'F8 笔误')+t(990,234,'12 / 26　·　点记录追问 ↗','muted','end')
}
function handoff(){
return [ ['E2E',decision||'还没定验证范围',decision==='只采纳这组小样'?'保留正反例，其他旧用例逐条待审。':decision?'补测软链接指向同一项目的情形，结论待验。':'原用例能否沿用，仍待判断。','back'],
 ['MR !52',review||'尚未决定',review==='一起修'?'拟将 F1–F5 和 F8 放在一起，仍待实施。':review==='只修 P2'?'拟修 F1–F5，F8 单独保留。':'5 条 P2 和 F8 均保留，暂不改动。','mr']
 ].map(([name,status,note,act],i)=>hit(act,22,10+i*120,996,116,t(48,76+i*120,name,'code '+(i?'gold':'mint'))+t(250,61+i*120,status,'large')+t(250,99+i*120,note,'muted')+t(970,79+i*120,'再看 ↗','muted','end'),'继续 '+name)).join('')+line('M38 128H1000')
}
const syn=window.speechSynthesis
function voices(){
 voice=syn?.getVoices().find(v=>v.localService&&/^(zh|cmn)(-|_|$)/i.test(v.lang))
 $('sound').hidden=!voice
 if(!voice){enabled=false;syn?.cancel()}
 $('sound').innerHTML=icon('sound')+(enabled?'关闭旁白':'本机旁白')
}
function speak(){
 syn?.cancel()
 if(!enabled||!voice||document.querySelector('dialog').open)return
 let u=new SpeechSynthesisUtterance(caption)
 u.voice=voice;u.lang=voice.lang;u.rate=1.04;u.pitch=document.body.classList.contains('lead')?.92:1.04
 syn.speak(u)
}
voices()
syn?.addEventListener('voiceschanged',voices)
$('sound').onclick=()=>{enabled=!enabled;voices();speak()}
$('source').onclick=()=>{syn?.cancel();document.querySelector('dialog').showModal()}
$('reset').onclick=()=>{
 clearTimeout(timer);job='idle';choice=1;rows=[];review=decision='';show('open')
}
window.addEventListener('pagehide',()=>syn?.cancel())
function signal(){
 const el=$('signal')
 const other=['mr','history','git','fei','recorded'].includes(scene)
 const returned=job==='done'&&!['result','end'].includes(scene)
 el.innerHTML=returned?icon('done')+'小样已返回 · 看对照 '+icon('up'):job==='running'?'◌　小样验证中'+(other?' · 回现场':''):other?'回到 E2E 反例 '+icon('up'):scene==='end'?'查看真实记录 '+icon('up'):'另一件事 · MR !52 '+icon('up')
 el.onclick=()=>act(scene==='end'&&!returned&&job!=='running'?'source':other||returned||job==='running'?'back':'mr')
}
function act(a){
 if(a==='source')return $('source').click()
 if(a==='back')a=job==='done'?'result':job==='running'?'wait':'old'
 if(a==='run'){
 if(job!=='idle')return act('back')
 job='running'
 timer=setTimeout(()=>{
 rows=paths.map(compare)
 job='done'
 if(scene==='wait')show('result')
 else {signal();const backButton=document.querySelector('#choices [data-act="back"]')
 if(backButton)backButton.innerHTML='看小样结果'+icon('arrow')
 if(['old','new','why','scope'].includes(scene))$('runLabel').textContent='看小样结果'}
 },6500)
 a='wait'
 }
 if(a.startsWith('pick')){choice=Number(a.slice(-1));a=['new','scope'].includes(scene)?'new':'old'}
 if(a==='rule')a=['new','scope'].includes(scene)?'old':'new'
 if(a==='why')a=['new','scope'].includes(scene)?'scope':'why'
 if(['both','only','hold'].includes(a)){review={both:'一起修',only:'只修 P2',hold:'暂不处理'}[a];a='recorded'}
 if(['limit','more'].includes(a)){decision=a==='limit'?'只采纳这组小样':'要求补验';a='end'}
 show(a)
}
document.addEventListener('click',e=>{let a=e.target.closest('[data-act]');if(a)act(a.dataset.act)})
document.addEventListener('keydown',e=>{if(['Enter',' '].includes(e.key)&&e.target.matches('g.hit')){e.preventDefault();act(e.target.dataset.act)}})
function show(s){
 scene=s
 let lead=false,topic='12 / 22　 E2E 用例补齐',head,bar='演示反例　/　要打开的是 /work/web',link=['对照原话','quotes'],svg,opts
 const run=['<span id="runLabel">'+(job==='idle'?'跑一下正反例':job==='running'?'回验证现场':'看小样结果')+'</span>','run']
 const mrOpt=['看看 !52','mr'],back=[job==='done'?'看小样结果':'回到反例','back'],end=['看交接单','end']
 switch(s){
 case 'open':
 head='两个项目都叫 web，<em>选错了也能通过。</em>'
 svg=diagram()
 caption='你说原用例可能已经不适用了。我把补齐清单先放下了，请林川拿了个反例。选错了，谁来发现？'
 opts=[['林川，演给我看','old'],['我当时怎么说的？','quotes'],['直接验一下','run']]
 break
 case 'quotes':
 head='你要的是<em>不用人复核，也能信的用例。</em>'
 bar='真实记录　/　你在 12 月 22 日的两次发言';link=['完整来源','source']
 svg=records()
 caption='所以我把问题改成了这一句，选错项目时，用例能自己报错吗？林川会用同一组输入，给你看两种判法。'
 opts=[['让林川接手','old'],run,mrOpt]
 break
 case 'old':case 'new':case 'why':case 'scope':
 lead=true
 const full=s==='new'||s==='scope'
 head=full?'把根路径也算上，<em>'+(choice?'这次拦住了。':'目标仍能通过。')+'</em>':'只看最后一段，<em>两个答案都是 web。</em>'
 svg=diagram(full)
 caption=s==='scope'?'完整路径也有盲点。比如软链接可能把两条路径指向同一处，这组小样还回答不了。':s==='why'?'旧规则把斜杠前面的内容丢掉了。就算你换了项目，断言拿到的还是同一个名字。':full?'我把判断换成完整路径相等。你可以点左边两个项目来回试，看看正确的能不能过，错误的能不能拦。':choice?'我故意选了 B。它在 archive 下，末尾也叫 web，旧规则就给过了。点一下 A，你会看到同样的绿勾。':'现在选的是 A，通过是对的。再点 B 试试，如果选错也通过，这条用例就没法替你把关。'
 opts=full?[run,['再看旧规则','old'],['还有什么没验？','scope'],mrOpt]:[['改用完整路径','new'],run,['为什么会过？','why'],mrOpt]
 break
 case 'wait':
 lead=true;head='两条输入，<em>分别交给两套规则。</em>'
 bar='本机演示　/　稍后执行 JavaScript 字符串对照';svg=t(45,56,'输入','muted')+t(391,56,'判断表达式','muted')+line('M40 76H1000')+t(45,125,paths[0],'code')+t(45,181,paths[1],'code')+t(391,125,'path.split("/").pop() === "web"','code gold')+t(391,181,'path === "/work/web"','code mint')+line('M44 222H995',mint,2,'flow')
 caption='我来验一正一反。给我几秒钟，你可以留在这里，也可以先听许宁说说那条漏看的飞书回复。'
 opts=[['许宁，说说那条回复','mr'],['我再看看反例','old'],['回看原话','quotes']]
 break
 case 'result':
 lead=true;head='选错时能自己报错吗？<em>新规则拦住了 B。</em>'
 bar='本机演示已完成　/　目标 /work/web　·　「并且不需要人去验证就可信。」';svg=outcome()
 caption='你问能不能不靠人去验。这次 A 能过，B 被拦下了。我建议先留这对小样，别据此批量改旧用例。'
 opts=[['只采纳这组小样','limit'],['再补验软链接','more'],['回看反例','old'],mrOpt]
 break
 case 'mr':case 'history':case 'git':case 'fei':case 'recorded':
 topic='12 / 26　 SDLC　/　MR !52'
 let hist=s==='history',saved=s==='recorded'
 head=hist?'那天，<em>你提醒后才查到飞书。</em>':saved?'!52 已记下你的选择，<em>'+review+'。</em>':'O 老师早就回了，<em>漏看了 53 分钟。</em>'
 bar=hist?'真实记录　/　当天后续 · 不改变演示选择':'真实记录　/　两处信息对读'+(review?'　 ·　演示选择为「'+review+'」':'')
 svg=mr(hist);link=hist?['完整来源','source']:['后来怎么走的？','history']
 caption=hist?'你当时选了 F1 到 F5 和 F8 一起修。17 点 53 分 CI 全绿，记录到这里为止。':saved?({'暂不处理':'我先把这六项留在待定里，不安排修改。','一起修':'我把五条 P2 和一处笔误记到同一份待修清单里，合入仍要另定。','只修 P2':'我只把五条 P2 列进范围。F8 是笔误，单独留下，等你再定。'}[review]):s==='git'?'绿灯只能说明 CI 通过。那次只查了 GitLab，所以没看到 O 老师早在飞书给的意见。':s==='fei'?'O 老师说可以合入，同时有五条 P2。F8 是另外一处笔误，要不要顺手带上？':'我让负责人把飞书也核了一遍，找回了 O 老师的结论。五条 P2，加上 F8 那处笔误，要一起修吗？'
 opts=hist||saved?[back,['重新定范围','mr'],end]:[['一起修','both'],['只修五条 P2','only'],['先不处理','hold'],back]
 break
 case 'end':
 topic='交接单　 /　 假设分支'
 head='我接走的事，<em>和还没定的事。</em>'
 bar='本次演示选择　/　仅在当前页面保留 · 未发送、未改动项目';link=['核对来源','source']
 svg=handoff()
 caption=(decision==='要求补验'?'我给林川留了软链接这一题，等证据回来再判断。':decision?'我只留这对正反例，其他旧用例先不动。':'用例范围先留空。')+(review==='一起修'?'!52 的六项一起列入待修。':review==='只修 P2'?'!52 只列五项，笔误还没定。':'!52 暂时留在待定里。')
 opts=[back,['继续看 !52','mr'],['从头重演','restart']]
 break
 case 'restart':return $('reset').click()
 }
 document.body.classList.toggle('lead',lead)
 $('title').innerHTML='<div class="eyebrow">'+topic+'</div><h1>'+head+'</h1>'
 $('desk').innerHTML='<div class="bar">'+bar+'<button data-act="'+link[1]+'">'+link[0]+icon('up')+'</button></div><svg class="sheet" viewBox="0 0 1040 260">'+svg+'</svg>'
 $('talk').innerHTML=mark(lead)+'<div><div class="person">'+(lead?'林川 <small>E2E 负责人</small>':'许宁 <small>你的秘书</small>')+'</div><div class="line">'+caption+'</div></div>'
 $('choices').innerHTML=opts.map(([label,a],i)=>'<button data-act="'+a+'">'+label+(i?'':icon('arrow'))+'</button>').join('')
 for(const id of ['title','desk','talk','choices']){
 const el=$(id);el.classList.remove('enter');void el.offsetWidth;el.classList.add('enter')
 }
 signal();speak()
}
show('open')
