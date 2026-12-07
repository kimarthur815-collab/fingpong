// 타이밍 판정 검증: node tests/judge.test.mjs
import { SwingTracker, JUDGE, gradeOf, shapeShot } from '../js/judge.js';
import { Game } from '../js/game.js';
import { quat, TABLE, v3 } from '../js/physics.js';

let fails = 0;
const check = (n, ok, info = '') => { console.log(`${ok ? 'PASS' : 'FAIL'}  ${n}  ${info}`); if (!ok) fails++; };
const HL = TABLE.L / 2;

// 휘두르기: 0.16초 동안 빨라졌다 느려짐, 가장 빠른 순간 = 시작 + 0.08초. 폰 샘플 초당 60번
const swing = (tr, t0, until, peakW = 12, dur = 0.16) => {
  for (let t = 0; t <= until + 1e-9; t += 1 / 60) {
    const u = t - t0;
    tr.add(t, u >= 0 && u <= dur ? peakW * Math.sin((Math.PI * u) / dur) : 0.3);
  }
};

// 1) 가장 빠른 순간과 맞은 순간의 차이 → 판정, 일찍(+)/늦게(-)
{
  const peak = 1.0 + 0.08;
  for (const [off, want] of [[0, 'PERFECT'], [30, 'PERFECT'], [55, 'GREAT'], [-55, 'GREAT'], [95, 'GOOD'], [150, 'BAD'], [260, 'MISS']]) {
    const tr = new SwingTracker();
    const tHit = peak + off / 1000;
    swing(tr, 1.0, Math.max(tHit, peak + 0.1)); // 가장 빠른 순간이 지난 뒤 판정 (늦은 경우는 아래에서)
    const j = tr.judge(tHit);
    check(`차이 ${off > 0 ? '+' : ''}${off}ms → ${want}`, j.grade === want && (off === 0 || Math.sign(j.dt) === Math.sign(off)), `${j.grade} ${j.dt && j.dt.toFixed(0)}ms`);
  }
}
// 2) 늦게 휘두름: 맞은 순간엔 아직 빨라지는 중 (그때까지 샘플만 있음) → 배운 시간으로 짐작해서 LATE
{
  const tr = new SwingTracker();
  swing(tr, 0.2, 0.6); swing(tr, 0.2, 0.6); // (같은 시각은 무시됨)
  const tr2 = new SwingTracker();
  // 앞선 휘두르기 두 번으로 '시작 → 가장 빠른 순간' 시간을 배움
  for (const t0 of [0.2, 0.8]) for (let t = t0 - 0.05; t <= t0 + 0.3; t += 1 / 60) { const u = t - t0; tr2.add(t, u >= 0 && u <= 0.16 ? 12 * Math.sin((Math.PI * u) / 0.16) : 0.3); }
  check('시작 → 가장 빠른 순간 시간을 배움', Math.abs(tr2.rise - 0.08) < 0.015, `${(tr2.rise * 1000).toFixed(0)}ms`);
  const t0 = 1.5, tHit = t0 + 0.08 - 0.06; // 가장 빠른 순간보다 60ms 먼저 맞음 = 60ms 늦게 휘두름
  const add = (from, to) => { for (let t = from; t <= to + 1e-9; t += 1 / 60) { const u = t - t0; tr2.add(t, u >= 0 && u <= 0.16 ? 12 * Math.sin((Math.PI * u) / 0.16) : 0.3); } };
  add(1.3, tHit - 0.04); // 맞은 순간엔 폰 값이 40ms 늦게 와 있음
  const j0 = tr2.judge(tHit);
  check('맞은 순간엔 아직 모름 (늦게 휘두르는 중일 수 있음)', !j0.final, `${j0.grade} final=${j0.final}`);
  add(tHit - 0.04 + 1 / 60, tHit + 0.2);
  const j = tr2.judge(tHit);
  check('폰 값이 오면: 늦게 휘두름 60ms → GREAT, LATE', j.final && j.grade === 'GREAT' && j.dt < 0, `${j.grade} ${j.dt && j.dt.toFixed(0)}ms`);
}
// 3) 안 휘두르고 갖다 대기만 → BAD
{
  const tr = new SwingTracker();
  for (let t = 0; t < 1; t += 1 / 60) tr.add(t, 0.5);
  const j = tr.judge(0.9);
  check('안 휘두름 → BAD', j.grade === 'BAD' && j.noSwing, j.grade);
}
check('판정 기준 (보통)', gradeOf(35) === 'PERFECT' && gradeOf(-70) === 'GREAT' && gradeOf(110) === 'GOOD' && gradeOf(-180) === 'BAD' && gradeOf(181) === 'MISS', '');
// 4) 판정별 공: BAD는 약하고 빗나감
{
  const v = [0.5, 1.5, -9];
  const bad = shapeShot(v, 'BAD', () => 1), great = shapeShot(v, 'GREAT');
  check('BAD 공은 약하고 방향이 틀어짐', v3.len(bad) < v3.len(great) * 0.8 && Math.abs(Math.atan2(bad[0], -bad[2]) - Math.atan2(great[0], -great[2])) > 0.1, `속도 ${v3.len(bad).toFixed(1)} vs ${v3.len(great).toFixed(1)}`);
}
// 5) 게임 (몸 따라하기): 라켓에 공이 오게 두고, 휘두르는 때를 바꿔 봄
function play(offMs) {
  const padP = [0, TABLE.H + 0.2, HL + 0.25];
  const padQ = quat.fromAxisAngle([0, 1, 0], Math.PI);
  const tr = new SwingTracker();
  const human = { paddle: { p: padP, q: padQ, v: [0, 0, -2], w: [0, 0, 0] }, swingT: tr, lead: 0, resetToss() {}, detectToss() { return null; }, ballInHand() { return null; } };
  const other = { paddle: { p: [3, 0.5, -3], q: padQ, v: [0, 0, 0], w: [0, 0, 0] }, resetToss() {}, detectToss() { return null; }, ballInHand() { return null; } };
  const g = new Game({ mode: 'local', humans: [human, other], planner: async () => null, help: 'off' });
  g.state = 'play';
  const m = g.match; m.phase = 'rally'; m.toHit = 0; m.lastHitter = 1; m.bounced = true;
  const v = [0, 0.3, 4.5];
  g.world.setBall([0, padP[1] - 0.3 * 0.25 + 0.5 * 9.81 * 0.0625 * 0.9, padP[2] - 4.5 * 0.25], v, [0, 0, 0]);
  g.world.live = true;
  let hit = null, judge = null;
  g.onEvent = (e) => { if (e.type === 'hit' && e.who === 0) hit = e; if (e.type === 'judge') judge = e; };
  // 공은 약 0.25초 뒤 라켓에 닿음 → 그때(+off) 가장 빠르게 휘두름
  const t0 = 0.25 - 0.08 + offMs / 1000 - 0.016;
  // 폰 값은 40ms 늦게 도착
  let fed = -1;
  for (let k = 0; k < 60 && !(hit && judge); k++) {
    const upTo = k * 0.016 - 0.04;
    for (let t = Math.max(fed + 1 / 120, -0.2); t <= upTo; t += 1 / 120) { const u = t - t0; tr.add(t, u >= 0 && u <= 0.16 ? 12 * Math.sin((Math.PI * u) / 0.16) : 0.3); fed = t; }
    g.update(k * 16, 0.016);
  }
  return { hit, judge, ball: g.world.ball };
}
{
  const r = play(0);
  check('제때 휘두르면 맞고 PERFECT/GREAT', r.hit && r.judge && (r.judge.grade === 'PERFECT' || r.judge.grade === 'GREAT'), r.judge ? `${r.judge.grade} ${r.judge.dt && r.judge.dt.toFixed(0)}ms` : '판정 없음');
  const rl = play(80); // 늦게 휘두름 (제때보다 80ms 늦게 → 차이 약 -65ms) → 맞은 뒤 판정
  check('늦게 휘두르면 맞고, 판정은 폰 값이 온 뒤 GREAT·LATE', rl.hit && rl.judge && rl.judge.grade === 'GREAT' && rl.judge.dt < 0, rl.judge ? `${rl.judge.grade} ${rl.judge.dt && rl.judge.dt.toFixed(0)}ms` : `판정 없음 (맞음 ${!!rl.hit})`);
  const r2 = play(-300); // 0.3초 일찍 휘두름
  check('너무 일찍 휘두르면 MISS: 공이 라켓을 지나감', !r2.hit && r2.judge && r2.judge.grade === 'MISS' && r2.ball.p[2] > HL + 0.3, r2.judge ? `${r2.judge.grade}, 공 z ${r2.ball.p[2].toFixed(2)}` : '판정 없음');
}
console.log(fails ? `${fails}개 실패` : '모두 통과');
process.exit(fails ? 1 : 0);
