// Draw on small integer grids so the new furnishings share the sprites' pixel scale.
;(() => {
 let c,seed=221
 const rand=n=>Math.floor((seed=seed*16807%2147483647)/2147483647*n)
 function use(id){c=document.getElementById(id).getContext('2d')}
 function rect(x,y,w,h,color){c.fillStyle='#'+color;c.fillRect(x,y,w,h)}
 function box(x,y,w,h,ink,fill){
   rect(x,y,w,h,ink);rect(x+1,y+1,w-2,h-2,fill)
 }
 const oak='542f22',dark='3f361c',gold='ffd27a'
 function leaf(x,y,n){
   const shade=['356335','568d30','78a633','9bbd3f'][rand(4)]
   for(let i=0;i<n;i++){
     const w=Math.min(i+2,n-i,Math.ceil(n*.4))
     rect(x-w,y+i,w*2,1,dark)
     if(i&&i<n-1)rect(x-w+1,y+i,w*2-2,1,i<n*.65?shade:'40602b')
     if(i>0&&i<n*.5)rect(x-w+2,y+i,Math.max(1,w-2),1,'d3df60')
   }
 }
 function pot(x,y,w,h){
   for(let i=0;i<h;i++){
     const d=Math.floor(i*3/h)
     rect(x+d,y+i,w-2*d,1,oak)
     if(i<h-1){
       rect(x+d+1,y+i,w-2*d-2,1,'b36542')
       rect(x+d+2,y+i,w-2*d-6,1,i>4?'e89b5f':'af5937');if(i>4)rect(x+d+3,y+i,2,1,'ffc585')
     }
   }
   box(x-1,y-2,w+2,5,oak,'f9ba75')
   rect(x+2,y-1,w-5,1,'ffe4a6')
 }
 use('sprout')
 rect(12,7,2,12,dark);leaf(7,6,10);leaf(18,1,12);pot(6,18,14,9)
 use('fern')
 rect(7,82,49,4,'6a381b55')
 for(let i=0;i<12;i++){
   const x=9+rand(44),y=3+rand(39)
   for(let j=y;j<66;j++)rect(Math.round(x+(29-x)*(j-y)/(66-y)),j,2, dark)
 }
 pot(13,60,35,24)
 for(let i=0;i<42;i++)leaf(10+rand(41),Math.floor(i*1.1)+2,12+rand(10))
 use('library')
 rect(5,110,82,10,oak)
 box(4,25,84,92,oak,'b2703e')
 box(8,29,76,63,oak,'633627')
 for(let row=0;row<3;row++){
   const y=49+row*21
   for(let x=10;x<79;){
     const w=4+rand(4),h=11+rand(8)
     if(x+w>83)break
     const color=['a24f37','455c70','dfae68','607c61','c77a46','9d6045'][rand(6)]
     box(x,y-h,w,h,'412424',color)
     rect(x+1,y-h+2,w-2,1,gold)
     rect(x+1,y-4,w-2,2,'f7d896')
     rect(x+1,y-h+1,1,h-2,'ffffff35')
     x+=w
   }
   box(7,y,78,5,oak,'cd8647');rect(8,y+1,76,1,gold)
 }
 for(let x of [8,46]){
   box(x,97,37,17,oak,'c88141');rect(x+1,98,35,1,gold)
   box(x+14,103,9,5,oak,gold)
 }
 box(1,23,90,7,oak,'c1763f');rect(2,24,88,2,gold)
 box(55,5,19,18,oak,'f8cd88');rect(58,8,13,12,'83b3be')
 rect(58,15,13,5,'698337');rect(65,10,3,3,'fff4ae')
 pot(15,13,19,10)
 for(let i=0;i<17;i++)leaf(6+rand(34),rand(9),8+rand(5))
 for(let i=0;i<8;i++)leaf(6+rand(6),10+4*i,9)
 use('carpet')
 const sand='f4d191',teal='33594a',pine='254437'
 for(let x=2;x<239;x+=3){rect(x,0,2,106,'d4a96d');rect(x,0,1,105,sand)}
 rect(1,4,238,98,pine)
 rect(3,6,234,94,'487961')
 function ring(d,color){
   rect(d,d+3,240-2*d,1,color);rect(d,102-d,240-2*d,1,color)
   rect(d,d+3,1,100-2*d,color);rect(239-d,d+3,1,100-2*d,color)
 }
 function gem(x,y,r,color){
   for(let j=-r;j<=r;j++){const a=r-Math.abs(j);rect(x-a,y+j,2*a+1,1,color)}
 }
 ring(4,sand);ring(6,pine);ring(13,pine);ring(15,sand)
 rect(17,20,206,66,teal)
 for(let i=0;i<6600;i++)rect(rand(236)+2,rand(94)+6,1+rand(3),1,rand(2)?'ffedb111':'0a1d2519')
 for(let x=10;x<238;x+=10)for(let y of [13,92]){
   gem(x,y,3,sand);gem(x,y,1,'b1663e')
 }
 for(let x of [10,229])for(let y=23;y<90;y+=10)gem(x,y,2,sand)
 for(let x=26;x<=215;x+=21)for(let y of [29,76]){
   gem(x,y,6,'629278');gem(x,y,4,teal);gem(x,y,1,sand)
 }
 use('cat')
 rect(4,27,53,3,'30202455')
 const cat=[
 '            #######      ',
 '          ##oooyyoo##    ',
 '  #    # #yoyyoyyoyyo#   ',
 ' #o#  #o#oyyyyyyyyyyyo#  ',
 ' #po##op#yyyyyyyyyyyyy#  ',
 '#yoyyyoyy#yyyyyyy######  ',
 '#yyyyyyyy#yyyyy##wwoyyo# ',
 '#y##ww##y#yyyy#wwwyoyyo# ',
 ' #wwppww#wwww#yyoooyyo#  ',
 '  ####################   ']
 cat.forEach((row,y)=>[...row].forEach((a,x)=>{
   if(a!==' ')rect(3+x*2,8+y*2,2,2,({'#':oak,o:'cc7137',y:'ffb95e',w:'fff0c2',p:'ec8867'})[a])
 }))
})()
