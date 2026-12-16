/* Browser acceptance of the shared homepage draft and navigation. No real model calls. */
const {test,before,after}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),http=require('node:http');
const {chromium}=require('playwright');
const root=path.resolve(__dirname,'../..');
let browser,server,base;
before(async()=>{
 server=http.createServer((req,res)=>{
  let pathname;try{pathname=decodeURIComponent(new URL(req.url,'http://localhost').pathname);}catch{res.writeHead(400).end();return;}
  const file=path.resolve(root,'.'+(pathname==='/'?'/index.html':pathname));
  if(!file.startsWith(root+path.sep)){res.writeHead(404).end();return;}
  fs.readFile(file,(err,data)=>{if(err){res.writeHead(404).end();return;}res.setHeader('Content-Type',({'.html':'text/html','.css':'text/css','.js':'application/javascript','.svg':'image/svg+xml','.png':'image/png','.jpg':'image/jpeg','.woff2':'font/woff2'})[path.extname(file)]||'application/octet-stream');res.end(data);});
 });await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));base='http://127.0.0.1:'+server.address().port;
 browser=await chromium.launch({headless:true,...(process.env.CANVAS_BROWSER_PATH?{executablePath:process.env.CANVAS_BROWSER_PATH}:{})});
});
after(async()=>{await browser?.close();if(server)await new Promise(resolve=>server.close(resolve));});
async function pageFor(t,{navLocation='primary'}={}){
 const context=await browser.newContext({viewport:{width:1920,height:1080}});
 if(navLocation!==null)await context.addInitScript(value=>localStorage.setItem('lingxi_homepage_creation_nav_secondary',value),navLocation==='secondary'?'on':'off');
 const page=await context.newPage(),errors=[],bad=[];page.on('pageerror',e=>errors.push(e.message));page.on('response',r=>{if(r.status()>=400)bad.push(r.url());});
 await page.goto(base,{waitUntil:'networkidle'});await page.evaluate(()=>document.fonts.ready);
 t.after(async()=>{assert.deepEqual(errors,[]);assert.deepEqual(bad,[]);await context.close();});return page;
}
test('six creation modes keep a single draft and do not create history until sending',async t=>{
 const p=await pageFor(t),count=await p.locator('#menu [data-session-id]').count();
 assert.equal(await p.locator('#view-home').isVisible(),true);
 assert.equal(await p.locator('#hp-home-send').isDisabled(),true);
 assert.equal((await p.locator('.hp-titlebar').innerText()).trim(),'');
 assert.equal(await p.locator('#primary-nav [data-nav]').count(),12);
 assert.equal(await p.locator('#primary-nav [data-nav="assistant"]').count(),0);
 await p.locator('#home-input').fill('保留文字与附件，不发送');
 for(const mode of ['ppt','site','video','image','data']){
  await p.locator('[data-home-mode="'+mode+'"]').click();
  assert.equal(await p.locator('#view-home').getAttribute('data-mode'),mode);
  assert.equal(await p.locator('#home-input').inputValue(),'保留文字与附件，不发送');
  assert.equal(await p.locator('#secondary-sidebar').isVisible(),true);
  assert.equal(await p.locator('#menu [data-session-id]').count(),count);
  assert.equal(await p.locator('#home-input').count(),1);
  if(['image','data'].includes(mode)){
   assert.equal(await p.locator('#primary-nav [aria-current="page"]').getAttribute('data-nav'),'home');
   await p.locator('#hp-capability').hover();
   assert.equal(await p.locator('.hp-capability-exit').isVisible(),true);
   await p.locator('#hp-capability').click();
  }else{
   assert.equal(await p.locator('#primary-nav [aria-current="page"]').getAttribute('data-nav'),mode);
   await p.locator('[data-nav="home"]').click();
  }
 }
});
test('attachments, both sidebars and original navigation icons survive mode switching',async t=>{
 const p=await pageFor(t);
 await p.locator('#home-plus').click();await p.locator('[data-tool="upload"]').click();
 await p.locator('#mock-file-list [data-file]').first().click();await p.locator('#mock-file-open').click();
 const attachments=await p.locator('#home-attachments').innerText();assert(attachments.trim());
 await p.locator('[data-home-mode="image"]').click();assert.equal(await p.locator('#home-attachments').innerText(),attachments);
 await p.locator('#hp-capability').click();await p.locator('[data-home-mode="data"]').click();assert.equal(await p.locator('#home-attachments').innerText(),attachments);
 await p.locator('.hp-nav-boundary').hover({position:{x:15,y:518}});
 const a=await p.locator('.hp-rail-face').boundingBox(),r=await p.locator('#primary-nav').boundingBox();assert(a.x>=r.x&&a.x+a.width<=r.x+r.width);assert.equal(a.width,12);assert.equal(a.height,24);
 await p.locator('#hp-primary-toggle').click();await p.waitForTimeout(200);
 assert.equal(Math.round((await p.locator('#primary-nav').boundingBox()).width),52);
 assert.equal((await p.locator('#primary-nav').innerText()).trim(),'');
 assert.equal(await p.locator('#primary-nav [data-nav="extensions"]').count(),1);
 assert.equal(await p.locator('#primary-nav [data-nav="timer"]').count(),1);
 await p.locator('#primary-nav [data-nav="extensions"]').hover();assert.equal(await p.locator('.hp-nav-tip-label').textContent(),'专家·技能·连接器');
 await p.locator('#primary-nav [data-nav="timer"]').focus();assert.equal(await p.locator('.hp-nav-tip-label').textContent(),'定时任务');await p.keyboard.press('Escape');assert.equal(await p.locator('.hp-nav-tooltip').isVisible(),false);
 await p.locator('#btn-collapse').click();assert.equal(await p.locator('#secondary-sidebar').isVisible(),false);
 await p.locator('#btn-collapse').click();assert.equal(await p.locator('#secondary-sidebar').isVisible(),true);
 await p.locator('[data-nav="docs"]').click();assert.equal(await p.locator('#view-docspace').isVisible(),true);
 await p.locator('[data-nav="home"]').click();assert.equal(await p.locator('#home-attachments').innerText(),attachments);
 await p.locator('[data-nav="account"]').click();assert.equal(await p.locator('#key-mask').isVisible(),true);
});
test('boundary handle follows pointer hover without retaining mouse focus',async t=>{
 const p=await pageFor(t),button=p.locator('#hp-primary-toggle'),zone=p.locator('.hp-nav-boundary');
 const opacity=()=>button.evaluate(n=>Number(getComputedStyle(n).opacity));
 await p.mouse.move(600,80);await p.waitForTimeout(150);assert.equal(await opacity(),0);
 await zone.hover({position:{x:15,y:518}});await p.waitForTimeout(150);assert.equal(await opacity(),1);
 await p.mouse.move(600,80);await p.waitForTimeout(150);assert.equal(await opacity(),0);
 for(let i=0;i<2;i++){
  await button.hover();await button.click();await p.mouse.move(600,80);await p.waitForTimeout(230);
  assert.equal(await button.evaluate(n=>document.activeElement===n),true);
  assert.equal(await opacity(),0,'Pointer leave hides the handle even when the click retained focus');
 }
 await p.locator('#primary-nav [data-nav="account"]').focus();await p.keyboard.press('Tab');await p.waitForTimeout(150);
 assert.equal(await button.evaluate(n=>document.activeElement===n),true);
 assert.equal(await opacity(),1,'Keyboard focus still exposes the handle');
 await p.keyboard.press('Enter');await p.waitForTimeout(230);assert.equal(await opacity(),1);
 await p.keyboard.press('Tab');await p.waitForTimeout(150);assert.equal(await opacity(),0);
});

