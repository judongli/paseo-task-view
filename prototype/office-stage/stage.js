;(() => {
  const q = s=>document.querySelector(s)
  const rail=q('#viewport'), home=q('#home'), board=q('#board'), chat=q('#chat')
  const input=q('textarea'), log=q('#log'), menu=q('#people'), guest=q('#guest')
  // Each pair follows the station order and portrait IDs in office-suite/team.js.
  const members = [
    ['产品设计','阿晴',3,'林川',5], ['工程研发','阿泽',8,'小满',12],
    ['质量保障','小雨',5,'阿哲',3], ['客户端','阿远',12,'可可',8],
    ['数据分析','小禾',3,'阿简',8], ['发布运维','迟木',5,'星野',12]
  ].flatMap(([team,name,id,other,sprite])=>[{team,name,id,leader:true},{team,name:other,id:sprite}])
  const secretary={name:'秘书',id:1}, me={name:'我',id:0}
  let visitor=null, moving=false, restore=false

  function go(right){
    rail.scrollTo({left:right?home.offsetWidth:0,behavior:'smooth'})
  }
  q('#panorama').onclick=()=>go(true)
  q('#workbench').onclick=()=>go(false)
  rail.onscroll=()=>{
    const right=rail.scrollLeft>home.offsetWidth*.5
    q('#panorama').hidden=right
    q('#workbench').hidden=!right
  }
  rail.addEventListener('wheel',e=>{
    if(moving||e.deltaX||e.ctrlKey||e.target.closest('article,dialog'))return
    e.preventDefault()
    rail.scrollLeft+=e.deltaY*(e.deltaMode?32:1)
  },{passive:false})

  function panels(left,right){
    board.hidden=!left
    chat.hidden=!right
    menu.hidden=true
    q('#boardBtn').textContent=left?'收起工作台':restore?'恢复工作台':'工作台'
    q('#chatBtn').textContent=right?'收起聊天':'秘书聊天'
    q('#boardBtn').setAttribute('aria-expanded',left)
    q('#chatBtn').setAttribute('aria-expanded',right)
    if(right)log.scrollTop=log.scrollHeight
  }
  panels(false,false)
  window.toggleBoard=()=>{
    go(false)
    restore=false
    panels(board.hidden,!chat.hidden)
  }
  q('#folder').onclick=q('#boardBtn').onclick=window.toggleBoard
  q('#secretary').onclick=q('#chatBtn').onclick=q('#closeChat').onclick=()=>{
    go(false)
    panels(!board.hidden,chat.hidden)
  }
  window.quoteMaterial=text=>{
    panels(true,true)
    input.value+=(input.value?'\n':'')+text+'\n'
    input.focus({preventScroll:true})
    input.scrollTop=input.scrollHeight
  }
  function post(text,author=secretary){
    const item=document.createElement('div')
    item.className='msg'+(author===me?' mine':'')
    item.innerHTML='<i></i><div><div><b></b><time></time></div><p></p></div>'
    item.querySelector('i').style.backgroundImage='url(../my-office/'+author.id+'.png)'
    item.querySelector('b').textContent=author.name
    item.querySelector('time').textContent=new Date().toTimeString().slice(0,5)
    item.querySelector('p').textContent=text
    log.append(item)
    log.scrollTop=log.scrollHeight
  }
  post('早上好！桌上的文件夹里有最新方案，可以直接引用到这里。')
  post('今天有哪些进展？',me)
  post('办公室改版已完成 85%，验收用例已完成 60%。还需要确认是否把手机竖屏纳入本轮验收。')

  function walk(person,back){
    guest.hidden=false
    guest.classList.toggle('returning',back)
    guest.querySelector('b').textContent=person.name
    return new Promise(resolve=>{
      const start=performance.now()
      const tick=now=>{
        const progress=Math.min(1,(now-start)/2200)
        const distance=back?progress:1-progress
        const scene=q('#scene').getBoundingClientRect()
        const door=home.offsetWidth-scene.left-guest.offsetWidth*.5
        guest.style.left=(scene.width*.75*(1-distance)+door*distance)+'px'
        studio.person('#guest',person.id,Math.floor(progress*24)%8)
        if(progress<1)requestAnimationFrame(tick)
        else{
          guest.style.left=''
          guest.hidden=back
          resolve()
        }
      }
      requestAnimationFrame(tick)
    })
  }
  async function visit(next){
    if(moving)return
    if(next===visitor){ go(false); panels(!board.hidden,true); return }
    moving=true
    restore ||= !board.hidden
    panels(false,false)
    document.body.classList.add('moving')
    rail.scrollTo({left:0,behavior:'instant'})
    q('#team').inert=true
    home.inert=true
    const notice=q('#notice')
    notice.hidden=false
    await studio.ready
    if(visitor){
      notice.textContent=visitor.name+' 正在返回工位'
      await walk(visitor,true)
      post(visitor.name+' 已返回'+visitor.team+'组。')
    }
    visitor=next
    if(next){
      notice.textContent=next.team+' · '+next.name+' 正在走来'
      await walk(next,false)
      post('我到啦！'+next.team+'这边的进展和待确认事项，我们一起过一下吧。',next)
    }
    q('#visit strong').textContent=next?next.name+' · '+next.team+' · 在场':'团队 Leader'
    q('#invite').hidden=!!next
    q('#dismiss').hidden=!next
    notice.hidden=true
    home.inert=q('#team').inert=false
    document.body.classList.remove('moving')
    panels(false,true)
    moving=false
  }
  window.invite=name=>visit(members.find(person=>person.name===name))
  q('#dismiss').onclick=()=>visit(null)
  for(const person of members.filter(p=>p.leader)){
    const b=document.createElement('button')
    b.innerHTML='<i></i><div>'+person.name+'<small>'+person.team+'</small></div>'
    b.querySelector('i').style.backgroundImage='url(../my-office/'+person.id+'.png)'
    b.onclick=()=>visit(person)
    menu.append(b)
  }
  q('#invite').onclick=q('#mention').onclick=()=>menu.hidden=!menu.hidden
  document.addEventListener('pointerdown',e=>{
    if(!e.target.closest('#people,#invite,#mention'))menu.hidden=true
  })
  input.oninput=()=>menu.hidden=input.value[input.selectionStart-1]!=='@'
  document.addEventListener('keydown',e=>{
    if(e.key==='Escape')menu.hidden=true
    if(e.target===input&&e.key==='Enter'&&!e.shiftKey&&!e.isComposing){
      e.preventDefault()
      q('#composer').requestSubmit()
    }
  })
  q('#composer').onsubmit=e=>{
    e.preventDefault()
    const text=input.value.trim()
    if(!text)return
    menu.hidden=true
    post(text,me)
    input.value=''
    input.focus({preventScroll:true})
    post(visitor?'收到，我会和'+visitor.team+'的同事核对细节，再把结果补进评审记录。':'收到，我会把这条意见整理进讨论记录。',visitor||secretary)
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
