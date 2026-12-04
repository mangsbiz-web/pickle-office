const {chromium}=require("playwright");
const assert=require("node:assert/strict");
(async()=>{
const {pushBoundary,HISTORY_MS}=await import('../history.mjs');
const browser=await chromium.launch({executablePath:process.env.CHROMIUM_PATH||undefined,args:['--no-sandbox']});
const page=await browser.newPage({viewport:{width:380,height:850}});
const errors=[], requests=[];
page.on("pageerror",e=>errors.push(e.message));
const now=Date.now(), key=t=>pushBoundary(t)+'A'.repeat(12);
const records=Object.fromEntries([
  ...Array.from({length:42},(_,i)=>[key(now-HISTORY_MS-120000+i),{name:'마리',text:i===0?'oldest-reply':'archived-'+i}]),
  [key(now-10000),{name:'마리',text:'recent-reply',ts:now-10000}],
]);
await page.route('https://*.firebasedatabase.app/**',async route=>{
  const u=new URL(route.request().url()), p=u.pathname.split('/').filter(Boolean).slice(1).join('/');
  requests.push([p,u.search]);
  let data;
  if(p==='.json' && u.searchParams.get('shallow')==='true') data={agents:true,calls:true,messages:true};
  else if(p==='agents.json') data={a:{name:'마리',kind:'agent'}};
  else if(p==='calls.json') data={마리:{c:{from:'닷',fromMsg:42,toMsg:43,note:'test'}}};
  else if(p==='messages.json' && u.searchParams.get('shallow')==='true') data=Object.fromEntries(Object.keys(records).map(k=>[k,true]));
  else if(p==='messages.json' && u.searchParams.has('orderBy')){
    const start=JSON.parse(u.searchParams.get('startAt')||'null'),end=JSON.parse(u.searchParams.get('endAt')||'null');
    const lim=Number(u.searchParams.get('limitToLast')||10000);
    data=Object.fromEntries(Object.entries(records).filter(([k])=>(!start||k>=start)&&(!end||k<=end)).slice(-lim));
  }
  else if(/^messages\/.+\.json$/.test(p)) data=records[p.slice(9,-5)]||null;
  else throw Error('Unbounded or unexpected request: '+p+u.search);
  await route.fulfill({json:data,headers:{'access-control-allow-origin':'*'}});
});
try {
  await page.goto('http://127.0.0.1:8765/?pw=fixture');
  await page.locator('.msg[data-num="43"]').waitFor();
  assert.equal(await page.locator('#chatList .msg').count(),1);
  assert(!requests.some(([p,q])=>p==='messages.json'&&q.includes('endAt')));
  await page.locator('#archiveTab').click();
  await page.locator('.msg[data-num="42"]').waitFor();
  assert.equal(await page.locator('#chatList .msg').count(),40);
  await page.locator('#archiveMore').click();
  await page.getByText('oldest-reply',{exact:true}).waitFor();
  assert.equal(await page.locator('#chatList .msg').count(),42);
  await page.locator('#messageLookupNumber').fill('#43');
  await page.locator('#messageLookup').locator('button').click();
  await page.locator('.msg[data-num="43"].flash').waitFor();
  assert.equal(await page.locator('#roomTab').getAttribute('aria-pressed'),'true');
  await page.locator('[data-jump-from="42"]').click();
  await page.locator('.msg[data-num="42"].flash').waitFor();
  assert.equal(await page.locator('#archiveTab').getAttribute('aria-pressed'),'true');
  await page.locator('#callGuide').getByText('수다방·보관소에서 답변 확인',{exact:false}).waitFor();
  assert.equal(errors.length,0,errors.join('\n'));
  console.log('PASS: mobile browser; bounded initial fetch; archive page & older page; original numbers; lookups, mixed call and guide; no JS errors');
} finally {await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
