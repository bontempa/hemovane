// Independent tests of the compiled client's numerical boundary.
const assert=require('node:assert/strict');
const fs=require('node:fs');
const binary=new WebAssembly.Module(fs.readFileSync(process.argv[2]??process.env.CHART_WASM_PATH));
const chart=['chart_at','chart_change','chart_command','chart_value'];
const reports=['compare','group','number','present','query','string','total'].map(name=>'chart_rp_'+name);
const names=[...chart,...reports,'history_cache','history_emit','history_read'].sort();
assert.deepEqual(WebAssembly.Module.imports(binary).map(x=>[x.module,x.name,x.kind]).sort(),names.map(n=>['env',n,'function']));
const expectedExports={
 chart:'alert_bucket alert_state brush controls cursor duration hit in_window index plot position window',
 chart_rp:'alert alert_row any cap capacity column filter forecast fullness groups limit link mount order page quiet ratio running severity sum tone',
 history:'activity activity_mode alert bounds choose enabled inspect pointer project span step tick_format toolbar window',
 vs:'age_unit bytes_unit clock delay drawer_exited drawer_fetch drawer_reply frozen history_action history_fallback history_frozen insight insight_reply live lock pause peer poll report_effect retry_in shortcut span speed_unit state_name tab wait_unit'
};
const exportsByName=new Map(WebAssembly.Module.exports(binary).map(x=>[x.name,x.kind]));
assert.equal(exportsByName.get('memory'),'memory'); // chart_rp_string reads C strings from this memory.
const appExport=/^(chart_|history_|vs_)/;
assert.deepEqual([...exportsByName.keys()].filter(n=>appExport.test(n)).sort(),
 Object.entries(expectedExports).flatMap(([prefix,items])=>items.split(' ').map(n=>`${prefix}_${n}`)).sort());
