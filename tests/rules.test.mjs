// 규칙 단위 테스트: node tests/rules.test.mjs
import { Match } from '../js/rules.js';
import { TABLE } from '../js/physics.js';
let fails = 0;
const check = (n, ok, info = '') => { console.log(`${ok ? 'PASS' : 'FAIL'}  ${n} ${info}`); if (!ok) fails++; };
const tbl = (side) => ({ type: 'table', side, top: true, p: [0, TABLE.H, side * 0.8] });
const pad = (i) => ({ type: 'paddle', id: 'p' + i, p: [0, 1, 0], vin: [0, 0, 0], win: [0, 0, 0] });
// 서브 교대: 0,0 → 0번, 2점마다 바뀜, 10:10 이후 1점마다
{
  const m = new Match({ firstServer: 0 });
  const seq = [];
  const give = (w) => { m.resetRally(); m.phase = 'rally'; m.applyPoint(w, 't'); };
  for (let i = 0; i < 20; i++) { seq.push(m.server); give(i % 2); }
  check('2점마다 서브 교대', seq.join('') === '00110011001100110011', seq.join(''));
  check('10:10', m.score.join(':') === '10:10');
  const s1 = m.server; give(0); const s2 = m.server; give(1); const s3 = m.server;
  check('듀스부터 1점마다 교대', s1 !== s2 && s2 !== s3, `${s1}${s2}${s3}`);
  give(0); give(0);
  check('2점 차로 끝남', m.over && m.winner === 0, m.score.join(':'));
}
// 정상 서브 → 랠리 → 두 번 바운드
{
  const m = new Match({ firstServer: 0 });
  m.toss();
  m.onEvent(pad(0));
  m.onEvent(tbl(1));
  const r = m.onEvent(tbl(-1));
  check('정상 서브 후 랠리', m.phase === 'rally' && !r);
  const r2 = m.onEvent(tbl(-1));
  check('리시버 코트 두 번 바운드 → 서버 득점', r2 && r2.point === 0, r2 && r2.reason);
}
// 서브가 바로 상대 코트에 → 실점
{
  const m = new Match({ firstServer: 0 });
  m.toss(); m.onEvent(pad(0));
  const r = m.onEvent(tbl(-1));
  check('서브가 내 코트를 안 거침 → 리시버 득점', r && r.point === 1, r && r.reason);
}
// 네트 맞고 들어간 서브 → 렛
{
  const m = new Match({ firstServer: 1 });
  m.toss(); m.onEvent(pad(1)); m.onEvent(tbl(-1)); m.onEvent({ type: 'net' });
  const r = m.onEvent(tbl(1));
  check('렛', r && r.let && m.score.join(':') === '0:0');
}
// 랠리: 친 공이 상대 코트 안 닿고 바닥 → 아웃
{
  const m = new Match({ firstServer: 0 });
  m.toss(); m.onEvent(pad(0)); m.onEvent(tbl(1)); m.onEvent(tbl(-1));
  m.onEvent(pad(1));
  const r = m.onEvent({ type: 'floor', p: [0, 0, 3] });
  check('아웃 → 상대 득점', r && r.point === 0, r && r.reason);
}
// 랠리: 같은 사람이 두 번 침
{
  const m = new Match({ firstServer: 0 });
  m.toss(); m.onEvent(pad(0)); m.onEvent(tbl(1)); m.onEvent(tbl(-1));
  m.onEvent(pad(1));
  const r = m.onEvent(pad(1));
  check('두 번 침', r && r.point === 0, r && r.reason);
}
console.log(fails ? `${fails}개 실패` : '모두 통과');
process.exit(fails ? 1 : 0);