test('sending from a capability creates one discoverable session and preserves WPS generation', {timeout:90000},async t=>{
 const p=await pageFor(t,{navLocation:null}),count=await p.locator('#menu [data-session-id]').count();
 await p.locator('[data-home-mode="ppt"]').click();await p.locator('#home-input').fill('生成PPT');await p.locator('#hp-home-send').click();
 await p.locator('#view-chat').waitFor({state:'visible'});
 assert.equal(await p.locator('#menu [data-session-id]').count(),count+1);
 assert.equal(await p.locator('#primary-nav [aria-current="page"]').getAttribute('data-nav'),'home');
 assert.equal(await p.locator('#menu .hp-secondary-nav-item.active').count(),0);
 assert.equal(await p.locator('#menu [data-nav][aria-current="page"]').count(),0);
 assert.equal(await p.locator('#menu .menu-item.active').count(),1);
 const call=p.locator('#feed .wps-cli-call-row').last();await call.waitFor({state:'visible',timeout:45000});
 assert.match(await call.innerText(),/调用WPS原生能力.*导出图片/);
 await call.click();assert.equal(await p.locator('#canvas-panel').isVisible(),true);
 await setSecondaryCreationNav(p,false);assert.equal(await p.locator('#primary-nav [data-nav="ppt"]').getAttribute('aria-current'),'page');
 await setSecondaryCreationNav(p,true);assert.equal(await p.locator('#menu .hp-secondary-nav-item.active').count(),0);
 assert.equal(await p.locator('#menu [data-nav][aria-current="page"]').count(),0);
 assert.equal(await p.locator('#menu .menu-item.active').count(),1);
 assert.equal(await p.locator('#menu [data-session-id]').count(),count+1);
 await p.locator('#feed .doc-card').last().waitFor({state:'visible',timeout:60000});
 assert.equal(await p.locator('#home-input').inputValue(),'');
 const history=p.locator('#menu [data-session-id]').first();assert.match(await history.innerText(),/生成PPT/);
 await p.locator('#feed .doc-card').last().click();assert.equal(await p.locator('#canvas-panel').isVisible(),true);
});


