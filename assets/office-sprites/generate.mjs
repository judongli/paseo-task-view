// Run with node assets/office-sprites/generate.mjs. No external dependencies.
import { deflateSync } from 'node:zlib'
import { writeFileSync } from 'node:fs'
const save=(name,data)=>writeFileSync(new URL(name,import.meta.url),data)
const int=n=>{const b=Buffer.alloc(4); b.writeUInt32BE(n>>>0); return b}
function chunk(tag,data){
  const bytes=Buffer.concat([Buffer.from(tag),data])
  let c=-1
  for(const v of bytes){c^=v; for(let i=0;i<8;i++) c=(c>>>1)^((c&1)*0xedb88320)}
  return Buffer.concat([int(data.length),bytes,int(~c)])
}
function png(w,h,pixel){
  const raw=Buffer.alloc(h*(1+4*w))
  for(let y=0;y<h;y++)for(let x=0;x<w;x++){
    const color=pixel(x,y)
    if(color) raw.writeUInt32BE(parseInt(color+'ff',16),y*(1+4*w)+1+4*x)
  }
  return Buffer.concat([Buffer.from('89504e470d0a1a0a','hex'),chunk('IHDR',Buffer.concat([int(w),int(h),Buffer.from([8,6,0,0,0])])),chunk('IDAT',deflateSync(raw,{level:9})),chunk('IEND',Buffer.alloc(0))])
}
const ink='261820',white='fff3d8',gold='ffca58',red='d94a4b'
function mix(a,b,t){
  return a.match(/../g).map((v,i)=>Math.round(parseInt(v,16)*(1-t)+parseInt(b.slice(i*2,i*2+2),16)*t).toString(16).padStart(2,'0')).join('')
}
const skin=['ffcd9e','ffdab6','e9a273','b86d4c','8f4e3d','f2b685']
// hair, cloth, complexion, cut, outfit, details, jaw
const cast=`
483039 46765b 0 tousle hood cans+spec 0
563437 138779 1 bun coat drop 1
814433 f3cc95 0 waves knit flower 2
ef7377 f9e1bc 1 bun hood cans 2
372b40 9852b3 5 part suit spec 1
392936 445577 0 crop plaid cap 0
ffc15d e2d7d3 1 spike hood black 1
683a39 ec922c 5 bob coat hoop 2
472d35 92b950 0 pony knit round+bow 1
523138 649fdf 1 long stripe cans 0
3b3248 497bd2 0 sweep polo none 1
874934 827e91 2 curls hood round 0
36212b f2be49 4 puff overall band+hoop 2
ac603b 28788a 1 braid sailor freckle 1
564139 b45145 3 fade jacket beard+spec 3
e6d5ba 685681 2 quiff vest round 3
383043 d66662 0 twin qipao pins 2
9b5141 618657 1 shag scarf beanie 1
342637 eebc86 3 wrap coat jewel 1
42616d a74650 1 blunt sailor clip 0
502e2a 527497 4 locs stripe gold 3
e9ad56 8a4b69 0 flip vest beret 2
523d45 268e86 5 topknot kimono beard 3
aa7562 d98a41 1 page overall round+flower 0
332632 56537c 3 coils suit hoop+spec 1
a8492e 488c79 1 mane plaid freckle+band 2
494056 b2bcce 2 under jacket black 3
77628f dd778e 0 buns scarf drop 2
ababa9 40606f 5 bald vest round+stache 3
362838 e8ac38 2 tail hood visor+stud 1
e79d70 326b78 1 pony suit flower+round 2
372634 858f53 4 fade hood cap+stud 3
a65544 426298 2 bob stripe beret 1
293444 68a98b 0 quiff jacket spec+stache 3
542f31 f68c5d 5 braid overall visor 2
fff0c1 699ab8 1 blunt scarf pins 0
573a3d 874e77 3 curls vest beard 3
a64d47 4b6264 0 spike plaid black 1
473e50 b2564d 2 long kimono flower+drop 1
784839 86acbb 1 part stripe beanie+round 2
2e2635 df8850 4 twin knit bow+hoop 0
9d909b 527859 0 bun qipao pins+spec 1
603d36 6373ac 5 under polo cap+spec 3
d48161 994256 1 waves sailor cans 2
392d36 cfa660 3 locs jacket band+round 1
534153 6e9092 5 shag hood freckle+clip 0
63413c 9c734b 2 bald suit beard+spec 3
a88759 5177ad 0 topknot scarf black 1
a55837 91a867 1 buns overall flower+freckle 2
322634 d75f48 3 puff coat visor+drop 1
`.trim().split('\n').map(s=>s.split(' '))
function draw([hair,cloth,tone,cut,shirt,acc,jaw],frame,id){
  const a=Array.from({length:64},()=>Array(64).fill(null))
  let dy=0
  function dot(x,y,c){if(a[y+dy]&&x>=0&&x<64)a[y+dy][x]=c}
  function rect(x,y,w,h,c){for(let j=0;j<h;j++)for(let i=0;i<w;i++)dot(x+i,y+j,c)}
  function line(c,...v){
    for(let i=2;i<v.length;i+=2){
      const x=v[i-2],y=v[i-1],u=v[i]-x,vv=v[i+1]-y,n=Math.max(1,Math.abs(u),Math.abs(vv))
      for(let j=0;j<=n;j++)dot(x+Math.round(u*j/n),y+Math.round(vv*j/n),c)
    }
  }
  function poly(c,...p){
    for(let y=0;y<64;y++){
      const xs=[]
      for(let i=0,j=p.length-2;i<p.length;j=i,i+=2){
        const b=p[i+1],d=p[j+1]
        if((b>y)!=(d>y))xs.push(Math.round(p[i]+(p[j]-p[i])*(y-b)/(d-b)))
      }
      xs.sort((a,b)=>a-b)
      for(let i=0;i<xs.length;i+=2)rect(xs[i],y,xs[i+1]-xs[i]+1,1,c)
    }
    line(c,...p,p[0],p[1])
  }
  function oval(x,y,w,h,c){
    for(let j=-h;j<=h;j++){const r=Math.floor((w+.4)*Math.sqrt(1-(j/(h+.3))**2));rect(x-r,y+j,2*r+1,1,c)}
  }
  function ball(x,y,w,h,c){oval(x,y,w+1,h+1,ink);oval(x,y,w,h,c)}
  const has=k=>acc.split('+').includes(k)
  const s=skin[tone],ss=mix(s,'982e29',.34),light=mix(s,white,.43),blush=mix(s,'f14e46',.5)
  const h=hair,d=mix(h,ink,.53),l=mix(h,'ffbc87',.25),shine=mix(l,white,.24)
  const c=cloth,b=mix(c,ink,.37),deep=mix(c,ink,.63),hi=mix(c,white,.36)
  const nod=frame>=3?2:0
  dy=nod
  function lock(x,y,w,r){
    ball(x,y,w,r,d);oval(x,y-2,w-1,r-2,h);oval(x-1,y-4,w-3,2,l)
  }
  if(cut==='bun')lock(19,12,8,9)
  if(cut==='topknot')lock(26,8,6,5)
  if(cut==='buns'){lock(16,14,7,7);lock(45,13,7,7)}
  if(cut==='pony'||cut==='tail'){lock(14,29,7,16);lock(12,40,6,9);line(l,10,26,9,34,12,40)}
  if(['waves','long','mane','wrap','twin','blunt','locs','bob','flip','shag','page','braid'].includes(cut)){
    const end=({bob:39,page:42,flip:42,shag:41,blunt:47})[cut]||54
    poly(d,14,24,46,22,49,end-9,52,end-3,45,end,16,end,10,end-1,13,end-10)
    if(['waves','mane','shag','flip'].includes(cut))for(const x of [14,46])for(let y=28;y<end;y+=9)lock(x+(y%3?0:-2),y,6,7)
    if(cut==='mane')for(let j=0;j<6;j++)lock(10+j%2*3,18+j*6,6,7)
  }
  if(cut==='puff')for(let j=0;j<10;j++)lock(20+Math.round(10*Math.cos(j*.63)),16+Math.round(7*Math.sin(j*.63)),6,6)
  dy=0
  // Shoulders, neckline and tailoring
  const wide=jaw==='3'||shirt==='hood'?3:0
  poly(c,11-wide,63,12-wide,53,16-wide,45,24,41,36,40,45,44,51,55,51,63)
  poly(b,38,43,45,46,51,58,47,63,42,62)
  line(deep,41,50,44,58,43,63)
  poly(b,16,61,24,50,28,55,31,63,20,63)
  poly(ss,25,36,36,36,36,43,34,48,26,44)
  line(ink,25,39,25,43,33,48,36,44)
  if(['coat','suit','jacket','plaid','vest','polo'].includes(shirt)){
    poly(white,23,41,32,45,37,41,39,44,36,63,31,63)
    poly(hi,22,42,26,42,34,61,24,52,26,49,21,48)
    line(deep,22,43,21,48,26,49,24,52,34,62)
    poly(b,37,42,41,45,40,49,42,51,36,62)
    line(deep,37,42,36,61)
    if(shirt==='suit'||shirt==='vest'){poly(red,31,45,36,45,34,48,36,56,34,59,32,55,33,48)}
    if(shirt==='vest'||shirt==='polo'){poly(c,26,shirt==='vest'?50:45,34,55,40,47,41,63,28,63);line(b,27,49,34,55,40,48)}
    if(shirt==='plaid'){for(let x=18;x<46;x+=7)rect(x,47,2,15,deep);for(let y=49;y<63;y+=5)rect(16,y,28,1,'d88959')}
    if(shirt==='jacket')rect(25,52,5,2,gold)
  }else if(shirt==='hood'){
    ball(21,44,9,5,b);poly(c,13,43,20,39,29,44,34,49,24,47,18,47)
    line(hi,14,43,20,41,30,46);line(deep,19,46,32,49,39,44)
    for(const x of [29,37]){rect(x,49,1,8,deep);rect(x-1,49,1,7,white)}
  }else if(shirt==='overall'){
    poly(white,19,43,24,41,33,46,38,42,43,45,40,59,22,58)
    for(const x of [23,39]){rect(x,43,3,11,b);rect(x,50,2,2,gold)}
    rect(23,53,19,10,b);rect(29,55,9,6,c)
  }else if(shirt==='scarf'){
    ball(30,45,13,5,'a63337');rect(23,48,7,15,red);line('ff9569',19,44,27,47,37,47,41,44);rect(23,55,7,2,gold)
  }else if(shirt==='sailor'||shirt==='kimono'){
    poly(white,20,42,24,41,34,48,38,42,41,43,34,54)
    line(deep,21,43,34,52,40,44)
    if(shirt==='sailor')poly(red,33,51,28,49,29,56,34,53,39,56,39,50)
  }else{
    oval(31,43,8,4,b);oval(31,42,6,3,ss)
    if(shirt==='stripe')for(let y=49;y<63;y+=6)rect(23,y,20,3,white)
    if(shirt==='knit')for(let x=26;x<43;x+=4)rect(x,49,1,11,hi)
    if(shirt==='qipao'){line(deep,32,46,42,52,42,61);rect(35,48,4,1,gold);rect(40,54,3,1,gold)}
  }
  dy=nod
  const wideFace=[0,-1,1,2][jaw],chin=[40,41,39,42][jaw]
  const cx=45+wideFace
  ball(30,23,16,15,d)
  if(cut==='coils'||cut==='curls')for(let j=0;j<10;j++)lock(30+Math.round(16*Math.cos(j*.57)),22+Math.round(12*Math.sin(j*.57)),5,6)
  // Cheek, ear and cast shadow
  const face=[20,25,24,15,39,13,cx,21,cx,33,cx-(jaw==='3'?2:4),chin-2,37,chin,31,chin,23,chin-5,20,32]
  poly(ink,...face);poly(s,21,25,25,16,38,14,cx-1,21,cx-1,33,cx-(jaw==='3'?3:5),chin-3,37,chin-1,31,chin-1,24,chin-6,21,32)
  poly(ss,21,24,25,17,40,17,42,23,33,22,27,26,25,33,30,38,22,34)
  ball(20,31,3,4,s);line(ss,19,32,19,30,21,30,21,32)
  rect(27,32,4,2,blush);rect(42,32,2,1,blush);rect(37,32,2,1,ss);dot(37,31,light)
  if(has('freckle'))for(const x of [27,29,31,40,42])dot(x,32+x%3,'b96648')
  if(has('beard')){
    poly(d,23,29,27,34,32,36,34,34,39,34,42,36,45,32,44,39,39,43,32,43,25,38)
    line(h,27,36,31,39,33,39);rect(35,40,4,1,h)
  }
  for(const x of [31-(id%3===0?1:0),41]){
    line(d,x-2,25,x,24-id%2,x+2,24)
    if(frame===4){line(ink,x-1,29,x+2,29);continue}
    rect(x-1,27,2,4,ink);rect(x,28,1,2,'432932');dot(x-1,27,white)
    if(jaw==='2'||jaw==='1')rect(x-2,27,3,1,ink)
  }
  const lip=has('beard')?light:tone==='4'?'ed9276':'9b3739'
  line(lip,34,35,35,36,38,36,39,35)
  if(id%4===1&&!has('beard')){rect(34,35,5,2,'802835');rect(35,37,3,1,red);rect(35,35,3,1,white)}
  if(has('stache')){oval(34,35,3,1,h);oval(39,35,3,1,h)}
  // Crown and fringe silhouettes
  if(cut==='bald'){
    oval(32,20,14,11,s);oval(35,15,4,1,light);oval(19,23,3,6,h)
  }else if(cut==='wrap'){
    poly('537890',11,22,13,14,19,9,28,6,37,7,44,12,47,19,47,31,45,24,38,17,25,24,20,34,12,38)
    poly('34506a',12,19,16,14,30,19,43,12,48,21,47,43,42,46,46,26,38,18,26,25,22,39,32,46,19,51,12,38)
    line('83b5bb',13,21,19,13,29,18,41,11);line('749dae',16,25,16,38,23,46)
    oval(19,34,2,2,gold)
  }else{
    const fringe={
      tousle:[48,24,43,21,43,25,38,20,35,24,34,19,26,25,26,21,21,28],
      spike:[48,22,41,19,42,24,36,19,32,25,32,20,23,25],
      part:[46,23,40,19,37,14,35,21,24,26,26,22,21,25],
      sweep:[46,23,41,16,38,15,33,23,25,27,28,22,20,27],
      blunt:[46,23,40,23,39,19,38,23,28,23,27,19,26,25,24,38,17,38],
      page:[47,29,42,22,32,22,29,19,28,23,25,23,23,37,16,38],
      quiff:[45,21,40,16,30,18,26,16,22,23],
      under:[45,18,41,15,32,19,24,21,22,20],
      fade:[45,19,41,16,26,16,23,22],
      topknot:[45,23,38,15,28,18,23,23],
      bob:[48,29,43,22,38,15,34,21,24,27,25,35,19,40,14,35],
      buns:[46,24,40,20,37,24,34,19,30,24,27,21,23,28],
      flip:[46,24,42,21,37,16,34,21,24,25,22,34,15,39,10,36],
      braid:[46,24,38,16,32,21,22,24],
      long:[46,27,40,17,37,15,36,22,26,27,24,39,20,45,18,36],
      pony:[46,23,42,19,38,15,35,23,35,18,25,26,23,32],
      twin:[46,24,40,21,39,24,35,20,34,24,26,23,23,32],
      bun:[46,24,41,20,37,15,33,22,26,25,23,32],
      waves:[47,26,42,23,36,15,36,21,31,19,24,27,22,35,16,38]
    }
    const edge=fringe[cut]||fringe[['part','sweep','tousle','bun'][id%4]]
    const top=cut==='spike'||cut==='tousle'?[12,28,9,22,14,21,10,17,16,16,14,10,21,12,22,6,26,9,33,4,34,8,43,6,41,10,49,12,46,15,50,20]:
      cut==='quiff'?[14,26,16,15,23,11,28,5,41,4,47,7,48,11,44,14]:
      [14,27,13,20,17,13,23,9,31,7,39,9,45,14]
    poly(h,...top,...edge,21,28,17,27)
    line(d,...edge,21,28)
    line(l,17,19,21,14,28,11,32,11);rect(21,14,5,2,l);rect(22,14,2,1,shine)
    line(l,36,11,40,13,42,16);dot(39,13,shine)
    line(d,16,23,20,19,21,17);line(d,27,19,31,16,32,13)
    if(cut==='fade'||cut==='under'){poly(d,14,19,24,18,22,28,16,27);line(l,15,23,22,21)}
    if(['curls','coils','locs'].includes(cut))for(let j=0;j<7;j++)lock(14+j*5,17+Math.round(3*Math.cos(j)),4,cut==='locs'?6:4)
    if(cut==='coils'||cut==='curls'){oval(30,13,13,6,h);for(const x of [19,25,31,38])line(l,x,14,x+1,12,x+4,12)}
    if(cut==='locs')for(const x of [13,18,23]){rect(x-2,20,4,21,d);rect(x-1,21,1,17,h);rect(x-2,36+x%4,4,2,gold)}
  }
  if(cut==='braid'||cut==='twin')for(const x of cut==='twin'?[17,46]:[18]){for(let j=0;j<4;j++)lock(x+j%2*2,35+j*5,4,4);rect(x-2,51,7,2,red)}
  if(has('hoop')){ball(20,36,2,3,gold);oval(20,36,1,2,d)}
  if(has('drop')||has('stud')){rect(19,34,2,2,gold);if(has('drop'))oval(20,38,1,2,white)}
  if(has('spec')||has('round')){
    line(ink,21,27,27,28);rect(35,28,3,1,ink)
    for(const x of [31,41]){
      if(has('round')){for(let j=0;j<48;j++)dot(x+Math.round(Math.cos(j/7)*4),29+Math.round(Math.sin(j/7)*4),ink)}
      else line(ink,x-4,26,x+4,26,x+4,31,x+3,32,x-3,32,x-4,31,x-4,26)
      rect(x-2,27,1,2,white);rect(x-1,28,2,2,ink)
    }
  }
  if(has('band')){line(ink,13,21,20,12,34,9,43,13);line(red,13,22,20,13,34,10,43,14);line(red,13,23,20,14,34,11,43,15);rect(20,13,2,2,white)}
  if(has('flower'))for(const [x,y] of [[21,19],[16,23]]){oval(x,y,3,1,white);oval(x,y,1,3,white);rect(x-1,y-1,3,3,gold)}
  if(has('pins')||has('clip'))for(const y of [19,22])line(has('pins')?gold:'ff8f82',16,y,22,y-3)
  if(has('bow')){poly('b4cc4a',10,11,17,15,22,10,23,19,17,17,10,20);rect(15,14,3,4,gold)}
  if(has('cap')||has('beanie')||has('beret')){
    const hat=has('cap')?(id===5?'f2d0a1':c):has('beret')?'a43c43':c
    const x=has('beret')?26:30
    ball(x,14,18,10,hat);oval(x-4,10,9,4,mix(hat,white,.3))
    if(has('beret')){rect(25,2,3,4,d);line(d,13,20,30,19,45,13)}
    else if(has('beanie')){rect(11,16,38,6,b);for(let j=13;j<49;j+=3)rect(j,17,1,4,hi);rect(33,17,6,4,white)}
    else {line(b,31,5,36,10,37,17);rect(40,12,3,4,white)}
  }
  if(has('cap')||has('visor')){
    poly(ink,16,20,33,16,47,16,56,20,53,23,37,21,17,23)
    poly(has('visor')?c:d,17,20,34,17,47,17,54,20,52,21,36,20,17,22)
  }
  if(has('black')||has('cans')){
    const band=has('black')?'423b47':'f5e9da'
    for(let j=-2;j<=2;j++)line(Math.abs(j)===2?ink:band,16+j,28,16+j,19,20+j,12,26+j,8,34+j,7)
    ball(17,30,5,6,band);oval(17,30,3,4,'81757c');rect(15,27,2,4,'b5a9a2')
  }
  dy=0
  // Bent elbows and alternating fingertips
  const sleeve=shirt==='vest'||shirt==='overall'?white:c
  for(const far of [true,false]){
    const up=frame&&(frame%2===1)===far?3:0
    const x=far?46:33,y=58-up
    if(far){poly(b,41,56,47,53,52,59,51,63,41,63);line(deep,41,56,47,53,52,59)}
    else{
      poly(mix(sleeve,ink,.32),11-wide,63,12-wide,53,16,46,20,46,24,50,24,56,32,y-1,34,63)
      poly(sleeve,12-wide,61,14-wide,52,17,47,21,47,23,51,22,58,30,y,31,62)
      line(deep,13-wide,52,16,47,20,46,24,50,24,55,31,y-2,33,62)
      line(mix(sleeve,white,.48),14-wide,54,17,49,20,49)
      line(b,18,58,24,56)
      if(shirt==='stripe')for(const j of [0,5])line(white,13,53+j,22,51+j)
      if(shirt==='plaid'){rect(17,49,2,13,deep);rect(13,53,10,2,'df925e')}
      line(deep,28,y-1,30,63);line(hi,29,y-1,31,62)
    }
    poly(ink,x-2,y,x+3,y-3,x+8,y-3,x+12,y,x+12,y+3,x+8,y+4,x-1,y+4)
    poly(s,x-1,y,x+3,y-2,x+7,y-2,x+11,y,x+11,y+2,x+7,y+3,x,y+3)
    rect(x+2,y-1,5,1,light);line(ink,x-1,y+4,x+8,y+4,x+12,y+3)
    for(const j of [5,8])line('9d5040',x+j,y+1,x+j+1,y+3)
  }
  return a.map((row,y)=>row.map((v,x)=>v||([a[y-1]?.[x],a[y+1]?.[x],row[x-1],row[x+1]].some(Boolean)?ink:null)))
}
function drawElaina(frame){
  const a=Array.from({length:64},()=>Array(64).fill(null))
  let dy=0
  function dot(x,y,c){if(a[y+dy]&&x>=0&&x<64)a[y+dy][x]=c}
  function rect(x,y,w,h,c){for(let j=0;j<h;j++)for(let i=0;i<w;i++)dot(x+i,y+j,c)}
  function line(c,...v){
    for(let i=2;i<v.length;i+=2){
      const x=v[i-2],y=v[i-1],u=v[i]-x,vv=v[i+1]-y,n=Math.max(1,Math.abs(u),Math.abs(vv))
      for(let j=0;j<=n;j++)dot(x+Math.round(u*j/n),y+Math.round(vv*j/n),c)
    }
  }
  function poly(c,...p){
    for(let y=0;y<64;y++){
      const xs=[]
      for(let i=0,j=p.length-2;i<p.length;j=i,i+=2){
        const b=p[i+1],d=p[j+1]
        if((b>y)!=(d>y))xs.push(Math.round(p[i]+(p[j]-p[i])*(y-b)/(d-b)))
      }
      xs.sort((a,b)=>a-b)
      for(let i=0;i<xs.length;i+=2)rect(xs[i],y,xs[i+1]-xs[i]+1,1,c)
    }
    line(c,...p,p[0],p[1])
  }
  function oval(x,y,w,h,c){
    for(let j=-h;j<=h;j++){const r=Math.floor((w+.4)*Math.sqrt(1-(j/(h+.3))**2));rect(x-r,y+j,2*r+1,1,c)}
  }
  // Elaina palette
  const hatDark='1d1928',hatMain='2f2b3d',hatMid='403a54',hatHi='5a5273'
  const hatBand='4c3f70',hatBandHi='72639e',hatBandDark='27203d'
  const hairDeep='737089',hairShade='9896ad',hairMain='d9d8e4',hairHi='f4f4fa'
  const s='ffe2c8',ss='e4b39b',sLight='fff3e6',blush='f49ca2'
  const eyeTop='3b2f78',eyeMid='6254bd',eyeBot='9a92f5',eyeHi='ffffff'
  const shirtW='f7f5fc',shirtS='cfd0e0'
  const tieDark='24223a',tieMain='3b3c66',tieHi='5c6096'
  const broochRim='b87b1a',broochGold='ffd24c',broochHi='fff6b8'

  const nod=frame>=3?2:0

  // 1. Long flowing ashen silver-gray back hair (moves with nod)
  dy=nod
  poly(hairShade,13,21,46,21,47,38,47,53,43,57,15,59,10,55,11,36)
  poly(hairMain,14,22,45,22,46,38,46,52,42,56,16,57,12,53,13,36)
  // Flowing hair locks & highlights at the back/sides
  line(hairShade,15,34,14,48,15,57)
  line(hairDeep,19,36,18,50,19,57)
  line(hairHi,13,32,13,44,14,52)
  line(hairHi,16,35,16,46)
  line(hairShade,45,32,46,45,45,52)
  line(hairHi,44,30,45,42)
  // Soft tapered hair tips at bottom
  poly(hairShade,11,54,14,59,17,57,21,60,24,57,13,54)
  poly(hairMain,12,53,14,58,17,56,20,59,22,56,13,53)

  // 2. Body: Black witch robe, capelet, white shirt, ribbon & gold star brooch (dy=0)
  dy=0
  // Main robe torso & shoulders
  poly(hatMain,11,63,12,52,16,44,24,41,37,40,45,44,51,54,51,63)
  // Right shoulder/side shadow
  poly(hatDark,39,43,45,45,51,55,51,63,41,63)
  line(hatMid,41,45,46,52,48,62)
  // Short witch capelet mantle drape over shoulders
  poly(hatMain,13,45,22,41,38,41,47,45,49,52,42,53,36,50,24,51,15,53,12,50)
  line(hatDark,13,52,19,53,26,51,36,51,43,53,49,51)
  line(hatMid,15,46,20,43,24,42)
  line(hatHi,16,45,20,43)
  line(hatDark,20,46,18,52)
  // Neck & cast shadow
  poly(ss,26,38,36,38,36,44,33,47,26,44)
  poly(s,27,39,35,39,35,43,32,45,27,43)
  line(ink,26,40,26,43,32,46,36,43)
  // White collared shirt V-neck
  poly(shirtW,25,42,32,46,38,42,39,46,36,54,30,54,26,46)
  poly(shirtS,26,43,31,46,31,53,28,51)
  line(ink,25,42,31,47,38,42)
  // White collar points
  poly(shirtW,24,42,27,41,31,45,27,47)
  poly(shirtW,38,41,40,43,36,47,33,45)
  line(shirtS,25,45,28,46)
  line(shirtS,35,46,39,44)
  // Dark indigo-black ribbon / cravat bow at collar
  poly(tieDark,29,46,32,45,35,45,38,46,37,49,34,48,31,49)
  rect(32,45,3,3,tieMain)
  dot(33,46,tieHi)
  // Ribbon tails
  poly(tieDark,31,48,33,48,32,54,29,53)
  poly(tieMain,33,48,35,48,37,53,34,54)
  // Gold Star Witch Brooch on left chest (clearly visible in avatar crop y=45..50!)
  // 5x5 high-contrast star centered at (26, 48)
  rect(25,47,3,3,broochRim)
  dot(26,46,broochGold)
  dot(26,50,broochGold)
  dot(24,48,broochGold)
  dot(28,48,broochGold)
  rect(25,48,3,1,broochGold)
  rect(26,47,1,3,broochGold)
  dot(26,48,broochHi)
  // Subtle lower robe pleats
  line(hatDark,25,54,24,63)
  line(hatMid,37,54,39,63)

  // Long silver hair strands draping forward over the shoulders (moves slightly with nod)
  dy=nod
  // Left shoulder hair drape
  poly(hairShade,12,41,21,41,23,54,19,60,13,59,10,51)
  poly(hairMain,13,41,20,41,21,53,18,58,14,57,11,50)
  line(hairHi,14,43,14,52)
  line(hairHi,17,44,17,54)
  line(hairShade,19,43,20,53)
  line(ink,21,44,22,52)
  // Right shoulder hair drape
  poly(hairShade,41,41,47,41,48,51,45,55,42,53)
  poly(hairMain,42,41,46,41,46,50,44,53,43,51)
  line(hairHi,44,42,45,49)

  // 3. Head, Face, Violet-Blue Eyes, Bangs (dy=nod)
  // Hair base silhouette behind face
  oval(32,27,14,13,hairShade)
  // Face contour (chin at y=41 so StagePerson y<43 is complete)
  const face=[21,26,24,20,40,20,44,25,44,34,40,39,36,41,31,41,25,37,21,33]
  poly(ink,...face)
  poly(s,22,26,25,21,39,21,43,26,43,34,39,38,36,40,31,40,26,37,22,33)
  // Soft shadow under bangs & left cheek
  poly(ss,22,25,25,22,42,22,43,26,36,26,27,27,25,33,29,38,23,34)
  // Delicate ear peeking on left
  poly(ink,19,30,22,29,22,36,19,35)
  rect(20,31,2,4,s)
  dot(20,33,ss)
  // Soft blush & nose
  rect(27,33,3,2,blush)
  rect(41,33,2,2,blush)
  dot(37,33,ss)
  dot(37,32,sLight)

  // Distinctive Violet-Blue Eyes (y=28..31)
  for(const x of [30,40]){
    // Delicate eyebrows (ashen gray)
    line(hairDeep,x-2,26,x,25,x+2,26)
    if(frame===4){
      // Gentle closed-eye smile
      line(ink,x-2,30,x-1,29,x+1,29,x+2,30)
      continue
    }
    // Upper lash
    rect(x-2,28,4,1,ink)
    dot(x-2,29,ink)
    // Sclera peek on outer corner
    dot(x+2,29,'ffffff')
    dot(x+2,30,'f0eef8')
    // Rich violet-blue iris (3px wide x 3px tall)
    rect(x-1,29,3,1,eyeTop)
    dot(x+1,29,'2c2163')
    rect(x-1,30,3,1,eyeMid)
    rect(x-1,31,3,1,eyeBot)
    // Crisp specular highlight
    dot(x-1,29,eyeHi)
    dot(x+1,31,'c4befc')
  }
  // Composed, gentle smile
  line('a14d5c',34,36,35,37,38,37,39,36)
  dot(36,37,'c9717e')

  // Soft blunt bangs (齐刘海) & cheek-framing side locks (鬓发)
  // Bangs under the hat brim (y=20..26)
  poly(hairMain,19,21,45,21,45,27,42,24,41,27,37,25,35,27,31,25,29,27,25,25,23,28,19,27)
  // Shadow directly beneath hat brim
  rect(20,21,25,2,hairShade)
  line(hairDeep,21,21,44,21)
  // Bangs highlight sheen
  line(hairHi,23,23,27,23)
  line(hairHi,30,23,35,23)
  line(hairHi,38,23,42,23)
  // Subtle strand separations
  line(hairShade,24,23,24,27)
  line(hairShade,30,23,30,26)
  line(hairShade,36,23,36,26)
  line(hairShade,41,23,41,26)
  line(hairDeep,23,27,25,25,29,27,31,25,35,27,37,25,41,27,42,24)

  // Left cheek-framing side lock (鬓发)
  poly(hairMain,17,22,23,22,24,33,23,43,19,45,16,38)
  line(hairShade,17,23,17,37,19,44)
  line(hairHi,20,25,20,35,21,41)
  line(hairDeep,23,27,23,36,22,42)
  // Right cheek-framing side lock
  poly(hairMain,43,22,47,22,47,36,45,43,43,41,44,32)
  line(hairShade,46,24,46,36,45,42)
  line(hairHi,44,25,44,34)
  line(hairDeep,43,27,43,35)

  // 4. Iconic Large Pointed Black Witch Hat (dy=nod)
  // Underside brim shadow
  poly(hatDark,6,21,16,18,33,17,48,18,54,21,49,22,33,20,16,22)
  // Wide sweeping brim
  poly(hatMain,5,20,14,16,32,15,47,16,55,20,51,21,33,19,15,20)
  // Brim top highlight & dark rim edge
  line(hatHi,9,18,17,16,32,15,46,16,52,18)
  line(hatDark,6,20,15,20,33,19,50,21,54,20)
  line(ink,5,20,14,16,32,15,47,16,55,20)

  // Tall pointed witch hat crown curving gracefully back-left (peak y=3, sleek tip at (10,6))
  poly(hatMain,16,16,18,11,16,7,10,6,15,4,24,3,33,5,39,10,43,16)
  // Deep shadow on underside of bent tip & right back slope
  poly(hatDark,10,6,18,7,20,11,19,16,16,16,18,11,15,7)
  poly(hatDark,35,7,39,10,43,16,38,16,35,11)
  // Mid-tone & soft cloth fold highlights on crown
  poly(hatMid,18,5,24,4,32,6,36,11,35,15,24,15,22,9)
  line(hatHi,19,5,24,4,31,6,35,9)
  line(hatHi,24,8,29,9,32,12)
  line(hatDark,20,9,25,11,28,14)
  // Hatband wrapping around crown base (y=14..17)
  poly(hatBand,16,15,24,14,34,14,43,15,43,17,34,16,24,16,16,17)
  line(hatBandHi,19,15,26,14,34,14,40,15)
  line(hatBandDark,16,17,24,16,34,16,43,17)
  // Tiny gold accent buckle on the hatband
  rect(36,15,3,2,broochGold)
  dot(37,15,broochHi)

  // 5. Typing arms & hands (dy=0, alternating rhythm matching other sprites)
  dy=0
  for(const far of [true,false]){
    const up=frame&&(frame%2===1)===far?3:0
    const x=far?46:33,y=58-up
    if(far){
      poly(hatDark,41,56,47,53,52,59,51,63,41,63)
      line(hatMid,42,56,47,54,50,58)
      // White shirt cuff peek
      line(shirtW,46,54,50,58)
    }else{
      poly(hatDark,11,63,12,53,16,47,20,47,24,51,24,56,32,y-1,34,63)
      poly(hatMain,12,61,14,52,17,48,21,48,23,51,22,58,30,y,31,62)
      line(hatDark,13,52,16,48,20,47,24,51,24,55,31,y-2,33,62)
      line(hatHi,14,54,17,49,20,49)
      line(hatMid,18,58,24,56)
      // Crisp white shirt cuff at wrist
      line(shirtS,28,y-1,30,63)
      line(shirtW,29,y-1,31,62)
    }
    poly(ink,x-2,y,x+3,y-3,x+8,y-3,x+12,y,x+12,y+3,x+8,y+4,x-1,y+4)
    poly(s,x-1,y,x+3,y-2,x+7,y-2,x+11,y,x+11,y+2,x+7,y+3,x,y+3)
    rect(x+2,y-1,5,1,sLight)
    line(ink,x-1,y+4,x+8,y+4,x+12,y+3)
    for(const j of [5,8])line('c48678',x+j,y+1,x+j+1,y+3)
  }
  return a.map((row,y)=>row.map((v,x)=>v||([a[y-1]?.[x],a[y+1]?.[x],row[x-1],row[x+1]].some(Boolean)?ink:null)))
}
const all=cast.map((person,i)=>Array.from({length:5},(_,f)=>i===1?drawElaina(f):draw(person,f,i)))
const art=all.map(frames=>'data:image/png;base64,'+png(320,64,(x,y)=>frames[x>>6][y][x%64]).toString('base64'))
save('../../client/office-sprite-art.ts','// Generated by assets/office-sprites/generate.mjs\nexport const officeSpriteArt = [\n'+art.map(uri=>'  "'+uri+'",').join('\n')+'\n];\n')
save('preview.png',png(1920,960,(x,y)=>all[Math.floor(y/192)*10+Math.floor(x/192)][0][Math.floor(y/3)%64][Math.floor(x/3)%64]))
