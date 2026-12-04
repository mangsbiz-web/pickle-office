// 합동비서실 이력 계약 단위 시험 (#119·#120) — node 20+ 에서 `node --test tests/`
// 고정 색인 msgIndex / 최근 72h / 보관소 페이징 / 이동 중 재조회 / 구번호 호환
// (이 환경에는 node 가 없어 2026-12-04 1단계에서는 quickjs 로 같은 계약을 검증했다)
import test from "node:test";
import assert from "node:assert/strict";
import {HISTORY_MS, ARCHIVE_PAGE, recentQuery, archiveQuery, rowsOf, readNumber,
        newMessageKey, postMessage, isSchema2} from "../history.mjs";

const now = 1796589882733;               // 리허설 기준 시각
const cutoff = now - HISTORY_MS;
const msg = (n, t) => ({n, t, body: {name: "마리", text: "#" + n, ts: t}});

test("쿼리 문자열이 계약과 같다", () => {
  assert.equal(recentQuery(now), `orderBy=%22t%22&startAt=${cutoff + 1}`);
  assert.equal(archiveQuery(null), `orderBy=%22n%22&limitToLast=${ARCHIVE_PAGE + 1}`);
  assert.equal(archiveQuery(42), `orderBy=%22n%22&limitToLast=${ARCHIVE_PAGE + 1}&endAt=41`);
});

test("rowsOf 는 {n,t,body} 만 평평하게 펴고 나머지는 버린다", () => {
  const rows = rowsOf({a: msg(1, cutoff + 5), b: {n: 2, t: 1, body: null}}, "recent");
  assert.deepEqual(rows.map(r => [r.n, r.text, r.tab]), [[1, "#1", "recent"]]);
});

test("readNumber: 색인 → 방 단건, 이동이 겹치면 색인 1회 재조회", async () => {
  const n = 7, key = newMessageKey(now), t = cutoff + 1000;
  const data = {["messages/" + key]: msg(n, t)};
  let index = {bucket: "recent", key, createdAt: t};
  let indexReads = 0;
  const get = async p => {
    if (p === "msgIndex/" + n) {
      indexReads += 1;
      if (indexReads === 2) {           // 첫 본문 조회가 실패한 사이 이동이 끝났다
        delete data["messages/" + key];
        data["archiveMessages/" + key] = msg(n, t);
        index = {bucket: "archive", key, createdAt: t};
      }
      return index;
    }
    return data[p] === undefined ? null : data[p];
  };
  const first = await readNumber(get, n);
  assert.equal(first.tab, "recent");
  // 새 읽기: 색인은 recent 로 읽혔지만 본문은 이미 archive 로 옮겨진 상태
  index = {bucket: "recent", key, createdAt: t};
  indexReads = 0;
  delete data["messages/" + key];
  data["archiveMessages/" + key] = msg(n, t);
  const moved = await readNumber(get, n);
  assert.equal(moved.tab, "archive");
  assert.equal(indexReads, 2);
});

test("readNumber: 없는 번호는 전체 조회로 우회하지 않고 실패한다", async () => {
  await assert.rejects(() => readNumber(async () => null, 999), /Missing #999/);
});

test("readNumber: key/createdAt 이 바뀐 색인은 신뢰하지 않는다", async () => {
  let reads = 0;
  const get = async p => {
    if (p === "msgIndex/5") { reads += 1; return reads === 1
      ? {bucket: "recent", key: "-P8AAAAAAAAAAAAAAAAA", createdAt: 1}
      : {bucket: "archive", key: "-P8BBBBBBBBBBBBBBBBB", createdAt: 1}; }
    return null;
  };
  await assert.rejects(() => readNumber(get, 5), /Unverified #5/);
});

test("새 글: nextNum 원자 예약 + 번호·본문·색인 동시 기록", async () => {
  const writes = [];
  const db = {"meta/nextNum": 120};
  const write = async (method, path, body) => {
    writes.push([method, path]);
    if (method === "PATCH" && path === "meta") { db["meta/nextNum"] += 1; return {nextNum: db["meta/nextNum"]}; }
    if (method === "PATCH" && path === "") { Object.assign(db, body); return body; }
    return null;
  };
  const res = await postMessage(write, {name: "마리", text: "안녕"}, {now, retries: 0});
  assert.equal(res.n, 120);
  assert.match(res.key, /^[-0-9A-Z_a-z]{20}$/);
  assert.equal(db["messages/" + res.key].n, 120);
  assert.equal(db["msgIndex/120"].key, res.key);
  assert.equal(writes.at(-1)[0], "DELETE");
});

test("쓰기 실패는 같은 키·같은 번호로만 재시도한다", async () => {
  let patches = 0;
  const bodies = [];
  const write = async (method, path, body) => {
    if (method === "PATCH" && path === "meta") return {nextNum: 121};
    if (method === "PATCH" && path === "") {
      patches += 1;
      bodies.push(JSON.stringify(body));
      if (patches === 1) throw new Error("network");
      return body;
    }
    return null;
  };
  const res = await postMessage(write, {name: "마리", text: "재시도"}, {now, retries: 1});
  assert.equal(res.n, 120);
  assert.equal(patches, 2);
  assert.equal(bodies[0], bodies[1]);
});

test("schema 판정은 2 이상만 고정 색인", () => {
  assert.equal(isSchema2({}), false);
  assert.equal(isSchema2({historySchema: 1}), false);
  assert.equal(isSchema2({historySchema: 2}), true);
});