test('original rail geometry stays vertically fixed in both widths and mode exit keeps the draft',async t=>{
 const p=await pageFor(t);
 const positions=()=>p.locator('#primary-nav [data-nav]').evaluateAll(ns=>ns.map(n=>{const r=n.getBoundingClientRect();return {route:n.dataset.nav,y:r.y,h:r.height,icon:n.querySelector('img')?.getAttribute('src')};}));
 const expanded=await positions();assert(expanded.every(n=>n.h===36));
 assert.equal(expanded[1].y-expanded[0].y,38);
 await p.locator('#hp-primary-toggle').hover();await p.locator('#hp-primary-toggle').click();await p.waitForTimeout(230);
 assert.deepEqual(await positions(),expanded,'Collapsing changes width and labels only');
 await p.locator('#home-input').fill('退出时保留这段文字');
 await p.locator('#home-plus').click();await p.locator('[data-tool="upload"]').click();
 await p.locator('#mock-file-list [data-file]').first().click();await p.locator('#mock-file-open').click();
 const attached=await p.locator('#home-attachments').innerText();assert(attached.trim());
 const count=await p.locator('#menu [data-session-id]').count();
 for(const mode of ['image','data']){
  await p.locator('[data-home-mode="'+mode+'"]').click();
  const close=p.locator('#hp-mode-exit');assert.equal(await close.isVisible(),true);
  assert.equal(await close.getAttribute('aria-label'),mode==='image'?'退出创作图片':'退出数据分析');
  const c=await close.boundingBox(),m=await p.locator('.main').boundingBox();assert.equal(c.width,32);assert.equal(c.height,32);assert(c.x>m.x+m.width-80);
  await close.hover();assert.equal(await p.locator('#hp-exit-tip').isVisible(),true);
  await p.mouse.move(600,80);assert.equal(await p.locator('#hp-exit-tip').isVisible(),false);
  await close.click();assert.equal(await p.locator('#home-attachments').innerText(),attached);assert.equal(await p.locator('#view-home').getAttribute('data-mode'),'home');assert.equal(await p.locator('#home-input').inputValue(),'退出时保留这段文字');
  assert.equal(await close.isVisible(),false);assert.equal(await p.locator('#menu [data-session-id]').count(),count);
 }
});

