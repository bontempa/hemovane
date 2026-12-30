// Differential fixture: native shells, identical fictional reports, real Chromium.
// Run with node tests/reports_browser.cjs [BASELINE_FIXTURE] CANDIDATE_FIXTURE.
const assert=require('node:assert/strict');
const {execFileSync}=require('node:child_process');
const {gzipSync}=require('node:zlib');
const {chromium}=require('playwright');
const root='http://fixture.test/monitor/';
const report={host:'Fixture',cpu_percent:0,load:'0 1 2',interval_seconds:60,
 features:{history:false,process_details:false},
 memory:{total:4096,available:4096,swap_total:1024,swap_free:512},memory_pressure:'normal',
 core_percent:[0,2,3,null,8,5,6,7],cpu_parts:{user_percent:0,system_percent:null},
 filesystems:[{path:'/missing',total:100,used:100},{path:'/zero',used:0,available:100},{path:'/root',used:90,available:10},{path:'/repeat',used:97,available:3,repeat:true},{path:'/read',used:99,available:1,read_only:true}],
 forecast_days:{'/root':0,'/read':0.5,'/repeat':2.5},
 sensors:[{name:'Missing'},{name:'Warm',celsius:76},{name:'Hot',celsius:80,critical:110}],
 disks:[{name:'nvme0',read:0,write:null},{name:'nvme1',read:32,write:null}],
 network:[{name:'eno1',in:0,out:0},{name:'br10',in:0,out:0,errors_in:0},{name:'br11',in:1024,out:0},
  {name:'veth-missing',out:0},{name:'awdl0',in:0,out:0},{name:'docker0',in:0,out:0}],
 wireless:[{name:'awdl0',dbm:-60}], connections:{listening:0},
 probes:[{name:'Status',level:'failed',millis:0}],watches:[{name:'Worker',level:'fine',count:0}],
 processes:[{name:'Worker 10',pid:10,user:'Admin',cpu_percent:12,memory:null,write:0},
  {name:'Worker 2',pid:2,user:'Admin',cpu_percent:6,memory:100,write:1},{name:'Worker 2',pid:20,user:'Guest',cpu_percent:null,memory:100,write:2},
  {name:'No readings',pid:3,user:'Guest'},...Array.from({length:26},(_,i)=>({name:'Spare '+i,pid:100+i,memory:0,cpu_percent:0}))],
 containers:[{name:'api-10',id:'a10',status:'RUNNING',memory:0,cpu_percent:5,cpu_limit_percent:25},
  {name:'api-2',id:'a2',status:'Failed',cpu_percent:null,image:'runner'},{name:'Unknown status',id:'a3',cpu_percent:0}],
 missing:['processlist.memory','network.errors_in'],
 limits:{temperature:[null,60,70],disk:[0,5,10],folder:[1024,null,2048],load1:[2,5,10],cpu:[20,50,70]},
 alerts:[{level:'careful',subject:'fs./root',value:'90%',began:50},
  {level:'warning',subject:'cpu.core7',value:'90%',began:61},{level:'critical',subject:'temperature.Hot',value:'80 C',began:62},
  {level:'critical',subject:'cpu',value:'99%',began:2,ended:0}], exports:[{name:'Queue',state:'sent',sent:0}]
};
const imports=['group','string','total','number','present','query','compare'].map(n=>'chart_rp_'+n);
function shell(binary){
 const output=execFileSync(binary,[],{env:{...process.env,FIXTURE_URL:'/'},timeout:5000});
 const i=output.indexOf('\r\n\r\n');assert.ok(i>0);
 const [line,...fields]=output.subarray(0,i).toString().split('\r\n');
 const headers=Object.fromEntries(fields.map(h=>[h.slice(0,h.indexOf(':')).toLowerCase(),h.slice(h.indexOf(':')+1).trim()]));
 const body=output.subarray(i+4);assert.equal(body.length,+headers['content-length']);
 const wasm=Buffer.from(body.toString().match(/id="chartModule"[^>]*>([^<]+)</)[1],'base64');
 const packed=WebAssembly.Module.customSections(new WebAssembly.Module(wasm),'hemovane.chart.lz4')[0];
 return {http:{status:+line.split(' ')[1],headers,body},size:{raw:body.length,gzip:gzipSync(body,{level:9}).length,wasm:packed?new DataView(packed).getUint32(0,true):wasm.length,embedded:wasm.length}};
}
async function exercise(browser,http,candidate,width){
 const p=await browser.newPage({locale:'en-US',timezoneId:'UTC',viewport:{width,height:900}}),errors=[];
 p.on('pageerror',e=>errors.push(e.message));
 let state=report;
 await p.addInitScript(()=>{
  window.reportTime=100000;
  Object.defineProperty(performance,'now',{value:()=>window.reportTime});
  window.modelCalls={};
  const Instance=WebAssembly.Instance;
  WebAssembly.Instance=new Proxy(Instance,{construct(target,args){
   const env=args[1]?.env;
   if(env)for(const [key,fn] of Object.entries(env))if(key.startsWith('chart_rp_'))env[key]=(...a)=>{
    window.modelCalls[key]=(window.modelCalls[key]||0)+1;return fn(...a);
   };
   return Reflect.construct(target,args);
  }});
 });
 await p.route('**/*',route=>{
  const url=route.request().url();
  if(url===root)return route.fulfill(http);
  if(url===root+'api/report')return route.fulfill({json:state});
  return route.abort();
 });
 await p.goto(root);
 await p.locator('#state',{hasText:'Live'}).waitFor();
 const shots={};
 const snap=async name=>{shots[name]=await p.locator('#main').evaluate(el=>{
  // Chromium can omit unpainted content-visibility:auto rows from innerText.
  // Sample all report rows, not just those near the viewport on this frame.
  const style=new CSSStyleSheet();
  style.replaceSync('.readings tbody tr{content-visibility:visible}');
  document.adoptedStyleSheets.push(style);
  try{return {
   text:el.innerText, buttons:[...el.querySelectorAll('button:enabled')].filter(n=>n.getClientRects().length).map(x=>x.innerText),
   tables:[...el.querySelectorAll('table')].filter(n=>n.getClientRects().length).map(t=>[...t.rows].filter(n=>n.getClientRects().length).map(r=>[...r.cells].map(x=>x.innerText))),
   tones:[...el.querySelectorAll('[style*="--tone"]')].filter(n=>n.getClientRects().length).map(n=>n.style.getPropertyValue('--tone'))
  };}finally{document.adoptedStyleSheets.pop()}
 });};
 const view=async name=>{await p.evaluate(name=>location.hash=name,name);await p.locator('#heading').getByText(new RegExp(`^${name}$`,'i')).waitFor();};
 const refresh=async at=>{
  const response=p.waitForResponse(root+'api/report');
  await p.evaluate(at=>{window.reportTime=at;dispatchEvent(new PageTransitionEvent('pageshow',{persisted:true}))},at);
  await (await response).finished();
  // Wait until the real report poll has applied the response and queued its next poll.
  await p.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
 };
 await snap('overview');
 assert.match(shots.overview.text,/Highest level: Critical/);
 assert.match(shots.overview.text,/90\.0%/);
 await view('processes');
 await snap('processes');
 assert.doesNotMatch(shots.processes.tables[0][0].join(' '),/Memory/);
 await p.getByRole('button',{name:'Next',exact:true}).click();await snap('secondPage');
 await p.locator('#filter').fill('  ADMIN ');await snap('filtered');
 assert.equal(shots.filtered.tables[0].length,3);
 await p.locator('#filter').fill('worker');
 await p.locator('#group').check();await snap('grouped');
 assert.match(shots.grouped.text,/2 programs/);
 await p.locator('select[name=sort]').evaluate(el=>{el.value='name';el.dispatchEvent(new Event('change'))});
 await snap('numericCollation');
 const program=p.getByRole('button',{name:'Details: Worker 2',exact:true});
 await program.click();assert.equal(await p.locator('#extra button').count(),2);
 await p.locator('#close').click();
 await p.locator('#filter').fill('no result');await snap('noMatch');assert.match(shots.noMatch.text,/No matches/);
 await view('containers');await snap('containers');
 await p.locator('#filter').fill('runner');await snap('containerImage');
 assert.match(shots.containerImage.text,/api-2/);
 await view('storage');await snap('storage');assert.match(shots.storage.text,/Under a day left/);
 await view('hardware');await snap('hardware');
 await view('alerts');
 const limitsSelector='table[aria-label^="Limits in force"]';
 const limits=p.locator(limitsSelector);
 if(width===390){
  // On mobile, put the settings beyond Chromium's offscreen rendering margin.
  await limits.evaluate(table=>{table.closest('.alert-settings').style.marginTop='4000px'});
  await p.waitForFunction(selector=>{
   const row=document.querySelector(selector)?.tBodies[0]?.rows[0];
   return row&&(getComputedStyle(row).contentVisibility!=='auto'||!row.cells[0].checkVisibility({contentVisibilityAuto:true}));
  },limitsSelector);
 }
 await snap('alerts');assert.match(shots.alerts.text,/Off/);
 if(width===390){
  // With normal rendering restored, scrolling to the limits must show Off.
  await limits.locator('td').first().scrollIntoViewIfNeeded();
  await p.waitForFunction(()=>/\bOff\b/.test(document.querySelector('#main').innerText));
 }
 await view('network');
 const quiet=p.locator('summary').filter({hasText:/quiet links?/});
 await quiet.click();await snap('initialQuiet');
 assert.match(shots.initialQuiet.text,/2 quiet links/);
 state={...report,network:report.network.map(n=>n.name==='br10'?{...n,errors_in:1}:n)};
 await refresh(110000);
 await snap('afterNewError');assert.match(shots.afterNewError.text,/1 quiet link/);
 await refresh(110100);
 await refresh(170099);
 await snap('stillActive');assert.match(shots.stillActive.text,/1 quiet link/);
 await refresh(170100);
 await snap('foldsAgain');assert.match(shots.foldsAgain.text,/2 quiet links/);
 assert.deepEqual(errors,[]);
 const calls=await p.evaluate(()=>window.modelCalls);
 assert.equal(!!Object.keys(calls).length,candidate);
 if(candidate)for(const name of imports)assert.ok(calls[name]>0,`${name} unused`);
 await p.close();
 return shots;
}
async function main(){
 const fixtures=process.argv.slice(2);
 assert.ok(fixtures.length===1||fixtures.length===2,'expected [BASELINE_FIXTURE] CANDIDATE_FIXTURE');
 const next=shell(fixtures.pop()),base=fixtures.length?shell(fixtures[0]):null;
 const browser=await chromium.launch({executablePath:process.env.CHROMIUM_PATH||process.env.CHROMIUM});
 try{
  for(const width of [1440,390]){
   const expected=base?await exercise(browser,base.http,false,width):null;
   const actual=await exercise(browser,next.http,true,width);
   if(expected)assert.deepEqual(actual,expected);
   console.log(`PASS ${width}px: ${Object.keys(actual).length} ${base?'differential ':''}report observations`);
  }
  console.log('Payload (bytes):',JSON.stringify({baseline:base?.size,candidate:next.size}));
 }finally{await browser.close()}
}
main().catch(error=>{console.error(error);process.exitCode=1});
