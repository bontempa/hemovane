// Exercise the new presentation ABI through the native dashboard. Compare its
// DOM with the immediate predecessor on identical fictional reports.
const assert=require('node:assert/strict');
const {execFileSync}=require('node:child_process');
const {chromium}=require('playwright');
const url='http://fixture.test/vane/';
const opts={locale:'en-US',timezoneId:'UTC'};
const fields={host:'Fixture é',features:{history:false,process_details:false},interval_seconds:60};
const report={...fields,uptime_seconds:90061,thermal_state:'nominal',app_memory:2048,
 memory:{total:1024**3,available:1024**2,swap_total:0},alerts:[],
 disks:[{name:'fast',read:0,read_wait:999,write_wait:1500}],drives:[{name:'ssd',healthy:false,hours:0}],
 network:[{name:'lan',in:0,out:0,up:false,speed:1500000000}],
 processes:[{name:'<b>Worker 10</b>',pid:1,state:'I',cpu_seconds:61.5,threads:1,read:0},
  {name:'<b>Worker 10</b>',pid:2,state:'D',cpu_seconds:3601,threads:2},
  {name:'Worker 2',pid:3,state:'Z',threads:3,cpu_seconds:59.5}]};
function shell(binary){
 const raw=execFileSync(binary,[],{env:{...process.env,FIXTURE_URL:'/'},timeout:5000});
 const sep=raw.indexOf('\r\n\r\n');assert.ok(sep>0);
 const [line,...head]=raw.subarray(0,sep).toString().split('\r\n');assert.match(line,/ 200 /);
 const headers=Object.fromEntries(head.map(h=>[h.slice(0,h.indexOf(':')).toLowerCase(),h.slice(h.indexOf(':')+1).trim()]));
 const body=raw.subarray(sep+4);assert.equal(body.length,+headers['content-length']);assert.ok(body.length<120000);
 return {status:200,headers,body};
}
async function inspect(browser,http,width,locale){
 const page=await browser.newPage({...opts,locale,viewport:{width,height:900}}),errors=[];
 page.on('pageerror',e=>errors.push(e.message));
 await page.addInitScript(()=>{
  const Original=WebAssembly.Instance;
  window.reportCalls={};
  WebAssembly.Instance=new Proxy(Original,{construct(target,args){
   const instance=Reflect.construct(target,args);
   if(typeof instance.exports.report_schema!=='function')return instance;
   return {exports:Object.fromEntries(Object.entries(instance.exports).map(([key,value])=>[key,
    key.startsWith('report_')?(...args)=>{window.reportCalls[key]=(window.reportCalls[key]||0)+1;return value(...args)}:value]))};
  }});
 });
 let input={features:fields.features};
 await page.route('**/*',route=>route.request().url()===url?route.fulfill(http):
  route.request().url()===url+'api/report'?route.fulfill({json:input}):route.abort());
 const text=()=>page.locator('#view').innerText();
 const visibleTabs=()=>page.locator('#tabs a:visible').evaluateAll(nodes=>nodes.map(x=>x.hash));
 const waitReport=()=>page.locator('#state',{hasText:'Live'}).waitFor();
 const view=async tab=>{await page.evaluate(tab=>location.hash=tab,tab);await page.locator('#heading').getByText(tab,{exact:false}).waitFor();};
 try{
  await page.goto(url);await waitReport();
  const empty=await text(),tabs=await visibleTabs();
  assert.match(empty,/No readings/);assert.deepEqual(tabs,['#overview']);
  input=report;await page.reload();await waitReport();
  const overview=await text();assert.match(overview,/Up 1d 1h/);
  await view('processes');
  await page.locator('#view th button').filter({hasText:/^Program$/}).click();
  const processes=(await page.locator('#view tbody tr:visible').allTextContents()).join('\n');
  assert.match(processes,/<b>Worker 10<\/b>/);assert.match(processes,/Waiting/);
  assert.match(processes,/1m 1.5s/);assert.match(processes,/1h 0m/);
  assert.equal(await page.locator('td b').count(),0);
  await page.locator('#group').check();
  const grouped=[await page.locator('#total').innerText(),...(await page.locator('#view tbody tr:visible').allTextContents())];
  assert.equal(grouped[0],'2 programs');assert.equal(grouped.length,3);assert.match(grouped.join('\n'),/1h 1m/);
  await view('storage');const storage=await text();assert.match(storage,/999\s+µs/);assert.match(storage,/Failing/);
  await view('network');
  if(width<980)await page.getByRole('button',{name:'Show link details'}).click();
  const network=await text();assert.match(network,/Gb\/s/);
  await view('hardware');const hardware=await text();assert.match(hardware,/nominal/);assert.match(hardware,/KiB/);
  await view('alerts');const alerts=await text();
  assert.deepEqual(errors,[]);
  return {view:{empty,tabs,overview,processes,grouped,storage,network,hardware,alerts},calls:await page.evaluate(()=>window.reportCalls)};
 }finally{await page.close()}
}
(async()=>{
 assert.equal(process.argv.length,4,'BASELINE_FIXTURE CANDIDATE_FIXTURE');
 const baseline=shell(process.argv[2]),candidate=shell(process.argv[3]);
 const browser=await chromium.launch({executablePath:process.env.CHROMIUM});
 try{
  for(const [width,locale] of [[1440,'en-US'],[390,'fr-FR']]){
   const before=await inspect(browser,baseline,width,locale),after=await inspect(browser,candidate,width,locale);
   assert.deepEqual(after.view,before.view);
   assert.deepEqual(before.calls,{});
   assert.deepEqual(Object.keys(after.calls).sort(),['report_available','report_config','report_copy','report_rule','report_schema','report_sort','report_status','report_value','report_view','report_vital_percent','report_vitals']);
   assert.ok(Object.values(after.calls).every(n=>n>0));
   console.log(`PASS ${width}px ${locale}: empty nav, report schemas, grouped/sorted processes, scaled readings, literal names and Darwin-shaped hardware`);
  }
 }finally{await browser.close()}
})().catch(error=>{console.error(error);process.exitCode=1});