test('PPT website and video libraries render local Figma assets and filter without sending',async t=>{
 const p=await pageFor(t),count=await p.locator('#menu [data-session-id]').count();
 await p.locator('#home-input').fill('所有专区共用草稿');
 await p.locator('[data-nav="ppt"]').click();const ppt=p.locator('[data-gallery="ppt"]');
 assert.equal(await ppt.locator('.hp-creation-card:visible').count(),12);assert.equal(await ppt.locator('.hp-recent-card').count(),3);
 await ppt.locator('button[data-category="商务汇报"]').click();assert.equal(await ppt.locator('.hp-creation-card:visible').count(),4);
 await ppt.locator('button[data-category="我的模板"]').click();assert.equal(await ppt.locator('.hp-creation-card:visible').count(),0);assert.equal(await ppt.locator('.hp-creation-empty').isVisible(),true);
 await p.locator('[data-nav="site"]').click();const site=p.locator('[data-gallery="site"]');
 assert.equal(await site.locator('.hp-creation-card:visible').count(),12);await site.locator('.hp-case-search').fill('咖啡');assert.equal(await site.locator('.hp-creation-card:visible').count(),1);
 await site.locator('.hp-case-search').fill('不会存在的案例');assert.equal(await site.locator('.hp-creation-empty').isVisible(),true);
 await p.locator('[data-nav="video"]').click();const video=p.locator('[data-gallery="video"]');
 assert.equal(await video.locator('.hp-video-type').count(),6);assert.equal(await video.locator('.hp-creation-card:visible').count(),12);
 await video.locator('button[data-category="营销"]').click();assert.equal(await video.locator('.hp-creation-card:visible').count(),4);
 for(const mode of ['ppt','site','video']){
  await p.locator('[data-nav="'+mode+'"]').click();
  assert.equal(await p.locator('#home-input').inputValue(),'所有专区共用草稿');assert.equal(await p.locator('#secondary-sidebar').isVisible(),true);
  await p.locator('[data-gallery="'+mode+'"] img').evaluateAll(ns=>Promise.all(ns.map(i=>i.decode())));
  assert.deepEqual(await p.locator('[data-gallery="'+mode+'"] img').evaluateAll(ns=>ns.filter(n=>!n.complete||!n.naturalWidth||!/assets\/homepage\//.test(n.src)).map(n=>n.src)),[]);
 }
 assert.equal(await p.locator('#menu [data-session-id]').count(),count);
});


test('PPT website and video show exit capsules from either entry and keep draft attachments',async t=>{
 const p=await pageFor(t),count=await p.locator('#menu [data-session-id]').count();
 await p.locator('#home-input').fill('退出三个专区仍保留草稿');
 await p.locator('#home-plus').click();await p.locator('[data-tool="upload"]').click();
 await p.locator('#mock-file-list [data-file]').first().click();await p.locator('#mock-file-open').click();
 const attached=await p.locator('#home-attachments').innerText();assert(attached.trim());
 for(const [mode,label]of [['ppt','制作PPT'],['site','网站开发'],['video','制作视频']]){
  for(const entry of ['[data-home-mode="'+mode+'"]','#primary-nav [data-nav="'+mode+'"]']){
   await p.locator(entry).click();
   assert.equal(await p.locator('#hp-capability').isVisible(),true);
   assert.equal(await p.locator('#hp-capability-text').textContent(),label);
   assert.equal(await p.locator('#hp-mode-exit').isVisible(),false);
   const src=await p.locator('#hp-capability-icon').getAttribute('src');
   assert.equal(src,await p.locator('[data-home-mode="'+mode+'"] img').getAttribute('src'));
   await p.locator('#hp-capability').hover();assert.equal(await p.locator('.hp-capability-exit').isVisible(),true);
   await p.locator('#hp-capability').click();
   assert.equal(await p.locator('#view-home').getAttribute('data-mode'),'home');
   assert.equal(await p.locator('#primary-nav [aria-current="page"]').getAttribute('data-nav'),'home');
   assert.equal(await p.locator('#home-input').inputValue(),'退出三个专区仍保留草稿');
   assert.equal(await p.locator('#home-attachments').innerText(),attached);
   assert.equal(await p.locator('#menu [data-session-id]').count(),count);
  }
 }
});

test('original secondary surface and composer footer remain consistent in every creation mode',async t=>{
 const p=await pageFor(t);
 const sidebar=await p.locator('.hp-workspace').evaluate(n=>{const s=getComputedStyle(n);return {background:s.backgroundColor,corner:s.borderTopLeftRadius};});
 assert.equal(sidebar.background,'rgb(250, 250, 250)');assert.equal(sidebar.corner,'12px');
 assert.notEqual(sidebar.background,await p.locator('.window').evaluate(n=>getComputedStyle(n).backgroundColor));
 await p.locator('#home-input').fill('原稿底部环境栏');
 for(const mode of ['home','ppt','site','video','image','data']){
  if(mode!=='home')await p.locator('[data-home-mode="'+mode+'"]').click();
  const body=await p.locator('#hp-shared-composer .composer').boundingBox(),footer=await p.locator('#hp-shared-composer .hp-environment').boundingBox();
  assert(footer.y>=body.y+body.height+3,'Environment and project row stays below the composer in '+mode);
  assert(footer.y+footer.height<=1080,'Footer stays inside the viewport in '+mode);
  assert.equal(await p.locator('#home-input').inputValue(),'原稿底部环境栏');
  if(mode!=='home')await p.locator('#hp-capability').click();
 }
 await p.locator('#btn-collapse').click();assert.equal(await p.locator('.hp-workspace').evaluate(n=>getComputedStyle(n).borderTopLeftRadius),'12px');
});

test('original Main Section clips both panels and has no straight line across the rounded corner',async t=>{
 const p=await pageFor(t);
 assert.equal(await p.locator('.hp-workspace-content>#secondary-sidebar').count(),1);
 assert.equal(await p.locator('.hp-workspace-content>main.main').count(),1);
 for(const compact of [false,true]){
  if(compact){await p.locator('#hp-primary-toggle').hover();await p.locator('#hp-primary-toggle').click();await p.waitForTimeout(220);}
  const outline=await p.locator('.hp-workspace').evaluate(n=>({radius:getComputedStyle(n).borderTopLeftRadius,clip:getComputedStyle(n.firstElementChild).overflow,stroke:getComputedStyle(n,'::after').borderTopWidth}));
  assert.deepEqual(outline,{radius:'12px',clip:'hidden',stroke:'1px'});
  const sidebar=await p.locator('#secondary-sidebar').evaluate(n=>({border:getComputedStyle(n).borderTopWidth,bg:getComputedStyle(n).backgroundColor}));
  assert.deepEqual(sidebar,{border:'0px',bg:'rgba(0, 0, 0, 0)'});
  assert.equal(await p.locator('.hp-nav-boundary').evaluate(n=>getComputedStyle(n,'::before').content),'none');
 }
});

async function setSecondaryCreationNav(p, enabled) {
 await p.locator('[data-nav="account"]').click();
 const control=p.locator('#creation-tabs-secondary-switch');
 if(await control.isChecked()!==enabled)await p.locator('label[for="creation-tabs-secondary-switch"]').click();
 assert.equal(await control.isChecked(),enabled);
 assert.equal(await control.locator('..').evaluate(n=>n.classList.contains('is-checked')),enabled);
 await p.locator('#key-cancel').click();
}

test('secondary creation navigation defaults on and restores the original layout when disabled',async t=>{
 const p=await pageFor(t,{navLocation:null});
 assert.equal(await p.locator('#primary-nav [data-nav]').count(),9);
 assert.deepEqual(await p.locator('#menu .menu-group.first>button').evaluateAll(ns=>ns.map(n=>n.dataset.menuId||n.dataset.nav)),['new','assistant','ppt','site','video']);
 const positions=()=>p.locator('#primary-nav [data-nav]').evaluateAll(ns=>Object.fromEntries(ns.map(n=>[n.dataset.nav,n.getBoundingClientRect().y])));
 let ys=await positions();assert.equal(ys.extensions-ys.home,38);
 const icons=await p.locator('#menu [data-nav] img').evaluateAll(ns=>ns.map(n=>n.getAttribute('src')));
 assert.deepEqual(icons,['assets/homepage/d9eb0fbaea38bd14.svg','assets/homepage/2d4c9ba03355a384.svg','assets/homepage/b4ae8d7576f4fdd5.svg']);
 const output=path.join(root,'tests/.artifacts/homepage');fs.mkdirSync(output,{recursive:true});
 await p.screenshot({path:path.join(output,'secondary-navigation-on.png')});
 await p.locator('[data-nav="account"]').click();
 const control=p.locator('#creation-tabs-secondary-switch');assert.equal(await control.isChecked(),true);
 await p.locator('#key-mask .kd-modal').screenshot({path:path.join(output,'navigation-settings.png'),animations:'disabled'});
 await control.focus();await p.keyboard.press('Space');assert.equal(await control.isChecked(),false);
 await p.locator('#key-cancel').click();
 assert.equal(await p.locator('#primary-nav [data-nav]').count(),12);assert.equal(await p.locator('#menu [data-nav]').count(),0);
 ys=await positions();assert.equal(ys.ppt-ys.home,38);assert.equal(ys.extensions-ys.video,56);
 for(const mode of ['ppt','site','video'])assert.equal(await p.locator('[data-nav="'+mode+'"]').count(),1);
 await p.reload({waitUntil:'networkidle'});assert.equal(await p.locator('#primary-nav [data-nav="ppt"]').count(),1);
 await setSecondaryCreationNav(p,true);await p.reload({waitUntil:'networkidle'});
 assert.equal(await p.locator('#menu [data-nav="ppt"]').count(),1);assert.equal(await p.locator('#primary-nav [data-nav="ppt"]').count(),0);
 await p.locator('[data-nav="docs"]').click();await setSecondaryCreationNav(p,false);
 assert.equal(await p.locator('#view-docspace').isVisible(),true);assert.equal(await p.locator('#secondary-sidebar').isVisible(),false);assert.equal(await p.locator('#btn-collapse').isVisible(),false);
 assert.equal(await p.locator('.hp-titlebar #ds-tabs').isVisible(),true);
 await p.locator('[data-nav="home"]').click();assert.equal(await p.locator('#secondary-sidebar').isVisible(),true);
});

test('secondary creation tabs and home capsules share pages and preserve the draft across placement changes',async t=>{
 const p=await pageFor(t,{navLocation:null}),count=await p.locator('#menu [data-session-id]').count();
 await p.locator('#home-input').fill('切换导航位置时保留草稿');
 await p.locator('#home-plus').click();await p.locator('[data-tool="upload"]').click();
 await p.locator('#mock-file-list [data-file]').first().click();await p.locator('#mock-file-open').click();
 const attached=await p.locator('#home-attachments').innerText();
 for(const [mode,label]of [['ppt','制作PPT'],['site','网站开发'],['video','制作视频']]){
  for(const entry of ['#menu [data-nav="'+mode+'"]','[data-home-mode="'+mode+'"]']){
   await p.locator(entry).click();
   assert.equal(await p.locator('#view-home').getAttribute('data-mode'),mode);
   assert.equal(await p.locator('#hp-capability-text').textContent(),label);
   assert.equal(await p.locator('#primary-nav [aria-current="page"]').getAttribute('data-nav'),'home');
   assert.equal(await p.locator('#menu [data-nav="'+mode+'"]').getAttribute('aria-current'),'page');
   assert.equal(await p.locator('#menu [data-menu-id="new"]').evaluate(n=>n.classList.contains('active')),false);
   await setSecondaryCreationNav(p,false);
   assert.equal(await p.locator('#view-home').getAttribute('data-mode'),mode);
   assert.equal(await p.locator('#primary-nav [aria-current="page"]').getAttribute('data-nav'),mode);
   await setSecondaryCreationNav(p,true);
   assert.equal(await p.locator('#menu [data-nav="'+mode+'"]').getAttribute('aria-current'),'page');
   assert.equal(await p.locator('#home-input').inputValue(),'切换导航位置时保留草稿');
   assert.equal(await p.locator('#home-attachments').innerText(),attached);
   assert.equal(await p.locator('#menu [data-session-id]').count(),count);
   await p.locator('#hp-capability').click();
   assert.equal(await p.locator('#menu [data-menu-id="new"]').evaluate(n=>n.classList.contains('active')),true);
  }
 }
 await p.locator('#hp-primary-toggle').hover();await p.locator('#hp-primary-toggle').click();await p.waitForTimeout(230);
 await p.locator('#menu [data-nav="ppt"]').hover();assert.equal(await p.locator('.hp-nav-tooltip').isVisible(),false);
 await p.locator('#menu [data-nav="ppt"]').click();assert.equal(await p.locator('#view-home').getAttribute('data-mode'),'ppt');
 assert.equal((await p.locator('#menu [data-nav="ppt"]').boundingBox()).height,36);
});

test('secondary creation pages yield highlighting to the active conversation after sending',async t=>{
 const p=await pageFor(t,{navLocation:null});
 await p.evaluate(()=>localStorage.setItem('lingxi_bailian_key','test-only-intercepted'));
 await p.route('https://dashscope.aliyuncs.com/**',async route=>{
  await new Promise(resolve=>setTimeout(resolve,500));
  await route.fulfill({contentType:'application/json',body:JSON.stringify({choices:[{message:{content:'导航高亮模拟回复'},finish_reason:'stop'}]})});
 });
 const assertConversationSelected=async()=>{
  assert.equal(await p.locator('#menu .hp-secondary-nav-item.active').count(),0);
  assert.equal(await p.locator('#menu [data-nav][aria-current="page"]').count(),0);
  assert.equal(await p.locator('#menu .menu-item.active').count(),1);
  assert.equal(await p.locator('#menu [data-session-id]').first().evaluate(n=>n.classList.contains('active')),true);
 };
 for(const mode of ['ppt','site','video']){
  const before=await p.locator('#menu [data-session-id]').count();
  await p.locator('#menu [data-nav="'+mode+'"]').click();
  assert.equal(await p.locator('#menu [data-nav="'+mode+'"]').getAttribute('aria-current'),'page');
  await p.locator('#home-input').fill('你好');await p.locator('#hp-home-send').click();
  await p.locator('#view-chat').waitFor({state:'visible'});
  assert.equal(await p.locator('#menu [data-session-id]').count(),before+1);
  await assertConversationSelected();
  await p.waitForFunction(()=>!document.querySelector('.mic-btn[data-send="chat"]').disabled&&document.querySelector('#feed').textContent.includes('导航高亮模拟回复'));
  await assertConversationSelected();
  await setSecondaryCreationNav(p,false);
  assert.equal(await p.locator('#primary-nav [data-nav="'+mode+'"]').getAttribute('aria-current'),'page');
  await setSecondaryCreationNav(p,true);await assertConversationSelected();
  await p.locator('#menu [data-nav="'+mode+'"]').click();
  assert.equal(await p.locator('#menu [data-nav="'+mode+'"]').getAttribute('aria-current'),'page');
  await p.locator('#menu [data-session-id]').first().click();await assertConversationSelected();
 }
});
