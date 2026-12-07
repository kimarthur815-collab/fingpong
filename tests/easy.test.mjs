// 간편 조작 검증: node tests/easy.test.mjs
// 폰 기울기(보낼 곳) + 휘두르기만으로 서브·리턴이 되는지, 기울인 쪽으로 가는지
import { Game } from '../js/game.js';
import { HumanPlayer } from '../js/body.js';
import { quat, predict, TABLE } from '../js/physics.js';
import { computeServe, computeReturn } from '../js/ai.js';
import { serveShot, returnShot, shotTarget } from '../js/easy.js';

let fails = 0;
const check = (n, ok, info = '') => { console.log(`${ok ? 'PASS' : 'FAIL'}  ${n}  ${info}`); if (!ok) fails++; };
const HL = TABLE.L / 2;
const D = Math.PI / 180;
function eulerToQuat(a, b, g) {
  const _x = b * D / 2, _y = g * D / 2, _z = a * D / 2;
  const cX = Math.cos(_x), cY = Math.cos(_y), cZ = Math.cos(_z), sX = Math.sin(_x), sY = Math.sin(_y), sZ = Math.sin(_z);
  return [sX * cY * cZ - cX * sY * sZ, cX * sY * cZ + sX * cY * sZ, cX * cY * sZ + sX * sY * cZ, cX * cY * cZ - sX * sY * sZ];
}
const net = { sampleTime: (l, x = l.sample) => x.t };

// 1) 공 궤적: 리턴·서브가 규칙대로 들어가고, 기울인 쪽으로 감
const land = (p, v, w) => predict({ p, v, w }, 3, { dt: 0.004, stopOnFloor: true }).events.filter((e) => e.type === 'table' && e.top);
for (const lat of [-1, 0, 1]) for (const fwd of [-1, 1]) {
  const tg = shotTarget(1, [1, 0, 0], lat, fwd);
  const s = returnShot([0.2, 0.95, HL + 0.2], 1, tg, 8);
  const t = land([0.2, 0.95, HL + 0.2], s.v, s.w)[0];
  check(`리턴 lat${lat} fwd${fwd}`, t && t.side === -1 && Math.abs(t.p[0] - tg[0]) < 0.3 && Math.abs(t.p[2] - tg[1]) < 0.35, t ? `착지 ${t.p[0].toFixed(2)},${t.p[2].toFixed(2)} 목표 ${tg.map((x) => x.toFixed(2))}` : '안 들어감');
  const sp = [-0.3, 1.2, HL + 0.1];
  const v = serveShot(sp, 1, tg);
  const tt = v && land(sp, v, [0, 0, 0]);
  check(`서브 lat${lat} fwd${fwd}`, tt && tt[0].side === 1 && tt[1].side === -1, tt ? `두 번째 바운드 ${tt[1].p[0].toFixed(2)},${tt[1].p[2].toFixed(2)}` : '서브 못 찾음');
}

// 2) 게임: CPU 상대로 휘두르기만 해서 랠리가 됨
const h = new HumanPlayer(0);
h.setNoCam(true); h.setEasy(true);
const q0 = eulerToQuat(0, 90, 0);
const link = { sample: { t: 0, q: q0, w: [0, 0, 0], recv: 0 }, open: true, queue: [], clock: { rtt: 4, samples: [] } };
h.updatePhone(0, link, net); h.calibrate({ q: q0 });
const planner = (k, a) => Promise.resolve(k === 'serve' ? computeServe(a) : computeReturn(a));
const g = new Game({ mode: 'cpu', humans: [h], planner, firstServer: 0, help: 'strong' });
let hits = 0, serves = 0, won = 0, noSwingHit = 0;
const pts = [], grades = {};
g.onEvent = (e) => { if (e.type === 'hit' && e.who === 0) hits++; if (e.type === 'judge' && e.who === 0) grades[e.grade] = (grades[e.grade] || 0) + 1; if (e.type === 'point') { pts.push(e.res.reason); if (e.res.point === 0) won++; } };
// 휘두르기: 0.16초 동안 빨라졌다 느려짐(가장 빠른 순간 = 시작 + 0.08초). 공이 라켓에 올 때 가장 빠르게
const SW = 160, swingW = (t) => (t >= 0 && t <= SW ? 12 * Math.sin((Math.PI * t) / SW) : 0);
let ms = 0, swingAt = -1e9, holdT = null;
for (let k = 0; k < 60 * 60; k++) {
  ms += 16;
  const m = g.match, b = g.world.ball;
  if (m.phase === 'hold' && m.server === 0 && g.state === 'play') { holdT ??= ms + 800; if (ms > holdT && ms - swingAt > 1000) { swingAt = ms; serves++; } } else holdT = null;
  if (g.world.live && m.toHit === 0 && m.bounced && ms - swingAt > 600) {
    const dz = h.paddle.p[2] - b.p[2];
    const tReal = (dz / b.v[2] / g.effSpeed) * 1000; // 라켓까지 남은 실제 시간(ms)
    if (b.v[2] > 0 && dz > 0 && tReal < SW / 2 + 40) swingAt = ms + tReal - SW / 2;
  }
  const smp = { t: ms, q: q0, w: [0, 0, swingW(ms - swingAt)], a: [0, 0, 0], recv: ms };
  link.sample = smp; link.queue.push(smp); h.updatePhone(ms, link, net);
  h.update(ms);
  g.update(ms, 0.016);
  await null;
}
check('휘두르기만으로 랠리', hits >= 15 && !pts.some((r) => /토스|서브/.test(r)), `내 타구 ${hits}번, 서브 ${serves}번, 득점 ${won} / ${pts.length}`);
const good = (grades.PERFECT || 0) + (grades.GREAT || 0), all = Object.values(grades).reduce((a, x) => a + x, 0);
check('공이 올 때 맞춰 휘두르면 대부분 PERFECT·GREAT', all > 0 && good / all >= 0.8, JSON.stringify(grades));

// 3) 안 휘두르면 안 맞음 (라켓에 닿아도)
const h2 = new HumanPlayer(0); h2.setNoCam(true); h2.setEasy(true);
const l2 = { sample: { t: 0, q: q0, w: [0, 0, 0], recv: 0 }, open: true, queue: [], clock: { rtt: 4, samples: [] } };
h2.updatePhone(0, l2, net); h2.calibrate({ q: q0 });
const g2 = new Game({ mode: 'cpu', humans: [h2], planner, firstServer: 1, help: 'strong' });
g2.onEvent = (e) => { if (e.type === 'hit' && e.who === 0) noSwingHit++; };
ms = 0;
for (let k = 0; k < 60 * 15; k++) { ms += 16; l2.sample = { t: ms, q: q0, w: [0, 0, 0], recv: ms }; h2.updatePhone(ms, l2, net); h2.update(ms); g2.update(ms, 0.016); await null; }
check('안 휘두르면 안 침', noSwingHit === 0, `${noSwingHit}번`);
console.log(fails ? `${fails} FAIL` : 'ALL PASS');
process.exit(fails ? 1 : 0);
