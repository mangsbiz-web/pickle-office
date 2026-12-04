export const HISTORY_MS = 72 * 60 * 60 * 1000;
export const ARCHIVE_PAGE = 40;
const PUSH = "-0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ_abcdefghijklmnopqrstuvwxyz";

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
  if (typeof key === "string" && /^[-0-9A-Z_a-z]{20}$/.test(key)) {
    return [...key.slice(0,8)].reduce((out,c)=>out*64+PUSH.indexOf(c),0);
  }
  return Number.isFinite(ts) ? ts : null;
}
