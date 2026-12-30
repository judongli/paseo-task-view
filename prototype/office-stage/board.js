;(() => {
  const plans = [
    {
      name:'办公室改版', team:'产品设计', owner:'阿晴', sprite:3, progress:85,
      files:[
        ['设计方案','让办公室里的每个人都能被看见',
          ['空间安排','把办公桌移到房间左侧，桌前留出两个人并肩站立的位置。从门口到桌前的通道保持畅通。'],
          ['交互方式','点击桌上的文件夹查阅材料，点击秘书开始对话。讨论方案时可以把两扇窗口一起打开。'],
          ['待确认','邀请负责人时，先收起工作台。等人到场后，由你决定何时重新打开。']],
        ['评审记录','第二轮评审纪要',
          ['已通过','沿用木地板与窗景，私人办公室和团队区之间保留一条连续的走道。'],
          ['已调整','缩小人物头顶的名牌，把文件夹入口放在桌面边缘。'],
          ['下一步','林川在窄屏上复查入口间距，阿晴根据结果调整桌面摆件。']]
      ]
    },
    {
      name:'验收计划', team:'工程研发', owner:'阿泽', sprite:8, progress:60,
      files:[
        ['验收清单','桌面与窄屏验收范围',
          ['已完成','桌面端已验证工作台和聊天窗口各自开合。切换材料后，原有草稿保持不变。'],
          ['复查中','邀请不同负责人，检查进门的人物、名牌和聊天头像是否一致。'],
          ['待确认','本轮是否加入手机竖屏？若加入，由小满补充软键盘弹出后的可见范围检查。']],
        ['测试记录','窗口切换复查记录',
          ['测试准备','先输入一段未发送的消息，再把验收清单中的一段话引用到聊天。'],
          ['操作步骤','收起聊天，前往团队区，再回办公室打开聊天。'],
          ['检查结果','桌面端保留了草稿和引用材料。窄屏端将在设备到位后复查。']]
      ]
    },
    {
      name:'预览版发布', team:'发布运维', owner:'迟木', sprite:5, progress:35,
      files:[
        ['发布方案','v2.12 预览版交付安排',
          ['准备中','迟木已核对版本号，正在根据最新提交编译桌面安装包。'],
          ['交付条件','星野校验安装包，确认可以安装、启动和退出后交给质量保障组。'],
          ['风险处理','若回归测试发现草稿丢失，暂停分发并保留上一版安装包。']],
        ['变更摘要','本次预览版有哪些变化',
          ['独立窗口','可以一边翻阅方案，一边在聊天里讨论选中的段落。'],
          ['邀请到场','受邀负责人从团队区走到桌前，讨论结束后可送回工位。'],
          ['保留现场','往返全景时保留当前阅读的材料和未发送的消息。']]
      ]
    }
  ]
  const board = document.querySelector('#board')
  board.innerHTML = `
    <div class="board-head"><i aria-hidden="true"></i><h1>工作台</h1>
      <button id="closeBoard" aria-label="收起工作台">×</button>
    </div>
    <div class="plan-tabs" role="group" aria-label="切换方案">
      ${plans.map((p,i)=>`<button data-plan="${i}">${p.name}</button>`).join('')}
    </div>
    <div class="board-scroll"></div>
    <div class="board-bottom"><small>可选中文字，或点段落旁的 ❞</small>
      <button id="quoteMaterial">引用到聊天</button>
    </div>`
  const scroll = board.querySelector('.board-scroll')
  const quote = board.querySelector('#quoteMaterial')
  const fileIndex = plans.map(()=>0)
  let active = 0
  function render() {
    const p = plans[active]
    const file = fileIndex[active]
    const [, title, ...sections] = p.files[file]
    board.querySelectorAll('[data-plan]').forEach((tab,i)=>tab.setAttribute('aria-pressed',i===active))
    scroll.innerHTML = `
      <div class="owner">
        <i style="background-image:url(../my-office/${p.sprite}.png)"></i>
        <b>${p.team} · ${p.owner}</b><strong>进展 ${p.progress}%</strong>
      </div>
      <div class="progress"><div style="width:${p.progress}%"></div></div>
      <div class="files" role="group" aria-label="切换材料">材料
        ${p.files.map(([name],i)=>`<button data-material="${i}" aria-pressed="${i===file}">${name}</button>`).join('')}
      </div>
      <div class="paper"><h2>${title}</h2>
        ${sections.map(([label,text],i)=>`
          <div class="passage">
            <button data-quote="${i}" aria-label="引用${label}到聊天" title="引用本段到聊天">❞</button>
            <h3>${label}</h3><p>${text}</p>
          </div>`).join('')}
      </div>`
    scroll.scrollTop = 0
    const cite = text => window.quoteMaterial(`《${title}》${text}`)
    scroll.querySelectorAll('[data-quote]').forEach((button,i)=>{
      button.onclick = ()=>cite(sections[i][1])
    })
    quote.onclick = ()=>cite(selectedText() || sections.map(([label,text])=>label+' · '+text).join('\n'))
    quote.textContent = '引用到聊天'
  }
  function selectedText() {
    const selection = window.getSelection()
    const paper = scroll.querySelector('.paper')
    return paper.contains(selection.anchorNode) && paper.contains(selection.focusNode)
      ? selection.toString().trim() : ''
  }
  document.addEventListener('selectionchange',()=>{
    if(!board.hidden) quote.textContent = selectedText() ? '引用选文到聊天' : '引用到聊天'
  })
  quote.onmousedown = e=>e.preventDefault()
  board.querySelector('#closeBoard').onclick = ()=>window.toggleBoard()
  board.addEventListener('click',e=>{
    const {plan, material} = e.target.dataset
    if(plan !== undefined) active = Number(plan)
    else if(material !== undefined) fileIndex[active] = Number(material)
    else return
    render()
  })
  render()
})()
