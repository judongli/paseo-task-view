const fs=require('node:fs')
process.chdir(__dirname)
const read=name=>fs.readFileSync('../../client/office-'+name+'.ts','utf8')
for(const m of (read('panorama')+read('furniture')).matchAll(/export const (\w+) = \{ uri: "data:image\/\w+;base64,([^"]+)/g)){
 if(!["panorama","chair","table0","table1","table2","sideMonitor"].includes(m[1]))continue
 const file=m[1]=='panorama'?'scene.jpg':m[1]+'.png'
 fs.writeFileSync(file,Buffer.from(m[2],'base64'))
}
const people=read('sprite-art').match(/(?<=base64,)[^"]+/g)
for(const i of [0,1,3,5,8,12])fs.writeFileSync(i+'.png',Buffer.from(people[i],'base64'))
const {chromium}=require('../office-preview/node_modules/playwright')
;(async()=>{
 const browser=await chromium.launch({channel:'chrome'})
 try{
 const page=await browser.newPage({viewport:{width:1440,height:900}})
 await page.goto(require('node:url').pathToFileURL(__dirname+'/index.html').href)
 await page.screenshot({path:'office.png',fullPage:true})
 for(const [title,path] of [['调整办公室像素图大小','detail.png'],['补全验收用例','acceptance.png']]){
  await page.locator('.scene button').filter({hasText:title}).click()
  const task=page.locator('details[open]').filter({has:page.locator('summary').getByText(title,{exact:true})})
  await task.locator('p').waitFor({state:'visible',timeout:3000})
  await page.mouse.move(0,0)
  await page.screenshot({path,fullPage:true,animations:'disabled'})
 }
 await page.locator('input').fill('现在有什么风险？')
 await page.keyboard.press('Enter')
 await page.waitForSelector('.reply')
 }finally{await browser.close()}
})()
