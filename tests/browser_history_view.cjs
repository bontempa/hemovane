// Real Chromium and native dashboard/CSP; fictional history replies to drive rolls.
const assert=require('node:assert/strict');
const {execFileSync}=require('node:child_process');
const {chromium}=require('playwright');

async function main(){
 const packet=execFileSync(process.argv[2],[],{env:{...process.env,FIXTURE_URL:'/'},timeout:5000});
 const split=packet.indexOf('\r\n\r\n');
 const [status,...fields]=packet.subarray(0,split).toString().split('\r\n');
 assert.match(status,/ 200 /);
 const headers=Object.fromEntries(fields.map(line=>{
  const colon=line.indexOf(':');return [line.slice(0,colon).toLowerCase(),line.slice(colon+1).trim()];
 }));
 const body=packet.subarray(split+4);
 assert.equal(Number(headers['content-length']),body.length);
 assert.match(headers['content-security-policy'],/wasm-unsafe-eval/);
 const root='http://127.0.0.1/fixture/',base=1800000000;
 let snapshot=0;
 const browser=await chromium.launch({executablePath:process.env.CHROMIUM_PATH||process.env.CHROMIUM});
 try{
  const page=await browser.newPage({locale:'en-US',timezoneId:'UTC'});
  const errors=[];page.on('pageerror',e=>errors.push(e.message));
  await page.clock.install({time:new Date(base*1000)});
  await page.route('**/*',route=>{
   switch(route.request().url()){
    case root:return route.fulfill({status:200,headers,body});
    case root+'api/report':return route.fulfill({json:{host:'Fixture',cpu_percent:12,interval_seconds:1,features:{history:true},
     filesystems:[{path:'/data',used:75,available:25},{path:'/alias',repeat:true,used:98,available:2},{path:'/media',read_only:true,used:99,available:1}]}});
    case root+'api/history?span=hour':{
     const now=base+snapshot*60;
     const points=[{at:now-60,cpu_percent:15},{at:now,cpu_percent:12},null];
     if(snapshot===2)points[1].storage_percent=null;
     const activity=[{at:now-60,with_jobs_c:41,checks:2,watches:0},
      {at:now,without_jobs_c:0,write:{at:now,pid:23,name:'FixtureWriter'+snapshot,bytes_per_second:4096}}];
     return route.fulfill({headers:{date:new Date(now*1000).toUTCString()},json:{points,activity}});
    }
    default:return route.abort();
   }
  });
  await page.goto(root);
  await page.locator('#activity summary').click();
  await page.locator('#writePeak',{hasText:'FixtureWriter0'}).waitFor();
  const disk=page.getByRole('slider',{name:/^Fullest disk history/});
  assert.match(await disk.getAttribute('aria-valuetext'),/75\.0%$/);
  assert.match(await page.locator('#comparison').innerText(),/41.*Without: 0/);
  // Explicitly pin latest without giving the slider focus, which would pause history.
  await page.locator('#minute').dispatchEvent('input');
  snapshot=1;
  let response=page.waitForResponse(root+'api/history?span=hour');
  await page.clock.runFor(1200);await response;
  await page.locator('#jobCounts',{hasText:'checks: 2'}).waitFor();
  assert.equal(await page.locator('#minute').inputValue(),'0');
  assert.match(await disk.getAttribute('aria-valuetext'),/75\.0%$/);
  snapshot=2;
  response=page.waitForResponse(root+'api/history?span=hour');
  await page.clock.runFor(1200);await response;
  await page.locator('#writePeak',{hasText:'FixtureWriter2'}).waitFor();
  assert.equal(await page.locator('#minute').inputValue(),'1');
  await page.getByRole('img',{name:/^Fullest disk history: No readings/}).waitFor();
  assert.deepEqual(errors,[]);
  console.log('PASS: native dashboard in Chromium carries a chosen timestamp through a roll, then clears it; compares zero thermal peaks and does not backfill modern storage');
 }finally{await browser.close()}
}
main().catch(e=>{console.error(e);process.exitCode=1});
