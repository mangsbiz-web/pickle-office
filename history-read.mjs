// Usage: PICKLE_DB=<room DB base> node history-read.mjs room|archive|call [from] [to]
import {ARCHIVE_PAGE, HISTORY_MS, historyQuery, messageKeys, messageTime} from "./history.mjs";
const [mode, a, b] = process.argv.slice(2);
const base = (process.env.PICKLE_DB || "").replace(/\/$/,"");
if (!base || !["room","archive","call"].includes(mode)) {
  console.error("Provide PICKLE_DB and mode: room | archive [beforeKey] | call FROM [TO]");
  process.exit(2);
}
async function get(path, query) {
  const r = await fetch(base+path+(query ? "?"+query : ""),{signal:AbortSignal.timeout(15000)});
  if (!r.ok) throw new Error("Pickle read failed: HTTP "+r.status);
  return r.json();
}
try {
  const index = messageKeys(await get("/messages.json","shallow=true"));
  if (mode === "call") {
    const from=Number(String(a||"").replace(/^#/,"")),to=b===undefined ? from : Number(String(b).replace(/^#/,""));
    if (!Number.isSafeInteger(from)||!Number.isSafeInteger(to)||from<1||to<from||to-from>=50||to>index.length) throw Error("Invalid or missing call range");
    const selected = await Promise.all(index.slice(from-1,to).map(async(key,i)=>{
      const row=await get("/messages/"+encodeURIComponent(key)+".json");
      if(!row)throw Error("Call target disappeared; retry after checking the room");
      return {...row,key,n:from+i,tab:(messageTime(key,row.ts) ?? 0)>Date.now()-HISTORY_MS?"room":"archive"};
    }));
    console.log(JSON.stringify(selected));
  } else {
    if(mode==="archive" && a!==undefined && !/^[-0-9A-Z_a-z]{20}$/.test(a)) throw Error("Invalid archive cursor");
    const batch = await get("/messages.json",historyQuery(mode,Date.now(),a)) || {};
    const refs = messageKeys(batch).filter(k=>!a||mode!=="archive"||k<a);
    const chosen = mode==="archive" ? refs.slice(-ARCHIVE_PAGE) : refs;
    const numbers = new Map(index.map((key,i)=>[key,i+1]));
    const rows=chosen.filter(key=>numbers.has(key)).map(key=>({...batch[key],key,n:numbers.get(key)}));
    console.log(JSON.stringify({rows,next:mode==="archive" && refs.length>ARCHIVE_PAGE ? chosen[0] : null}));
  }
} catch (err) {console.error(err.message);process.exitCode=1;}
