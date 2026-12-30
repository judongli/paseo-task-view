;(() => {
 const q = s=>document.querySelector(s)
 const rail=q('#viewport'), input=q('textarea'), log=q('#log'), menu=q('#people')
 function go(right){
   rail.scrollTo({left:right?q('#home').offsetWidth:0,behavior:matchMedia('(prefers-reduced-motion: reduce)').matches?'instant':'smooth'})
 }
 q('#panorama').onclick=()=>go(true)
 q('#workbench').onclick=()=>go(false)
 rail.onscroll=()=>{
   const right=rail.scrollLeft>q('#home').offsetWidth*.5
   q('#panorama').hidden=right
   q('#workbench').hidden=!right
 }
 rail.addEventListener('wheel',e=>{
   if(e.deltaX||e.ctrlKey||e.target.closest('#log,textarea,#people,dialog'))return
   e.preventDefault()
   rail.scrollLeft+=e.deltaY*(e.deltaMode?32:1)
 },{passive:false})
 const img=(name,x,y,w,h,flip=false)=>'<img alt="" src="../my-office/'+name+'.png" style="left:'+x+'%;top:'+y+'%;width:'+w+'%;height:'+h+'%;transform:scaleX('+(flip?-1:1)+')">'
 q('#home .pair').innerHTML=img('chair',19,24,26,57)+img('chair',55,24,26,57)+img('table0',0,34,100,64)+[0,1].map(k=>{
   const x=32+k*36
   return '<div style="left:'+x+'%;background-image:url(../my-office/'+k+'.png);transform:scaleX('+(k?-1:1)+')"></div>'+img('sideMonitor',28+k*28,36,16,30,!k)+'<label style="left:'+x+'%">'+(k?'秘书':'我')+'</label>'
 }).join('')
 function post(text,mine=false,time=new Date().toTimeString().slice(0,5)){
   const item=document.createElement('div')
   item.className='msg'+(mine?' mine':'')
   item.innerHTML='<i></i><div><div><b>'+(mine?'我':'秘书')+'</b><time>'+time+'</time></div><p></p></div>'
   item.querySelector('p').textContent=text
   log.append(item)
   log.scrollTop=log.scrollHeight
 }
 post('早上好，今天先看哪个项目？',false,'09:15')
 post('先看看新版打包的情况。',true,'09:16')
 post('发布组已经收到最新提交，正在重新编译。',false,'09:17')
 post('下午评审前，帮我梳理一下各组的进度。',true,'10:20')
 post('设计组正在调整办公室里桌椅和人物的比例，已经完成了 85%。工程组还在补验收用例，有一件事需要你确认。',false,'10:21')
 post('窄屏也要验收。打包后记得重跑 E2E，重点看横向切换时，输入框里的草稿能不能保留。',true,'10:23')
 post('好，我会把窄屏加进验收清单。等新包出来，小雨会先跑一轮回归测试，再对比两次的失败记录。\n\n下午评审前，我会把还没通过的用例和对应负责人整理给你。',false,'10:24')
 function toggle(open){
   menu.hidden=!open
   q('#mention').setAttribute('aria-expanded',String(open))
 }
 function insert(name){
   const pos=input.selectionStart
   input.setRangeText('@'+name+' ',pos-(input.value[pos-1]==='@'?1:0),input.selectionEnd,'end')
   toggle(false)
   input.focus({preventScroll:true})
 }
 window.invite=name=>{
   input.setSelectionRange(input.value.length,input.value.length)
   insert(name)
   go(false)
 }
 for(const name of '秘书 阿晴 林川 阿泽 小满 小雨 阿哲 阿远 可可 小禾 阿简 迟木 星野'.split(' ')){
   const b=document.createElement('button')
   b.type='button';b.dataset.name=b.textContent=name
   b.onclick=()=>insert(name)
   menu.append(b)
 }
 q('#mention').onclick=()=>toggle(menu.hidden)
 document.addEventListener('pointerdown',e=>{if(!e.target.closest('#people,#mention'))toggle(false)})
 input.oninput=()=>toggle(input.value[input.selectionStart-1]==='@')
 document.addEventListener('keydown',e=>{
   if(e.key==='Escape')toggle(false)
   if(e.target===input&&e.key==='Enter'&&!e.shiftKey&&!e.isComposing){
     e.preventDefault()
     q('form').requestSubmit()
   }
 })
 q('form').onsubmit=e=>{
   e.preventDefault()
   const value=input.value.trim()
   if(!value)return
   toggle(false);post(value,true);input.value='';input.focus({preventScroll:true})
   setTimeout(()=>post(/进度|情况/.test(value)?'设计进度 85%，验收用例 60%，回归测试 72%。点击全景里的进度气泡可以查看分工。':'收到了。这条消息仅在本页模拟，未发送给团队成员。'),480)
 }
})()
// Touch and trackpad scrolling stay native. Allow mouse panning on the scenery.
;(() => {
 const rail=document.querySelector('#viewport')
 let start
 rail.onpointerdown=e=>{
   if(e.pointerType!=='mouse'||e.button!==0||e.target.closest('article,button,dialog'))return
   e.preventDefault()
   start={x:e.clientX,left:rail.scrollLeft}
   rail.setPointerCapture(e.pointerId)
 }
 rail.onpointermove=e=>{
   if(start)rail.scrollLeft=start.left+start.x-e.clientX
 }
 rail.onlostpointercapture=()=>{start=null}
})()
