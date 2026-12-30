// Serve the native fixture's actual HTTP headers/body to a real Chromium page.
const {execFileSync}=require('node:child_process');
const {readFileSync}=require('node:fs');
const {join}=require('node:path');
const {chromium}=require('playwright');
const assert=require('node:assert/strict');
const origin='http://127.0.0.1';
const fixture=process.argv[2];
const rawChart=process.argv[3]&&readFileSync(process.argv[3]);
const sharedSource=readFileSync(join(__dirname,'../hemocore/ui.blood'),'utf8');
const rawShared=Buffer.from(sharedSource.match(/atob\('([A-Za-z0-9+/=]+)'\)/)[1],'base64');
function response(path){
 const packet=execFileSync(fixture,[],{env:{...process.env,FIXTURE_URL:path},timeout:5000});
 const split=packet.indexOf('\r\n\r\n');
 assert.ok(split>0);
 const [line,...fields]=packet.subarray(0,split).toString('utf8').split('\r\n');
 const headers=Object.fromEntries(fields.map(h=>[h.slice(0,h.indexOf(':')).toLowerCase(),h.slice(h.indexOf(':')+1).trim()]));
 const body=packet.subarray(split+4);
 assert.equal(Number(headers['content-length']),body.length);
 return {status:Number(line.split(' ')[1]),headers,body};
}
async function main(){
 const paths=new Map(['/', '/docs','/health','/api/report','/api/history?span=hour'].map(p=>[p,response(p)]));
 const csp="default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data:; connect-src 'self'; base-uri 'none'; form-action 'none'";
 for(const path of ['/','/docs'])assert.equal(paths.get(path).headers['content-security-policy'],csp.replace("script-src 'unsafe-inline'","script-src 'unsafe-inline' 'wasm-unsafe-eval'"));
 for(const path of ['/health','/api/report','/api/history?span=hour'])assert.equal(paths.get(path).headers['content-security-policy'],csp);
 const html=paths.get('/').body.toString('utf8');
 const encoded=html.match(/<script id="chartModule" type="application\/octet-stream">([A-Za-z0-9+/=]+)<\/script>/)[1];
 const packed=Buffer.from(encoded,'base64'),name='hemovane.chart.lz4';
 const sections=WebAssembly.Module.customSections(new WebAssembly.Module(packed),name);
 assert.equal(sections.length,1);
 if(rawChart){
  assert.equal(new DataView(sections[0]).getUint32(0,true),rawChart.length);
  assert.ok(packed.length<rawChart.length,'the packed chart must be smaller than the compiled chart');
 }
 const requests=[],errors=[];
 const browser=await chromium.launch({executablePath:process.env.CHROMIUM_PATH||process.env.CHROMIUM});
 const mount=async (context,blockDashboardWasm=false)=>{
  await context.route('**/*',route=>{
   const url=new URL(route.request().url());
   const path=url.pathname.slice('/fixture'.length)+url.search;
   if(url.origin!==origin||!url.pathname.startsWith('/fixture/')||route.request().method()!=='GET'||!paths.has(path))return route.abort();
   requests.push(path);
   const reply=paths.get(path);
   return route.fulfill(blockDashboardWasm&&path==='/' ? {...reply,headers:{...reply.headers,'content-security-policy':csp}} : reply);
  });
 };
 try{
  const page=await browser.newPage({locale:'en-US',timezoneId:'UTC',colorScheme:'light'});
  await page.addInitScript(()=>{
   const Module=WebAssembly.Module;
   WebAssembly.Module=new Proxy(Module,{construct(target,[bytes]){
    const compiled=new target(bytes);
    const names=Module.exports(compiled).map(x=>x.name);
    if(names.includes('chart_duration'))window.__testChartBytes=Array.from(new Uint8Array(bytes));
    if(names.includes('hc_version'))window.__testSharedBytes=Array.from(new Uint8Array(bytes));
    return compiled;
   }});
  });
  page.on('pageerror',e=>errors.push(e.message));
  await mount(page.context());
  await page.clock.setFixedTime(new Date(1800000000000));
  await page.goto(origin+'/fixture/');
  await page.locator('#state',{hasText:'Live'}).waitFor();
  assert.equal(await page.locator('html').getAttribute('data-theme'),'light');
  await page.locator('#theme').click();
  assert.equal(await page.locator('html').getAttribute('data-theme'),'dark');
  if(rawChart)assert.deepEqual(Buffer.from(await page.evaluate(()=>window.__testChartBytes)),rawChart);
  assert.deepEqual(Buffer.from(await page.evaluate(()=>window.__testSharedBytes)),rawShared);
  const graph=page.getByRole('slider',{name:/^CPU history/});
  await graph.press('Home');
  assert.match(await graph.getAttribute('aria-valuetext'),/34\.0%$/);
  await graph.press('End');
  assert.match(await graph.getAttribute('aria-valuetext'),/52\.0%$/);
  assert.equal(await graph.locator('g path').first().getAttribute('d'),'M900 65.4h0M1000 48.1h0');
  await page.locator('#pause').click();
  await page.locator('#chartZoomIn').click();
  await page.locator('#chartWindowReadout',{hasText:'Inspecting'}).waitFor();
  await page.locator('#chartReset').click();
  await page.locator('#chartWindowReadout',{hasText:'Paused at last history update'}).waitFor();
  const processes=page.getByRole('link',{name:'Processes',exact:true});
  await processes.click();
  await page.locator('#tabs a[href="#processes"][aria-current="page"]:visible').waitFor();
  await page.keyboard.press('/');
  await page.locator('#filter:focus').fill('fictional');
  await page.reload();
  await page.locator('#tabs a[href="#processes"][aria-current="page"]:visible').waitFor();
  assert.equal(await page.locator('#filter').inputValue(),'fictional');
  await page.goto(origin+'/fixture/docs');
  assert.deepEqual(Buffer.from(await page.evaluate(()=>window.__testSharedBytes)),rawShared);
  assert.equal(await page.locator('html').getAttribute('data-theme'),'dark');
  assert.equal(await page.getByRole('button',{name:'/api/insight',exact:true}).count(),0);
  assert.equal(await page.locator('#routes code',{hasText:'/api/insight'}).count(),1);
  await page.getByRole('button',{name:'/health',exact:true}).click();
  const input=page.getByRole('textbox',{name:'GET path'});
  assert.equal(await input.inputValue(),'/health');
  await page.getByRole('button',{name:'Send GET',exact:true}).click();
  await page.getByLabel('Response',{exact:true}).filter({hasText:'ok'}).waitFor();
  const sent=requests.length;
  await input.fill('/api/%2e%2e/%2e%2e/health');
  await page.getByRole('button',{name:'Send GET',exact:true}).click();
  await page.getByRole('status').filter({hasText:'Use a local API path.'}).waitFor();
  assert.equal(requests.length,sent);
  assert.deepEqual(errors,[]);
  const invalid=Buffer.from(packed);
  const section=invalid.indexOf(Buffer.from(name));assert.ok(section>0);
  invalid.writeUInt32LE(0,section+name.length);
  const corrupt=Buffer.from(html.replace(encoded,()=>invalid.toString('base64')));
  assert.equal(corrupt.length,paths.get('/').body.length);
  paths.set('/bad-chart',{...paths.get('/'),body:corrupt});
  const corruptContext=await browser.newContext();
  await mount(corruptContext);
  const bad=await corruptContext.newPage();
  const failure=bad.waitForEvent('pageerror');
  await bad.goto(origin+'/fixture/bad-chart');
  assert.match((await failure).message,/Invalid embedded chart size/);
  assert.equal(await bad.getByRole('slider',{name:/^CPU history/}).count(),0);
  const context=await browser.newContext({javaScriptEnabled:false});
  await mount(context);
  const staticPage=await context.newPage();
  await staticPage.goto(origin+'/fixture/docs');
  const example=staticPage.getByRole('button',{name:'/api/5/{name}/history',exact:true});
  assert.equal(await example.getAttribute('data-example'),'/api/5/cpu/history?nb=5&field=total');
  // A header-only pass could mask a stale JS snapshot. Removing just the WASM
  // token must stop the compiled document from exposing the shared API.
  const blocked=await browser.newPage();
  const blockedErrors=[];
  blocked.on('pageerror',e=>blockedErrors.push(e.message));
  await mount(blocked.context(),true);
  await blocked.goto(origin+'/fixture/');
  assert.equal(await blocked.evaluate(()=>typeof window.Hemo),'undefined');
  assert.match(blockedErrors.join('\n'),/WebAssembly.*(?:Content Security Policy|wasm-unsafe-eval)/i);
  console.log('PASS: Chromium shared and chart WASM under native CSP, navigation and saved settings, relative API requests, docs SSR and rejected traversal');
 }finally{await browser.close()}
}
main().catch(e=>{console.error(e);process.exitCode=1});