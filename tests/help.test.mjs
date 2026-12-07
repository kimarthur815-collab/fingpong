// 도움 설정 검증: node tests/help.test.mjs
import { Game, HELP } from '../js/game.js';
import { quat, TABLE } from '../js/physics.js';

let fails = 0;
const check = (n, ok, info = '') => { console.log(`${ok ? 'PASS' : 'FAIL'}  ${n}  ${info}`); if (!ok) fails++; };
const HL = TABLE.L / 2;
// 1P 라켓을 탁구대 끝 뒤에 세워 두고, 바운드한 공이 라켓 가운데에서 off(m)만큼 옆으로 지나가게 보냄
function run(help, off) {
  const padP = [0, TABLE.H + 0.2, HL + 0.25];
  const padQ = quat.fromAxisAngle([0, 1, 0], Math.PI); // 면이 -z(상대 쪽)
  const human = { paddle: { p: padP, q: padQ, v: [0, 0, 0], w: [0, 0, 0] }, resetToss() {}, detectToss() { return null; }, ballInHand() { return null; } };
  const g = new Game({ mode: 'local', humans: [human, { ...human, paddle: { ...human.paddle, p: [3, 0.5, -3] } }], planner: async () => null, help });
  g.state = 'play';
  const m = g.match;
  m.phase = 'rally'; m.toHit = 0; m.lastHitter = 1; m.bounced = true;
  // 라켓 면을 0.25초 뒤에 지나가도록 + 옆으로 off
  const v = [0, 0.3, 4.5];
  g.world.setBall([off, padP[1] - 0.3 * 0.25 + 0.5 * 9.81 * 0.0625 * 0.9, padP[2] - 4.5 * 0.25], v, [0, 0, 0]);
  g.world.live = true;
  let hit = false;
  g.onEvent = (e) => { if (e.type === 'hit') hit = true; };
  for (let k = 0; k < 40 && !hit; k++) g.update(k * 16, 0.016);
  return hit;
}
check('도움 끔: 가운데로 오는 공은 맞음 (실험 확인)', run('off', 0));
check('도움 끔: 15cm 옆 공은 안 맞음', !run('off', 0.15));
check('도움 강: 15cm 옆 공도 맞음', run('strong', 0.15));
check('도움 강: 30cm 옆 공은 안 맞음', !run('strong', 0.3));
check('도움 약: 9cm 옆 공 맞음', run('weak', 0.09));
check('게임 속도', HELP.strong.speed === 0.8 && HELP.weak.speed === 0.9 && HELP.off.speed === 1, '');
// 공 쪽으로 라켓 보정: 카메라 없으면 크게, 있으면 살짝
for (const [noCam, off, swingK = 0] of [[true, 0.4], [false, 0.17], [false, 0.37, 1]]) {
  // 진짜처럼: 보정값(reachOff)만큼 라켓이 옮겨져 있음
  const base = [0, TABLE.H + 0.2, HL + 0.25], q = quat.fromAxisAngle([0, 1, 0], Math.PI);
  const human = { noCam, swingK, autoRoot: [0, 0, HL + 0.65], get paddle() { const o = this.reachOff || [0, 0, 0]; return { p: [base[0] + o[0], base[1] + o[1], base[2] + o[2]], q, v: [0, 0, 0], w: [0, 0, 0] }; }, resetToss() {}, detectToss() { return null; }, ballInHand() { return null; } };
  const other = { paddle: { p: [3, 0.5, -3], q, v: [0, 0, 0], w: [0, 0, 0] }, resetToss() {}, detectToss() { return null; }, ballInHand() { return null; } };
  const g = new Game({ mode: 'local', humans: [human, other], planner: async () => null, help: 'off' });
  g.state = 'play';
  const m = g.match; m.phase = 'rally'; m.toHit = 0; m.lastHitter = 1; m.bounced = true;
  g.world.setBall([off, TABLE.H + 0.3, HL - 1.0], [0, 1.2, 4.5], [0, 0, 0]);
  g.world.live = true; g.world.g = 0;
  let maxOff = 0, hit = false;
  g.onEvent = (e) => { if (e.type === 'hit' && e.who === 0) hit = true; };
  for (let k = 0; k < 22; k++) { g.update(k * 16, 0.016); maxOff = Math.max(maxOff, human.reachOff ? human.reachOff[0] : 0); if (process.env.DBG) console.log(k, g.world.ball.p.map((x) => x.toFixed(2)).join(','), human.paddle.p.map((x) => x.toFixed(2)).join(','), hit); }
  check(`라켓 보정 (${noCam ? '카메라 없이' : swingK ? '카메라, 휘두르는 중' : '카메라'}): ${Math.round(off * 100)}cm 옆 공을 맞힘`, hit && maxOff < (noCam ? 0.36 : swingK ? 0.31 : 0.11), `라켓이 공 쪽으로 ${maxOff.toFixed(2)}m`);
}
console.log(fails ? `${fails}개 실패` : '모두 통과');
process.exit(fails ? 1 : 0);
