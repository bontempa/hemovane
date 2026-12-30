// Run `node tests/trends.js > fixture.html` and open the file offline.
// No external HTTP, host samples, credentials, or browser dependencies.
if (typeof window === 'undefined') {
 const source=file=>require('node:fs').readFileSync(require('node:path').join(__dirname,'..',file),'utf8');
 const page=source('page.blood'),ui=source('hemocore/ui.blood');
 const part=(file,name)=>file.split('const '+name+': str = r##"')[1].split('"##')[0];
 const html=part(page,'PAGE_HEAD')+part(ui,'STYLE')+part(ui,'SCRIPT')+part(page,'VIEW_SETTINGS')+part(page,'PAGE');
 if(process.argv.includes('--page')){process.stdout.write(html);return}
 const script=require('node:fs').readFileSync(__filename,'utf8');
 const fixture=script.slice(script.indexOf('const sample='+'{'),script.lastIndexOf('}'));
 const run=`window.addEventListener('load',async()=>{
  const result=document.createElement('p');document.body.prepend(result);
  try{show(sample);historyData(samples,180);testTrends();result.textContent='PASS'}
  catch(error){result.textContent='FAIL: '+error.message;throw error}
 });`;
 process.stdout.write(html.replace('<script>',()=>'<script>'+fixture+run+'</script><script>'));
 process.exitCode=0;
} else {
const sample={cpu_percent:20,alerts:[],host:'Demo',memory:{total:2048,available:1000},
 sensors:[{name:'Core',celsius:65}],filesystems:[{path:'/data',total:100,used:70,available:30}],
 anomalies:['Temperature above baseline'],forecast_days:{'/data':2.5},features:{history:true},
 processes:[{pid:1,name:'Worker',cpu_percent:50,write:512}]};
const samples={points:[{at:120,cpu_percent:23},{at:180,cpu_percent:38}],activity:[
 {at:120,cpu:{at:120,pid:2,name:'<img onerror=x>',percent:120},checks:1,watches:0,with_jobs_c:62},
 {at:180,write:{at:181,pid:1,name:'Writer',bytes_per_second:512},checks:0,watches:0,without_jobs_c:51}]};
window.fetch=async path=>({ok:true,headers:{get:()=>new Date(180000).toUTCString()},json:async()=>path.includes('report')?sample:samples});
window.testTrends=()=>{
 const assert=(ok,msg)=>{if(!ok)throw Error(msg)};
 const el=id=>document.getElementById(id);
 const details=el('activity').querySelector('details');details.open=true;
 assert(document.body.innerText.includes('2.5 days left'),'forecast');
 assert(document.body.innerText.includes('Temperature above baseline'),'anomaly');
 assert(el('writePeak').innerText.includes('Writer'),'latest writer');
 el('minute').value=0;el('minute').dispatchEvent(new Event('input'));
 assert(el('cpuPeak').innerText.includes('<img')&&!el('cpuPeak').children.length,'text only');
 assert(el('heatPeak').innerText.includes('62')&&el('jobCounts').innerText.includes('checks: 1'),'job overlap');
 el('latest').click();assert(el('minute').value==='1','follow latest');
 assert(document.documentElement.scrollWidth<=innerWidth,'overflow');
 return true;
};
}
