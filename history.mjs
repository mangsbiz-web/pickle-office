/* 합동비서실 수다방 이력 계약 — 고정 #번호 · 최근 72시간 · 보관소 (#119·#120 닷 스펙)
 *
 * meta/historySchema 가 없거나 2 미만  → 기존 호환: /messages push 키 순서가 곧 #번호
 * meta/historySchema >= 2              → 고정 색인(msgIndex)만 사용. 읽기 오류를 전체 조회로 우회하지 않음
 *
 * 글     : { n, t, body: 원본 }            (t = 작성시각 ms)
 * 색인   : msgIndex/{n} = { key, bucket, createdAt }
 *          bucket recent → messages,  archive → archiveMessages
 * 최근   : messages          orderBy="t" startAt=now-72h+1
 * 보관소 : archiveMessages   orderBy="n" endAt=이전페이지 최소번호-1 limitToLast=41
 */
export const HISTORY_MS = 72 * 60 * 60 * 1000;
export const ARCHIVE_PAGE = 40;
export const BUCKET_DIR = { recent: "messages", archive: "archiveMessages" };
const PUSH = "-0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ_abcdefghijklmnopqrstuvwxyz";
const KEY_RE = /^[-0-9A-Z_a-z]{20}$/;

/* ---------------- 기존 호환 (schema null) ---------------- */
export function pushBoundary(ms) {
  if (!Number.isSafeInteger(ms) || ms < 0 || ms >= 64**8) throw new RangeError("Invalid cutoff");
  let out = "";
  for(let i=0;i<8;i++) {out = PUSH[ms % 64] + out; ms = Math.floor(ms/64);}
  return out;
}

export function historyQuery(view, now, before) {
  const cutoff = now - HISTORY_MS;
  const range = view === "room"
    ? {startAt: JSON.stringify(pushBoundary(cutoff+1))}
    : {endAt: JSON.stringify(before || pushBoundary(cutoff)+"z".repeat(12)),limitToLast: String(ARCHIVE_PAGE+(before ? 2 : 1))};
  return new URLSearchParams({orderBy: JSON.stringify("$key"),...range}).toString();
}

export function messageKeys(index) {return Object.keys(index || {}).sort();}
export function messageNumberMap(index) {return new Map(messageKeys(index).map((key,i)=>[key,i+1]));}
export function messageTime(key, ts) {
  if (typeof key === "string" && KEY_RE.test(key)) {
    return [...key.slice(0,8)].reduce((out,c)=>out*64+PUSH.indexOf(c),0);
  }
  return Number.isFinite(ts) ? ts : null;
}

/* ---------------- 고정 색인 (schema 2) ---------------- */
export function schemaVersion(meta) {
  const v = Number(meta && meta.historySchema);
  return Number.isFinite(v) && v > 0 ? v : 0;
}
export function isSchema2(meta) {return schemaVersion(meta) >= 2;}

export function recentQuery(now) {
  return new URLSearchParams({orderBy: JSON.stringify("t"), startAt: String(now - HISTORY_MS + 1)}).toString();
}
export function archiveQuery(before) {
  const q = new URLSearchParams({orderBy: JSON.stringify("n"), limitToLast: String(ARCHIVE_PAGE + 1)});
  if (before !== null && before !== undefined) q.set("endAt", String(Number(before) - 1));
  return q.toString();
}

/* {n,t,body} → 화면이 쓰는 평평한 글 */
export function flattenRow(key, row, bucket = "recent") {
  if (!row || typeof row !== "object" || !row.body || typeof row.body !== "object") return null;
  const n = Number(row.n);
  if (!Number.isSafeInteger(n) || n < 1) return null;
  return {...row.body, key, n, t: row.t, tab: bucket};
}

export function rowsOf(batch, bucket = "recent") {
  return Object.entries(batch || {})
    .map(([key, row]) => flattenRow(key, row, bucket))
    .filter(Boolean)
    .sort((a, b) => a.n - b.n);
}

/* readNumber 계약 — #번호 하나를 위치와 무관하게 읽는다.
   get(path) 은 방 기준 단건 읽기 (예: get("msgIndex/12")) */
export async function readNumber(get, n) {
  const want = Number(String(n).replace(/^#\s*/, ""));
  if (!Number.isSafeInteger(want) || want < 1) throw new Error("Invalid #" + n);
  const ref = () => get("msgIndex/" + want);
  const read = async i => {
    if (!i || !Object.hasOwn(BUCKET_DIR, i.bucket) || !KEY_RE.test(String(i.key || ""))) throw new Error("Invalid #" + want);
    const x = await get(BUCKET_DIR[i.bucket] + "/" + i.key);
    return x && Number(x.n) === want && Number(x.t) === Number(i.createdAt) && x.body
      ? {...x.body, n: want, key: i.key, tab: i.bucket, t: x.t} : null;
  };
  const a = await ref();
  if (!a) throw new Error("Missing #" + want);
  const first = await read(a);
  if (first) return first;
  // 이동 중이었을 수 있다 → 색인만 1회 다시 본다
  const b = await ref();
  if (!b || b.key !== a.key || Number(b.createdAt) !== Number(a.createdAt) || b.bucket === a.bucket) throw new Error("Unverified #" + want);
  const second = await read(b);
  if (!second) throw new Error("Missing #" + want);
  return second;
}

/* 새 글 키 — 서버 push 와 같은 형식(8글자 시각 + 12글자 난수) */
export function newMessageKey(now = Date.now()) {
  let out = pushBoundary(now);
  for (let i = 0; i < 12; i++) out += PUSH[Math.floor(Math.random() * PUSH.length)];
  return out;
}

/* meta/nextNum(다음에 발급할 번호) 예약 — PATCH {".sv":{"increment":1}} 응답값 - 1 */
export async function reserveNumber(write) {
  const res = await write("PATCH", "meta", {"nextNum": {".sv": {"increment": 1}}});
  const after = Number(res && res.nextNum);
  if (!Number.isSafeInteger(after) || after < 2) throw new Error("Number reservation failed");
  return after - 1;
}

/* 새 글 쓰기(schema 2): 번호·본문·색인을 한 번의 멀티패스 PATCH 로 기록한다.
   번호를 한 번 예약하고, 실패하면 같은 키·같은 번호·같은 본문으로 그대로 다시 보낸다
   (멀티패스는 원자적이라 재전송이 중복 글을 만들지 않는다). */
export async function postMessage(write, payload, {now = Date.now(), retries = 2} = {}) {
  const n = await reserveNumber(write);
  const key = newMessageKey(now);
  const paths = {
    ["messages/" + key]: {n, t: now, body: {...payload, ts: payload.ts ?? now}},
    ["msgIndex/" + n]: {key, bucket: "recent", createdAt: now},
    ["meta/pending/" + key]: {n, t: now}
  };
  let lastError = null;
  for (let attempt = 0; attempt <= retries; attempt++) {
    try {
      await write("PATCH", "", paths);
      try { await write("DELETE", "meta/pending/" + key); } catch {}
      return {key, n, t: now};
    } catch (err) { lastError = err; }
  }
  throw new Error("Message write failed: " + (lastError && lastError.message));
}
