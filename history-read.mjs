// Usage: PICKLE_DB=<room DB base> node history-read.mjs room|archive [beforeN]|call FROM [TO]|get N
//   meta/historySchema 가 2 이상이면 고정 색인 계약, 없으면 예전(push 키) 방식으로 읽는다.
import {ARCHIVE_PAGE, HISTORY_MS, historyQuery, messageKeys, messageTime,
        isSchema2, recentQuery, archiveQuery, rowsOf, readNumber} from "./history.mjs";
const [mode, a, b] = process.argv.slice(2);
const base = (process.env.PICKLE_DB || "").replace(/\/$/, "");
if (!base || !["room","archive","call","get"].includes(mode)) {
  console.error("Provide PICKLE_DB and mode: room | archive [beforeN] | call FROM [TO] | get N");
  process.exit(2);
}
async function get(path, query) {
  const r = await fetch(base+path+(query ? "?"+query : ""),{signal:AbortSignal.timeout(15000)});
  if (!r.ok) throw new Error("Pickle read failed: HTTP "+r.status);
  return r.json();
}
const getOne = p => get("/"+p);
try {
  const meta = await get("/meta") || {};
  if (isSchema2(meta)) {
    if (mode === "room") {
      console.log(JSON.stringify(rowsOf(await get("/messages", recentQuery(Date.now())), "recent")));
    } else if (mode === "archive") {
      const before = a === undefined ? null : Number(String(a).replace(/^#/,""));
      if (before !== null && !Number.isSafeInteger(before)) throw Error("Invalid archive cursor");
      const batch = await get("/archiveMessages", archiveQuery(before));
      const rows = rowsOf(batch, "archive").filter(r => before === null || r.n <= before - 1);
      const page = rows.slice(-ARCHIVE_PAGE);
      console.log(JSON.stringify({rows: page, next: rows.length > ARCHIVE_PAGE ? page[0].n : null}));
    } else if (mode === "call" || mode === "get") {
      const from = Number(String(a||"").replace(/^#/,""));
      const to = mode === "get" ? from : Number(String(b===undefined ? a : b).replace(/^#/,""));
      if (!Number.isSafeInteger(from) || !Number.isSafeInteger(to) || from < 1 || to < from || to - from >= 50) throw Error("Invalid or missing call range");
      const rows = [];
      for (let n = from; n <= to; n++) rows.push(await readNumber(getOne, n));
      console.log(JSON.stringify(rows));
    }
  } else {
    const index = messageKeys(await get("/messages", "shallow=true"));
    if (mode === "call" || mode === "get") {
      const from=Number(String(a||"").replace(/^#/,"")),to=mode==="get"?from:Number(String(b===undefined ? a : b).replace(/^#/,""));
      if (!Number.isSafeInteger(from)||!Number.isSafeInteger(to)||from<1||to<from||to-from>=50||to>index.length) throw Error("Invalid or missing call range");
      const selected = await Promise.all(index.slice(from-1,to).map(async(key,i)=>{
        const row=await get("/messages/"+encodeURIComponent(key));
        if(!row)throw Error("Call target disappeared; retry after checking the room");
        return {...row,key,n:from+i,tab:(messageTime(key,row.ts) ?? 0)>Date.now()-HISTORY_MS?"room":"archive"};
      }));
      console.log(JSON.stringify(selected));
    } else {
      if(mode==="archive" && a!==undefined && !/^[-0-9A-Z_a-z]{20}$/.test(String(a))) throw Error("Invalid archive cursor");
      const batch = await get("/messages",historyQuery(mode,Date.now(),mode==="archive"?a:undefined)) || {};
      const refs = messageKeys(batch).filter(k=>!a||mode!=="archive"||k<a);
      const chosen = mode==="archive" ? refs.slice(-ARCHIVE_PAGE) : refs;
      const numbers = new Map(index.map((key,i)=>[key,i+1]));
      const rows=chosen.filter(key=>numbers.has(key)).map(key=>({...batch[key],key,n:numbers.get(key)}));
      console.log(JSON.stringify({rows,next:mode==="archive" && refs.length>ARCHIVE_PAGE ? chosen[0] : null}));
    }
  }
} catch (err) {console.error(err.message);process.exitCode=1;}
