// Usage: node tests/browser_state.cjs /path/to/compiled-browser-fixture
const {execFileSync}=require('node:child_process');
const {chromium}=require('playwright');
const assert=require('node:assert/strict');
const root='http://127.0.0.1/vane/';
function native(path){
 const packet=execFileSync(process.argv[2],[],{env:{...process.env,FIXTURE_URL:path},timeout:5000});
 const split=packet.indexOf('\r\n\r\n');assert.ok(split>0);
 const [line,...fields]=packet.subarray(0,split).toString().split('\r\n');
 const headers=Object.fromEntries(fields.map(s=>[s.slice(0,s.indexOf(':')).toLowerCase(),s.slice(s.indexOf(':')+1).trim()]));
 const body=packet.subarray(split+4);assert.equal(body.length,Number(headers['content-length']));
 return {status:Number(line.split(' ')[1]),headers,body};
}
async function main(){
 const dashboard=native('/'),docs=native('/docs');
 assert.match(dashboard.headers['content-security-policy'],/wasm-unsafe-eval/);
 assert.equal(docs.headers['content-security-policy'],dashboard.headers['content-security-policy']);
 assert.doesNotMatch(docs.headers['content-security-policy'],/'unsafe-eval'/);
 const browser=await chromium.launch({executablePath:process.env.CHROMIUM_PATH||process.env.CHROMIUM});
 const page=await browser.newPage({locale:'en-US'}),errors=[];
 page.on('pageerror',e=>errors.push(e.message));
 const processRow=(name,pid=41)=>({pid,name,cpu_percent:2,memory:2048,state:'S'});
 let report={host:'Fixture',interval_seconds:60,features:{history:false,docs:true,process_details:true},processes:[processRow('Worker'),processRow('Sibling',42)]};
 let reportStatus=200,detail={pid:41,name:'Worker',parent:123},detailStatus=200;
 const seen=[];
 await page.route('**/*',route=>{
  const request=route.request(),url=request.url();
  if(!url.startsWith(root)||request.method()!=='GET')return route.abort();
  const path=url.slice(root.length);seen.push(path);
  switch(path){
   case '':return route.fulfill(dashboard);
   case 'docs':return route.fulfill(docs);
   case 'api/report':return route.fulfill({status:reportStatus,json:report});
   case 'api/process/41':return route.fulfill({status:detailStatus,json:detail});
   case 'api/process/42':return route.fulfill({json:{pid:42,name:'Sibling',parent:234}});
   case 'api/format-json':return route.fulfill({contentType:'application/json',body:'{"safe":"<i>text only</i>"}'});
   case 'api/format-bin':return route.fulfill({contentType:'application/msgpack+json',body:Buffer.from([0xc1])});
   case 'api/redirect':return route.fulfill({status:302,headers:{location:root+'health'}});
   default:return route.abort();
  }
 });
 // Hold the browser's real response until the original controller is aborted.
 // This models a response already available to the browser before cancellation.
 await page.addInitScript(()=>{
  const fetchResponse=window.fetch.bind(window);
  window.fetch=async (path,options)=>{
   const hold=window.holdNext?.path===path?window.holdNext:null;
   if(hold)window.holdNext=null;
   const response=await fetchResponse(path,options);
   if(!hold)return response;
   window.held={signal:options.signal,response};
   await new Promise(resolve=>{window.held.release=resolve});
   return response;
  };
 });
 const refresh=()=>page.evaluate(()=>dispatchEvent(new PageTransitionEvent('pageshow',{persisted:true})));
 const hold=path=>page.evaluate(path=>{window.held=null;window.holdNext={path}},path);
 const held=()=>page.waitForFunction(()=>!!window.held?.release);
 const release=async()=>{
  assert.equal(await page.evaluate(()=>window.held.signal.aborted),true);
  await page.evaluate(()=>{window.held.release()});
 };
 const live=()=>page.locator('#state',{hasText:'Live'}).waitFor();
 const error=text=>page.locator('#error',{hasText:text}).waitFor();
 const message=text=>page.locator('#message',{hasText:text}).waitFor();
 const select=name=>page.getByRole('button',{name:new RegExp('Details: '+name)});
 try{
  await page.goto(root+'#processes');await live();
  await select('Worker').waitFor();
  assert.match(await page.locator('#view').innerText(),/2\.0\sKiB/);
  assert.match(await page.locator('#view').innerText(),/Sleeping/);

  reportStatus=503;await refresh();await error(/Could not read the report.*Last update:/);
  reportStatus=401;await refresh();await error('Sign in needed');
  const count=seen.filter(x=>x==='api/report').length;
  await refresh();await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(resolve)));
  assert.equal(seen.filter(x=>x==='api/report').length,count);
  reportStatus=429;await page.getByRole('button',{name:'Retry',exact:true}).click();await error('Rate limited');
  reportStatus=200;await page.getByRole('button',{name:'Retry',exact:true}).click();await live();

  reportStatus=401;await hold('api/report');await refresh();await held();
  reportStatus=200;await refresh();await live();await release();
  await page.locator('#heading').focus();
  assert.equal(await page.locator('#error').textContent(),'');
  assert.equal(await page.getByRole('button',{name:'Retry',exact:true}).count(),0);

  detail={pid:41,name:'Unrelated',parent:999};await select('Worker').click();
  await message('The process ended');assert.equal(await page.locator('#extra').textContent(),'');
  await page.getByRole('button',{name:'Close',exact:true}).click();
  await select('Worker').evaluate(el=>{if(el!==document.activeElement)throw Error('drawer lost opener focus')});

  detail={pid:41,name:'Worker',parent:999};await hold('api/process/41');await select('Worker').click();await held();
  report={...report,processes:[processRow('Reused'),processRow('Sibling',42)]};
  await refresh();await message('This process is no longer in the list');await release();
  await message('Showing its last readings');assert.equal(await page.locator('#extra').textContent(),'');
  await page.getByRole('button',{name:'Close',exact:true}).click();
  await page.waitForFunction(()=>!document.querySelector('#panel').open);
  await page.evaluate(()=>{document.querySelector('#filter').focus();getSelection().removeAllRanges()});
  // The row click protects the table briefly; wait for that guard to clear
  // before requesting the next report (the fixture's regular poll is 60 s).
  await page.waitForFunction(()=>!document.querySelector('#view tbody').holding);
  await refresh();await select('Reused').waitFor({timeout:5000});

  detailStatus=429;await hold('api/process/41');await select('Reused').click();await held();
  await page.keyboard.press('Escape');await select('Sibling').click();
  await page.locator('#extra',{hasText:'234'}).waitFor();await release();
  assert.equal(await page.locator('#message').textContent(),'');
  assert.equal(await page.getByRole('button',{name:'Retry',exact:true}).count(),0);

  await page.goto(root+'docs');
  const input=page.getByRole('textbox',{name:'GET path'}),send=page.getByRole('button',{name:'Send GET'}),output=page.getByLabel('Response',{exact:true});
  const submit=async path=>{await input.fill(path);await send.click();await page.waitForFunction(()=>!document.querySelector('form button').disabled)};
  for(const path of ['/not-an-api','/api/../health','/api/a\\b','/api/%2e%2e/%2e%2e/health']){
   const before=seen.length;await submit(path);
   assert.equal(await page.getByRole('status').textContent(),'Use a local API path.');assert.equal(seen.length,before);
  }
  await submit('/api/format-json');assert.equal(await output.textContent(),'{\n  "safe": "<i>text only</i>"\n}');assert.equal(await output.locator('i').count(),0);
  await submit('/api/format-bin');assert.equal(await output.textContent(),'MessagePack · binary data');
  await submit('/api/redirect');assert.equal(await output.textContent(),'');assert.ok(!seen.includes('health'));
  assert.deepEqual(errors,[]);
  console.log('PASS: retry/lock and stale report; mismatched, replaced, and closed PID; focus, units, and restricted docs');
 }finally{await browser.close()}
}
main().catch(e=>{console.error(e);process.exitCode=1});