const reportExports=['available','config','copy','rule','schema','sort','status','value','view','vital_percent','vitals'];
assert.deepEqual([...exportsByName.keys()].filter(n=>/^report_/.test(n)).sort(),reportExports.map(n=>'report_'+n).sort());
for(const [name,kind] of exportsByName)if(appExport.test(name))assert.equal(kind,'function',name);
let rows=[], commands=[], changes=[], atCalls=0, valueCalls=0;
const e=new WebAssembly.Instance(binary,{env:{
...Object.fromEntries(reports.map(n=>[n,()=>{throw new Error(`chart called report import ${n}`)}])),
chart_at:i=>{atCalls++;return rows[i][0]}, chart_value:(i,s)=>{valueCalls++;return rows[i][s+1]??NaN},
chart_command:(...args)=>commands.push(args), chart_change:(...args)=>changes.push(args),
history_read:()=>{throw Error('unexpected history read')}, history_emit:()=>{throw Error('unexpected history emit')},
history_cache:()=>{throw Error('unexpected history cache access')}
}}).exports;
e.__wasm_call_ctors?.();
const cstr=p=>{const bytes=new Uint8Array(e.memory.buffer);let end=p;while(bytes[end])end++;return new TextDecoder().decode(bytes.subarray(p,end))};
const tests={
'report composition copy and vital percent are Blood-owned'(){
 const copy=cstr(e.report_copy()).split('|');
 assert.equal(copy.length,177);
 assert.equal(copy[6],'PID {0}');assert.equal(copy[171],'fine');assert.equal(copy[176],'{0} → {1}');
 assert.equal(cstr(e.report_config()).split('~').length,16);
 assert.equal(e.report_view(3,2,0,0,0),32);assert.equal(e.report_view(3,1,0,0,0),33);
 assert.equal(e.report_view(4,3,0,0,0),37);assert.equal(e.report_view(10,1,0,0,0),55);
 assert.equal(e.report_view(10,0,0,0,0),0);assert.equal(e.report_view(13,1,0,0,0),68);
 assert.equal(e.report_view(17,0,0,0,0),0);assert.equal(e.report_view(17,1,0,0,0),1);
 assert.equal(e.report_view(45,1,0,0,0),112);assert.equal(e.report_view(45,2,0,0,0),113);
 assert.equal(e.report_view(54,2,0,0,1),1);assert.equal(e.report_view(54,1,1,0,0),2);
 assert.ok(Math.abs(e.report_vital_percent(3,80,110)-72.72727272727273)<1e-6);
 assert.equal(e.report_vital_percent(0,12.5,110),12.5);
 assert.ok(Math.abs(e.report_vital_percent(3,80,0)-80)<1e-9);
},
'report, state and history entry points coexist with chart exports'(){
  assert.equal(e.chart_rp_fullness(3,1),75);
  assert.equal(e.chart_rp_page(8,26,25),1);
  assert.equal(e.vs_poll(0,0),1);
  assert.equal(e.vs_poll(2,0),0);
  assert.equal(e.chart_duration(1),3600);
  assert.equal(e.history_span(1,0),2);
  assert.equal(e.vs_drawer_reply(1,1,200,1,0),404);
  assert.equal(e.vs_drawer_reply(0,1,429,1,1),0);
 },
 'empty and null-only plots emit no drawing commands'(){
  rows=[];commands=[];
  assert.equal(e.chart_plot(0,0,600,0,5,110,1,100),-1);
  rows=[[0,null],[5,null]];
  assert.equal(e.chart_plot(rows.length,0,600,0,5,110,1,100),-1);
  assert.deepEqual(commands,[]);
 },
 'signed two-part plots share a scale, preserve zero and leave gaps'(){
  rows=[[0,-40,80],[60,0,40],[120,null,0],[180,20,null],[360,60,80]];commands=[];
  assert.equal(e.chart_plot(rows.length,0,600,2,60,110,2,1),80);
  assert.deepEqual(commands.filter(x=>x[0]===0),[
   [0,0,0,98],[0,1,100,66],[0,2,100,0],[0,0,300,50],[0,2,300,300],[0,0,600,18],[0,2,600,600]
  ]);
  assert.deepEqual(commands.filter(x=>x[0]===1),[
   [1,0,0,2],[1,1,100,34],[1,1,200,66],[1,0,600,2]
  ]);
 },
 'decimation keeps extremes, edges, one missing observation, and a missed beat'(){
  rows=[[0,2],[60,10],[120,-10],[180,0],[240,null],[300,5],[480,3]];commands=[];
  assert.equal(e.chart_plot(rows.length,0,600,2,60,2,1,1),10);
  assert.deepEqual(commands.filter(x=>x[1]!==2).map(x=>[x[1],x[2]]),[[0,0],[1,100],[1,200],[1,300],[0,500],[0,800]]);
 },
 'zoom clamps an undersized backward brush and locks controls at the latest edge'(){
  changes=[];
  e.chart_window(0,30,1200,600,1200,0,5,1.0,.99);
  e.chart_window(0,30,1200,1140,1200,1,1,0,0);
  e.chart_window(0,30,1200,1140,1200,1,4,0,0);
  assert.deepEqual(changes,[[1140,60],[1140,60],[600,0]]);
  assert.equal(e.chart_controls(0,30,1200,1140,1200,1,1),6);
  assert.equal(e.chart_controls(0,30,1200,600,1200,0,0),31);
  assert.equal(e.chart_brush(.5,.25,32),1);
  assert.equal(e.chart_brush(.5,.25,31),0);
 },
 'cursor ties prefer the later row; pointer abandons gaps and keyboard clamps'(){
  rows=[[0,0],[60,1],[240,2]];
  assert.equal(e.chart_cursor(3,30,2,60,0,0,240),1);
  assert.equal(e.chart_cursor(3,.5,2,60,1,0,240),-1);
  assert.equal(e.chart_cursor(3,-1,2,60,0,0,240),-1);
  assert.equal(e.chart_cursor(0,0,2,60,0,0,240),-1);
  assert.equal(e.chart_index(3,1,5),0);
  assert.equal(e.chart_index(3,1,6),2);
 },
 'minute limits and exact alert expiry have independent negative cases'(){
  assert.equal(e.chart_in_window(60,115,180,1),1);
  assert.equal(e.chart_in_window(60,115,180,0),0);
  assert.equal(e.chart_alert_bucket(119,0),60);
  for(const t of [NaN,Infinity,60.5,-60,1e12]) assert.equal(e.chart_alert_bucket(t,0),-1);
  assert.equal(e.chart_alert_bucket(61,1),-1);
  assert.equal(e.chart_alert_state(60,86460,1,0,1,1),3);
  assert.equal(e.chart_alert_state(60,86459,1,0,1,1),6);
  assert.equal(e.chart_alert_state(60,NaN,1,1,1,1),2);
  assert.equal(e.chart_alert_state(60,100,0,0,1,1),0);
 },
 'bounded scratch reuses plot geometry for an hour of series and falls back beyond its cap'(){
  rows=[]; for(let i=0;i<3600;i++) rows.push([1800000000+i, i%100, (i*7)%130]);
  commands=[]; atCalls=0; valueCalls=0;
  e.chart_plot(rows.length,rows[0][0],rows[3599][0],1,1,110,2,100);
  assert.ok(valueCalls<=rows.length*2, `value imports ${valueCalls}`);
  assert.ok(atCalls<=rows.length*3, `time imports ${atCalls}`);
  assert.ok(commands.length>0 && commands.filter(x=>x[0]===0&&x[1]===2).length===1);
  rows=[]; for(let i=0;i<5000;i++) rows.push([1800000000+i, i%100]);
  commands=[]; valueCalls=0;
  e.chart_plot(rows.length,rows[0][0],rows[4999][0],1,1,110,1,100);
  assert.ok(valueCalls>rows.length*2 && commands.length>0);
 }
};
for(const [description,test] of Object.entries(tests)){test();console.log('PASS: '+description)}
require('./history_view.cjs')(binary);
