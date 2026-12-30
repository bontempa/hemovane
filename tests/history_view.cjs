// Drive the exact shipping WASM export table with raw wire fields, not a JS projection.
const assert=require('node:assert/strict');
const fs=require('node:fs');

module.exports=function run(binary){
 const [POINT,MINUTE,FS,PROJECTED,ACTIVITY,WINDOW]=[0,1,2,3,4,5];
 const input=[],cache=new Map();
 let out=[];
 const view=new WebAssembly.Instance(binary,{env:{
  ...Object.fromEntries(WebAssembly.Module.imports(binary).map(({name})=>[name,()=>{throw Error(`unexpected host call ${name}`)}])),
  history_read:(group,i,field)=>input[group][i]?.[field]??NaN,
  history_emit:(...args)=>out.push(args),
  history_cache:(op,key,value)=>{
   if(op===0)return cache.get(key)??NaN;
   if(op===1){cache.set(key,value);return 0}
   if(op===2)return cache.size;
   if(op===3){cache.delete(cache.keys().next().value);return 0}
   throw Error('unexpected cache opcode');
  }
 }}).exports;
 view.__wasm_call_ctors?.();
 const project=(points,minutes,mounts,span,now,alert=NaN)=>{
  input[POINT]=points;input[MINUTE]=minutes;input[FS]=mounts;out=[];
  view.history_project(points.length,minutes.length,mounts.length,span,now,alert);
  return out;
 };
 const cases={
  'point boundary uses exact seconds; minute boundary rounds down and the current end is inclusive'(){
   assert.deepEqual(project([null,[114,1,9],[115,1,0],[715,1,1],[716,1,2]],[[59],[60],[715],[716]],[],0,715),
    [[PROJECTED,2,0],[PROJECTED,3,0],[MINUTE,1,0],[MINUTE,2,0]]);
   input[PROJECTED]=[[115],[400],[715]];out=[];
   view.history_window(3,1,400,715);
   assert.deepEqual(out,[[WINDOW,1,0],[WINDOW,2,0]]);
   out=[];view.history_window(3,0,400,715);
   assert.deepEqual(out,[[WINDOW,-1,0]]);
  },
  'exact alert excludes nearby rows and empty rows, accepts zero in the last series, and expires on the boundary'(){
   const gpu=[120,1];gpu[12]=0;
   const points=[[119,1,4],[120,1,null],gpu,[121,1,9],[180,1,9]];
   const minutes=[[119],[120],[121],[180]];
   assert.deepEqual(project(points,minutes,[],2,86519,120),[[PROJECTED,2,0],[MINUTE,1,0]]);
   assert.deepEqual(project(points,minutes,[],2,86520,120),[]);
   assert.deepEqual(project(points,minutes,[],2,119,120),[]);
   assert.deepEqual(project(points,minutes,[],2,NaN,120),[]);
   input[ACTIVITY]=[[120,20,30,0,1]];
   assert.equal(view.history_alert(120,86519,1,0,1,1),6);
   assert.equal(view.history_alert(120,86519,1,0,0,1),4);
   assert.equal(view.history_alert(120,86519,1,0,1,0),5);
   assert.equal(view.history_alert(120,86520,1,0,1,1),3);
  },
  'legacy mount maximum excludes repeat/read-only and missing or invalid totals, unlike explicit null or day'(){
   cache.clear();cache.set(600,24);
   assert.deepEqual(project([[595,1,7],[600,0,7],[605,0,8],null],[],[[0,30,70],[1,100,0],[0,7,null],[0,-1,0],[0,80,20]],0,605),
    [[POINT,0,NaN],[POINT,1,24],[POINT,2,80]]);
   assert.deepEqual(project([[600,0,7],[605,1,8]],[],[[0,1,0]],0,605),[[PROJECTED,0,0],[PROJECTED,1,0]]);
   assert.deepEqual(project([[605,0,8]],[],[[0,1,0]],2,605),[[PROJECTED,0,0]]);
   assert.equal(cache.get(605),80);
   assert.deepEqual(project([[605,0,8],[610,0,9]],[],[],1,610),[[POINT,0,80],[POINT,1,NaN]]);
  },
  'legacy cache uses insertion order, preserves updates, and caps entries at 3600'(){
   cache.clear();for(let i=0;i<3600;i++)cache.set(i,i);
   project([[0,0,1]],[],[[0,0,100]],1,0);
   assert.equal(cache.keys().next().value,0);
   assert.deepEqual(project([[0,0,1],[1,0,1],[3600,0,1]],[],[[0,15,85]],1,3600),
    [[POINT,0,NaN],[POINT,1,1],[POINT,2,15]]);
   assert.equal(cache.size,3600);
  },
  'activity selection follows a timestamp as rows shift and clears it when the minute leaves; independent thermal peaks'(){
   input[ACTIVITY]=[[120,-7,0,1,0],[180,null,-3,0,1],[240,-2,null,0,0]];
   out=[];
   assert.equal(view.history_activity(3,180,1),1);
   assert.deepEqual(out,[[ACTIVITY,0,-2],[ACTIVITY,1,0]]);
   input[ACTIVITY].shift();out=[];
   assert.equal(view.history_activity(2,180,1),0);
   assert.equal(view.history_choose(2,0),180);
   out=[];
   assert.equal(view.history_activity(2,120,1),1);
   assert.deepEqual(out,[[ACTIVITY,0,-2],[ACTIVITY,1,-3],[ACTIVITY,2,NaN]]);
   assert.equal(view.history_activity(2,180,2),0);
   assert.equal(view.history_activity(2,180,0),-1);
   assert.equal(view.history_choose(2,-1),NaN);
  },
  'effective span and minute bounds override an adjusted chart and preserve missing clock states'(){
   assert.equal(view.history_span(0,0),2);
   assert.equal(view.history_span(1,NaN),1);
   assert.equal(view.history_bounds(1,1200,60,1,100,120,0),60);
   assert.equal(view.history_bounds(1,1200,60,1,100,120,1),120);
   assert.equal(view.history_bounds(1,1200,NaN,1,100,120,0),100);
   assert.equal(view.history_bounds(0,1200,NaN,0,100,120,0),600);
   assert.equal(view.history_bounds(0,NaN,NaN,0,100,120,1),0);
   assert.equal(view.history_step(NaN),5);
   assert.equal(view.history_step(0),5);
   assert.equal(view.history_step(90),90);
   assert.equal(view.history_tick_format(2,60),0);
   assert.equal(view.history_tick_format(0,599),1);
   assert.equal(view.history_tick_format(0,600),2);
  },
  'activity and toolbar eligibility and pointer/keyboard policies keep the alert graph pinned without brushing'(){
   assert.equal(view.history_enabled(-1),1);
   assert.equal(view.history_enabled(0),0);
   assert.equal(view.history_activity_mode(1,1,1,NaN),1);
   assert.equal(view.history_activity_mode(1,1,4,NaN),0);
   assert.equal(view.history_activity_mode(1,1,0,0),2);
   assert.equal(view.history_toolbar(1,1,0,1,120,0),0);
   assert.equal(view.history_toolbar(1,1,NaN,1,120,0),1);
   assert.equal(view.history_toolbar(1,1,NaN,0,NaN,1),2);
   assert.equal(view.history_toolbar(1,1,NaN,0,120,1),3);
   assert.equal(view.history_toolbar(1,1,NaN,0,120,0),4);
   assert.equal(view.history_inspect(0,0,0,1,0),-1);
   assert.equal(view.history_inspect(4,2,3,0,0),0);
   assert.equal(view.history_inspect(4,2,0,1,NaN),-5);
   assert.equal(view.history_inspect(4,2,1,0,NaN),1);
   assert.equal(view.history_pointer(0,1,0,1,1,1,0,0,0),0);
   assert.equal(view.history_pointer(0,1,NaN,1,1,0,0,0,0),2);
   assert.equal(view.history_pointer(1,1,NaN,1,0,0,0,0,0),0);
   assert.equal(view.history_pointer(1,1,NaN,1,0,1,0,0,0),1);
   assert.equal(view.history_pointer(1,1,NaN,1,0,0,1,1,0),2);
   assert.equal(view.history_pointer(2,1,NaN,1,0,1,0,0,1),0);
   assert.equal(view.history_pointer(2,1,NaN,1,0,1,0,0,0),1);
  }
 };
 for(const [name,test] of Object.entries(cases)){test();console.log('PASS: '+name)}
};
if(require.main===module)module.exports(new WebAssembly.Module(fs.readFileSync(process.argv[2]??process.env.CHART_WASM_PATH)));
