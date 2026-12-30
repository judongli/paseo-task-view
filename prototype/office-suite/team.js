;(() => {
  const team = document.querySelector('#team')
  const groups = [
    ['产品设计', '调整办公室像素比例', 85, [3,'阿晴','调整桌椅和人物的比例'], [5,'林川','核对窄屏下的视野范围']],
    ['工程研发', '补全验收用例', 60, [8,'阿泽','整理桌面端验收清单'], [12,'小满','确认窄屏是否纳入本次验收'], '待确认'],
    ['质量保障', '运行 E2E 回归测试', 72, [5,'小雨','重跑主干端到端用例'], [3,'阿哲','对比两次运行的失败记录']],
    ['客户端', '适配 Windows 7', 48, [12,'阿远','检查旧版系统启动流程'], [8,'可可','验证输入法与快捷键']],
    ['数据分析', '核对周报数据', 100, [3,'小禾','汇总本周完成的任务'], [8,'阿简','复核项目维度的统计结果'], '已完成'],
    ['发布运维', '打包 v2.12 预览版', 35, [5,'迟木','按最新提交重新编译'], [12,'星野','校验安装包并交给测试组']]
  ]
  const style = document.createElement('style')
  style.textContent = `
  #team .stations{position:absolute;inset:max(84px,18%) 2% 4% 7%;display:grid;grid-template-columns:repeat(3,1fr);grid-template-rows:repeat(2,1fr);gap:2dvh 1vw;align-items:center;justify-items:center}
  #team .station{position:relative;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:0;width:100%;border:0;padding:0;margin:0;background:none;box-shadow:none;cursor:pointer;color:#473120;font:600 clamp(13px,1.1vw,17px)/1.4 "PingFang SC",sans-serif}
  #team .status-note{position:relative;background:#fff5d8;border:2px solid #57331f;border-radius:12px;box-shadow:inset 0 -3px #edcd8b,inset 0 2px #fffef0,0 4px #6a371d40;padding:9px 14px 12px;display:grid;grid-template-columns:1fr auto;align-items:center;gap:6px 16px;margin-bottom:1.9dvh;text-align:left;transition:transform .15s}
  #team .status-note:after{content:"";width:14px;height:14px;position:absolute;left:calc(50% - 7px);bottom:-8px;transform:rotate(45deg);border-right:2px solid #57331f;border-bottom:2px solid #57331f;background:#edcd8b}
  #team .station:hover .status-note,#team .station:focus-visible .status-note{transform:translateY(-4px);background:#fffbe9}
  #team .status-note b{color:var(--ink);font-size:.92em}
  #team .status-note i{grid-column:1/-1;background:linear-gradient(to right,var(--bar) var(--pct),#e1cfab var(--pct));height:6px;border-radius:2px;box-shadow:inset 0 1px #47300c30}
  #team .pair{position:relative;width:min(25vw,39dvh,430px);aspect-ratio:2;image-rendering:pixelated;display:block;filter:drop-shadow(0 5px #6d321e35)}
  #team .pair>*{position:absolute;display:block}
  #team .worker{background-size:500% 100%;width:29%;aspect-ratio:1;bottom:42%}
  #team .wood-tag{background:linear-gradient(#68402b,#4b2d21);box-shadow:inset 0 1px #c08754,0 2px #8f552d;border:2px solid #392317;color:#fff5d8;border-radius:7px;padding:4px 12px;position:relative;margin-top:-.75dvh;font-size:.9em}
  #team .wood-tag span{margin-left:10px;color:#ffda97}
  #team .assignments{box-sizing:border-box;border-radius:17px;width:min(420px,92vw);padding:26px;margin:auto;background:#fff6df;border:3px solid #57331f;color:#493321;box-shadow:inset 0 0 0 4px #edcd8b,0 8px 0 #57331f;font:15px/1.6 "PingFang SC",sans-serif}
  #team .assignments::backdrop{background:#2c1a0f66}
  #team .assignments button{font:inherit;cursor:pointer;border:none;background:none;color:#385941;padding:4px 9px;border-radius:8px}
  #team .assignments button:hover{background:#d6e1c5}
  #team .assignments .dismiss{float:right;font-size:22px;line-height:1}
  #team .assignments h3{margin:6px 0 20px;font-size:20px}
  #team .assignee{display:flex;align-items:center;gap:12px;padding:14px 0;border-top:1px dashed #cda876}
  #team .assignee small{display:block;color:#77593b;font-size:13px}
  #team .assignee i{background-size:500% 100%;image-rendering:pixelated;flex:none;width:44px;height:44px}
  #team .assignee .ask{margin-left:auto;white-space:nowrap;background:#e5eace;font-size:13px}
  @media(max-width:740px) and (orientation:portrait){
    #team .stations{inset:82px 2% 2% 5%;grid-template-columns:repeat(2,1fr);grid-template-rows:repeat(3,1fr)}
    #team .pair{width:min(42vw,25dvh)}
    #team .station{font-size:clamp(10px,3vw,13px)}
    #team .status-note{padding:6px 7px 9px;gap:5px}
    #team .wood-tag{padding:3px 6px}
  }
  @media(max-height:640px) and (orientation:landscape){
    #team .stations{inset:80px 2% 1% 5%;gap:1dvh}
    #team .pair{width:min(25vw,calc(90dvh - 228px))}
    #team .station{font-size:clamp(10px,1.5vw,13px)}
    #team .status-note{padding:3px 6px 6px;gap:3px 6px;margin-bottom:9px}
    #team .status-note i{height:4px}
    #team .wood-tag{padding:1px 6px}
  }`
  document.head.append(style)
  const stations = document.createElement('div')
  stations.className = 'stations'
  const dialog = document.createElement('dialog')
  dialog.className = 'assignments'
  dialog.setAttribute('aria-labelledby','assigned-title')
  team.append(stations, dialog)
  const asset = id => '../my-office/'+id+'.png'
  const picture = (id,x,y,w,h,flip=false) =>
    `<img alt="" draggable="false" src="${asset(id)}" style="left:${x}%;top:${y}%;width:${w}%;height:${h}%;transform:scaleX(${flip?-1:1})">`
  groups.forEach(([group,title,pct,a,b,state='进行中'],i)=>{
    const button = document.createElement('button')
    button.type = 'button'
    button.className = 'station'
    button.setAttribute('aria-haspopup','dialog')
    button.style.cssText = `--pct:${pct}%;--bar:${state==='待确认'?'#e3a33d':'#509568'};--ink:${state==='待确认'?'#985311':'#286145'}`
    button.innerHTML = `
      <span class="status-note">${title}<b>${pct}%</b><i></i></span>
      <span class="pair">
        ${picture('chair',19,24,26,57)}${picture('chair',55,24,26,57)}
        ${picture('table'+[1,2,0,2,0,1][i],0,34,100,64)}
        ${[a,b].map(([id],k)=>`<span class="worker" style="left:${17.5+36*k}%;background-image:url(${asset(id)});transform:scaleX(${k?-1:1})"></span>${picture('sideMonitor',28+28*k,36,16,30,!k)}`).join('')}
      </span>
      <span class="wood-tag">${group}<span>分工 ›</span></span>`
    button.onclick = ()=>{
      dialog.innerHTML = `<button class="dismiss" aria-label="关闭分工">×</button>
        ${group} · ${state} ${pct}%<h3 id="assigned-title">${title}</h3>
        ${[a,b].map(([id,name,job])=>`<div class="assignee"><i style="background-image:url(${asset(id)})"></i><div><strong>${name}</strong><small>${job}</small></div><button class="ask" data-name="${name}">@ 邀请</button></div>`).join('')}`
      dialog.querySelector('.dismiss').onclick = ()=>dialog.close()
      dialog.querySelectorAll('.ask').forEach(ask=>ask.onclick=()=>{
        dialog.close()
        window.invite(ask.dataset.name)
      })
      dialog.showModal()
    }
    stations.append(button)
  })
})()
