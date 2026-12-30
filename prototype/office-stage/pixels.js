// Integer coordinates in the same 64-pixel sprite space as the suite.
const studio = (() => {
  const assets = {}
  const ready = Promise.all([0,1,3,5,8,12,'chair','sideMonitor'].map(id=>{
    const img = assets[id] = new Image()
    img.src = '../my-office/'+id+'.png'
    return img.decode()
  }))
  let c
  const use = selector => c = document.querySelector(selector).getContext('2d')
  const ink='#43251f', wood='#ae6136', honey='#e49549', gold='#ffdc85', cream='#fff2cb'
  function r(x,y,w,h,color){ c.fillStyle=color; c.fillRect(x,y,w,h) }
  function box(x,y,w,h,color,edge=ink,d=1){
    r(x,y,w,h,edge)
    r(x+d,y+d,w-d*2,h-d*2,color)
  }
  function cushion(x,y,w,h,base,light){
    box(x,y,w,h,base,ink,2)
    r(x+2,y+2,w-4,2,light)
    r(x+3,y+4,2,h-8,light)
    r(x+2,y+h-5,w-4,3,'#512b2b55')
  }
  use('#lounge')
  r(9,63,136,6,'#73351a55')
  for(const x of [15,130])box(x,51,9,15,wood)
  cushion(12,10,130,46,'#a35433',honey)
  for(let j=0;j<3;j++){
    const x=17+j*42
    cushion(x,6,42,36,'#407463','#80ac79')
    cushion(x,38,42,17,'#608f72','#a6bc80')
    r(x+20,23,3,3,'#2c5446')
    r(x+20,26,3,1,'#88ae77')
  }
  cushion(22,22,24,22,'#e8a147',gold)
  cushion(110,22,24,22,'#e8a147',gold)
  for(const x of [4,134])cushion(x,30,17,30,wood,honey)
  for(const x of [48,103])box(x,73,6,17,wood)
  cushion(41,58,75,23,honey,gold)
  box(54,58,22,13,'#56735b')
  r(56,67,19,2,cream)
  box(91,54,10,12,cream)
  box(92,55,8,4,wood)
  box(101,57,3,6,gold)
  use('#folder canvas')
  box(3,1,18,9,'#ffb523',ink,2)
  box(3,5,36,23,'#dd7e27',ink,2)
  box(7,4,29,20,cream)
  r(10,7,18,1,'#bc9668')
  r(10,10,21,1,'#bc9668')
  for(let i=0;i<17;i++){
    const x=Math.floor(i/4)
    r(x,13+i,42-2*x,1,ink)
    if(i>1&&i<15)r(x+2,13+i,38-2*x,1,i===2?'#ffff9b':i>12?'#ed9229':'#ffc238')
  }
  box(9,17,14,6,cream,'#b66824')
  r(11,19,9,2,'#ab6933')
  function office(){
    use('#desk')
    c.imageSmoothingEnabled=false
    r(26,111,125,14,'#25212155')
    c.drawImage(assets.chair,22,54,49,62)
    // Bent knees and shoes extend past the side of the chair.
    box(44,92,32,13,'#383146',ink,2)
    box(60,97,14,18,'#46415a',ink,2)
    r(62,98,9,5,'#46415a')
    r(64,100,6,2,'#68617a')
    box(60,111,19,9,'#643d30',ink,2)
    r(63,113,10,2,'#ae7549')
    c.drawImage(assets[0],0,0,64,64,25,34,64,64)
    // A deep desk, with the drawer pedestal facing the viewer.
    box(77,49,77,80,wood,ink,2)
    for(const x of [78,142])box(x,122,11,11,wood)
    box(82,95,67,30,honey)
    box(86,99,59,22,'#c4783b','#824024')
    box(107,102,17,4,gold)
    r(84,96,62,2,gold)
    r(88,117,55,2,'#a55a34')
    for(const x of [90,139])box(x,104,3,3,gold)
    for(let i=0;i<65;i++){
      const x=Math.floor((64-i)/6)
      r(70+x,35+i,91-2*x,1,ink)
      if(i>1 && i<63)r(72+x,35+i,87-2*x,1,i<4||i===57?gold:i>57?wood:'#efaf61')
    }
    for(let i=0;i<30;i++)r(84+i*19%44,41+i*13%50,5+i%14,1,'#ce793638')
    box(78,62,14,25,'#524244')
    for(let x=80;x<91;x+=3)for(let y=64;y<86;y+=4)r(x,y,2,3,'#b3a0a0')
    c.save();c.translate(121,34);c.scale(-1,1);c.drawImage(assets.sideMonitor,0,0,32,35);c.restore()
    box(131,40,11,14,cream)
    box(132,41,9,5,wood)
    box(142,44,4,7,cream)
  }
  const coats={1:['#156759','#39a788'],3:['#ac7654','#ffdec1'],5:['#394566','#7187a3'],8:['#63862f','#a1c849'],12:['#98582e','#f2bd58']}
  function person(selector,id,frame=0){
    use(selector+' canvas')
    c.clearRect(0,0,64,84)
    const [dark,light]=coats[id]
    c.canvas.dataset.frame=frame
    const step=[0,3,6,3,0,-3,-6,-3][frame]
    const lift=Math.abs(step)===6?2:0
    c.save()
    c.translate(0,-lift)
    const outline='#291e2a'
    for(const side of [-1,1]){
      const x=27+side*5
      const stride=side*step
      const foot=74+lift-(stride<0?3:0)
      for(let y=60;y<=foot+1;y++){
        const px=x+Math.round(stride*(y-60)/(foot-59))
        r(px,y,11,1,outline)
        r(px+2,y,7,1,side>0?'#373046':'#49435b')
        r(px+3,y,2,1,'#635c71')
      }
      box(x+stride,foot,13,7,'#724436',outline,2)
      r(x+stride+6,foot+2,4,1,'#d99461')
    }
    // Tapered hem, turned collar, brass buttons and swinging near arm.
    for(let y=41;y<66;y++){
      const inset=y<49?Math.floor((49-y)*.8):y>62?y-62:0
      r(18+inset,y,28-inset*2,1,outline)
      if(y<64){
        r(20+inset,y,24-inset*2,1,dark)
        r(24+inset,y,19-inset*2,1,light)
      }
    }
    r(36,49,1,14,dark)
    for(let y=43;y<53;y++){
      const width=Math.ceil((53-y)/2)
      r(36-width,y,width*2,1,cream)
    }
    for(let y of [53,58])r(38,y,2,2,gold)
    box(19-step,56,9,8,'#ffcd96',outline)
    for(let y=45;y<=58;y++){
      const x=18-Math.round(step*(y-45)/13)
      const d=y<48?48-y:0
      r(x+d,y,12-d*2,1,outline)
      if(y<58){
        r(x+d+1,y,10-d*2,1,dark)
        if(y<55)r(x+d+3,y,8-d*2,1,light)
      }
    }
    r(23,48,4,2,'#ffffff66')
    c.drawImage(assets[id],0,0,64,43,0,0,64,43)
    c.restore()
  }
  ready.then(()=>{office();person('#secretary',1)})
  return {ready,person}
})()
