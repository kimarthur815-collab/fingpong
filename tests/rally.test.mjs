// CPU 대 CPU 경기를 물리+규칙으로 끝까지 돌려 보기: node tests/rally.test.mjs [게임수]
import { World, makePaddle, setPaddlePose, teleportPaddle, v3 } from '../js/physics.js';
import { Match } from '../js/rules.js';
import { CpuPlayer } from '../js/ai.js';

const games = +(process.argv[2] || 3);
const reasons = {};
const rallyLens = [];
let stuck = 0, totalPoints = 0, lets = 0;
const t0 = Date.now();
for (let g = 0; g < games; g++) {
  const world = new World();
  const pads = [makePaddle('p0'), makePaddle('p1')];
  world.paddles.push(...pads);
  const cpus = [new CpuPlayer(0), new CpuPlayer(1)];
  const match = new Match({ firstServer: g % 2 });
  const dt = 1 / 60;
  let wait = 0.6, hits = 0, simT = 0;
  const startPoint = () => {
    match.resetRally();
    world.live = false;
    hits = 0;
    cpus.forEach((c) => c.ready());
    cpus[match.server].serveStance();
    for (let i = 0; i < 2; i++) teleportPaddle(pads[i], cpus[i].pose.p, cpus[i].pose.q);
    wait = 0.6;
  };
  startPoint();
  while (!match.over) {
    simT += dt;
    if (simT > 60 * 30) { stuck++; break; }
    const srv = cpus[match.server];
    if (match.phase === 'hold') {
      world.setBall(srv.freeHand(), [0, 0, 0]);
      wait -= dt;
      if (wait <= 0) {
        srv.planServeSync(world.t);
        world.setBall(srv.freeHand(), srv.serveToss);
        world.live = true;
        match.toss();
      }
    }
    for (let i = 0; i < 2; i++) {
      const pose = cpus[i].update(world.t + dt, dt);
      setPaddlePose(pads[i], pose.p, pose.q, pose.v, pose.w);
    }
    const events = world.step(dt);
    let res = null;
    for (const e of events) {
      const r = match.onEvent(e);
      if (r && r.hit !== undefined) {
        hits++;
        cpus[r.hit].onHit();
        cpus[1 - r.hit].planReturn(world.ball, world.t);
      }
      if (r && (r.point !== undefined || r.let)) { res = r; break; }
    }
    if (!res) res = match.tick(dt, world.ball);
    if (res) {
      if (res.let) lets++;
      else { reasons[res.reason] = (reasons[res.reason] || 0) + 1; rallyLens.push(hits); totalPoints++; }
      if (match.over) break;
      // 공을 잠깐 굴러가게 두었다가 다음 서브
      for (let k = 0; k < 30; k++) world.step(dt);
      startPoint();
    }
  }
  console.log(`게임 ${g + 1}: ${match.score.join(' : ')}  (승자 ${match.winner + 1}P)`);
}
const avg = rallyLens.reduce((a, b) => a + b, 0) / Math.max(1, rallyLens.length);
console.log(`포인트 ${totalPoints}, 렛 ${lets}, 평균 타구 수 ${avg.toFixed(1)}, 최장 ${Math.max(...rallyLens)}, 멈춤 ${stuck}`);
console.log('실점 사유:', reasons);
console.log(`소요 ${(Date.now() - t0) / 1000}s`);
