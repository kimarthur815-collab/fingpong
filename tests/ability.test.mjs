// 능력 탁구 검증: node tests/ability.test.mjs
import { Game } from '../js/game.js';
import { landing } from '../js/ability.js';
import { quat, v3, TABLE } from '../js/physics.js';

let fails = 0;
const check = (n, ok, info = '') => { console.log(`${ok ? 'PASS' : 'FAIL'}  ${n}  ${info}`); if (!ok) fails++; };
const f = (x) => x.toFixed(2);
const HL = TABLE.L / 2;
const padP = [0, TABLE.H + 0.2, HL + 0.25];
const fakeHuman = (p = padP, v = [0, 0, -2]) => ({ paddle: { p, q: quat.fromAxisAngle([0, 1, 0], Math.PI), v, w: [0, 0, 0] }, resetToss() {}, detectToss() { return null; }, ballInHand() { return null; } });
function setup(off, opts = {}) {
  const h = fakeHuman(opts.padP, opts.padV);
  const g = new Game({ mode: 'local', humans: [h, fakeHuman([3, 0.5, -3])], planner: async () => null, help: 'off', ability: true });
  g.state = 'play';
  const m = g.match;
  m.phase = 'rally'; m.toHit = 0; m.lastHitter = 1; m.bounced = true;
  g.world.setBall([off, padP[1] - 0.075 + 0.276, padP[2] - 1.125], [0, 0.3, 4.5], [0, 0, 0]);
  g.world.live = true;
  return g;
}
function play(g, n = 60) {
  const ev = [];
  g.onEvent = (e) => ev.push(e);
  for (let k = 0; k < n; k++) { g.update(k * 16, 0.016); if (ev.some((e) => e.type === 'hit')) break; }
  return ev;
}
// 1) 불꽃 스매시: 더 빠르고 상대 코트에 들어감
{
  const swing = { padV: [0, 4, -3] };
  const g0 = setup(0, swing); const e0 = play(g0).find((e) => e.type === 'hit');
  const l0 = landing({ p: g0.world.ball.p, v: g0.world.ball.v, w: g0.world.ball.w });
  check('(실험 확인) 보통 타구가 상대 코트에', l0 && l0.side === -1, l0 ? `z ${f(l0.p[2])}` : '');
  const g1 = setup(0, swing); g1.ab.owned[0].push({ id: 'fire', cd: 0 }); g1.abArm(0, 'fire');
  const e1 = play(g1).find((e) => e.type === 'hit');
  const l = landing({ p: g1.world.ball.p, v: g1.world.ball.v, w: g1.world.ball.w });
  check('불꽃 스매시 빨라짐', e0 && e1 && e1.speed > e0.speed * 1.3, `${e0 && f(e0.speed)} → ${e1 && f(e1.speed)} m/s`);
  check('불꽃 스매시도 상대 코트에', l && l.side === -1 && !l.net, l ? `z ${f(l.p[2])}` : '안 떨어짐');
  check('쓰고 나면 쿨타임', g1.ab.armed[0] === null && g1.ab.owned[0][0].cd === 2);
}
// 2) 방어벽: 30cm 옆으로 빗나간 공을 대신 넘김
{
  const g = setup(0.45); g.ab.owned[0].push({ id: 'wall', cd: 0 }); g.abArm(0, 'wall');
  const ev = play(g, 80);
  const hit = ev.find((e) => e.type === 'hit');
  const l = landing({ p: g.world.ball.p, v: g.world.ball.v, w: g.world.ball.w });
  check('방어벽이 받아넘김', !!hit && g.match.toHit === 1, hit ? `toHit ${g.match.toHit}` : '못 받음');
  check('방어벽 공이 상대 코트에', l && l.side === -1 && !l.net);
  const g2 = setup(0.45); const ev2 = play(g2, 80);
  check('방어벽 없으면 놓침', !ev2.some((e) => e.type === 'hit'));
}
// 3) 시간 느리게: 상대가 치면 0.5배
{
  const g = setup(0); g.ab.owned[1].push({ id: 'slow', cd: 0 }); g.abArm(1, 'slow');
  play(g);
  check('시간 느리게 발동', g.timeScale === 0.5 && g.ab.slowBy === 1, `배속 ${g.timeScale}`);
}
// 4) 거대 라켓: 12cm 옆 공도 맞음, 상대 라켓 작게: 가운데서 5cm만 빗나가도 놓침
{
  const g = setup(0.13); g.ab.owned[0].push({ id: 'giant', cd: 0 }); g.abArm(0, 'giant');
  check('거대 라켓', play(g).some((e) => e.type === 'hit'));
  const g0 = setup(0.13); check('거대 라켓 없으면 놓침', !play(g0).some((e) => e.type === 'hit'));
  const g3 = setup(0.08); check('(실험 확인) 8cm 옆은 보통 맞음', play(g3).some((e) => e.type === 'hit'));
  const g2 = setup(0.08); g2.ab.owned[1].push({ id: 'shrink', cd: 0 }); g2.abArm(1, 'shrink');
  check('상대 라켓 작게', !play(g2).some((e) => e.type === 'hit'));
}
// 5) 3점마다 더 많이 잃은 사람이 카드 고르기
{
  const g = setup(0);
  for (const w of [1, 1, 0]) { g.match.phase = 'rally'; g._result(g.match.applyPoint(w, '테스트')); }
  check('카드 3장 제시', g.ab.pick && g.ab.pick.who === 0 && g.ab.pick.cards.length === 3);
  g.timer = 0; g.update(0, 0.016);
  check('고르는 동안 멈춤', g.state === 'pick');
  check('폰 화면 정보', g.abView(0).pick.length === 3);
  g.abPick(0, g.ab.pick.cards[1]);
  check('고른 능력 갖게 됨', g.ab.owned[0].length === 1 && g.state === 'play', `${g.state}`);
}
console.log(fails ? `${fails}개 실패` : '모두 통과');
process.exit(fails ? 1 : 0);
