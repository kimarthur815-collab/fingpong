// 새 능력 검증: node tests/ability2.test.mjs
import { Game } from '../js/game.js';
import { landing, ABIL } from '../js/ability.js';
import { quat, v3, TABLE } from '../js/physics.js';

let fails = 0;
const check = (n, ok, info = '') => { console.log(`${ok ? 'PASS' : 'FAIL'}  ${n}  ${info}`); if (!ok) fails++; };
const f = (x) => x.toFixed(2);
const HL = TABLE.L / 2;
const padP = [0, TABLE.H + 0.2, HL + 0.25];
const fakeHuman = (p = padP, v = [0, 0, -2]) => ({ paddle: { p: p.slice(), q: quat.fromAxisAngle([0, 1, 0], Math.PI), v, w: [0, 0, 0] }, right: [1, 0, 0], resetToss() {}, detectToss() { return null; }, ballInHand() { return null; } });
const swing = [0, 4, -3];
function setup(off, opts = {}) {
  const h = fakeHuman(opts.padP, opts.padV || swing);
  if (opts.joints) h.joints = opts.joints;
  const g = new Game({ mode: 'local', humans: [h, fakeHuman([3, 0.5, -3])], planner: async () => null, help: 'off', ability: true });
  g.state = 'play';
  const m = g.match;
  m.phase = 'rally'; m.toHit = 0; m.lastHitter = 1; m.bounced = true;
  g.world.setBall([off, padP[1] - 0.075 + 0.276, padP[2] - 1.125], [0, 0.3, 4.5], [0, 0, 0]);
  g.world.live = true;
  return g;
}
const give = (g, i, id) => { g.ab.owned[i].push({ id, cd: 0 }); g.abArm(i, id); };
// 친 뒤 상대 코트에 튈 때까지(또는 n프레임) 돌림. 공 기록을 돌려줌
function run(g, n = 120, { reach = false, until } = {}) {
  const ev = [], track = [];
  let spin0 = null;
  g.onEvent = (e) => ev.push(e);
  const h = g.humans[0];
  for (let k = 0; k < n; k++) {
    if (reach && h.reachOff) h.paddle.p = v3.add(padP, h.reachOff);
    g.update(k * 16, 0.016);
    track.push({ p: g.world.ball.p.slice(), v: g.world.ball.v.slice(), hit: ev.some((e) => e.type === 'hit') });
    if (track[track.length - 1].hit && spin0 === null) spin0 = v3.len(g.world.ball.w);
    if (until && until(ev, g)) break;
  }
  return { ev, track, spin0 };
}
const bounceOpp = (ev) => ev.some((e) => e.type === 'bounce' && e.p[2] < 0);
check('능력 20개', Object.keys(ABIL).length === 20);
// 나비 공: 회전 없음, 좌우로 흔들리고, 상대 코트에 떨어짐
{
  const g0 = setup(0); const r0 = run(g0, 120, { until: bounceOpp });
  const g = setup(0); give(g, 0, 'knuckle'); const r = run(g, 120, { until: bounceOpp });
  const after = r.track.filter((x) => x.hit);
  const xs = after.map((x) => x.p[0]), dev = Math.max(...xs) - Math.min(...xs);
  const xs0 = r0.track.filter((x) => x.hit).map((x) => x.p[0]), dev0 = Math.max(...xs0) - Math.min(...xs0);
  check('나비 공: 회전 없음', after.length && r.spin0 < 1, `회전 ${f(r.spin0)}`);
  check('나비 공: 좌우로 흔들림', dev > dev0 + 0.06, `좌우 폭 ${f(dev0)} → ${f(dev)}m`);
  check('나비 공: 상대 코트에 떨어짐', bounceOpp(r.ev));
}
// 메테오: 더 높이 뜨고, 상대 코트에 떨어짐
{
  const g0 = setup(0); const r0 = run(g0, 150, { until: bounceOpp });
  const g = setup(0); give(g, 0, 'meteor'); const r = run(g, 150, { until: bounceOpp });
  const top = (tr) => Math.max(...tr.filter((x) => x.hit).map((x) => x.p[1]));
  check('메테오: 더 높이 뜸', top(r.track) > top(r0.track) + 0.25, `최고 높이 ${f(top(r0.track))} → ${f(top(r.track))}m`);
  check('메테오: 상대 코트에 떨어짐', bounceOpp(r.ev));
  const last = r.track[r.track.length - 2];
  check('메테오: 거의 수직으로 내리꽂힘', Math.abs(last.v[1]) > Math.hypot(last.v[0], last.v[2]) * 1.2, `아래 ${f(last.v[1])}, 수평 ${f(Math.hypot(last.v[0], last.v[2]))}`);
}
// 멈칫 공: 네트를 넘으면 0.25초쯤 멈춤
{
  const g = setup(0); give(g, 0, 'hitch'); const r = run(g, 150, { until: bounceOpp });
  let still = 0;
  for (let k = 1; k < r.track.length; k++) if (r.track[k].hit && v3.len(v3.sub(r.track[k].p, r.track[k - 1].p)) < 1e-6) still++;
  check('멈칫 공: 공중에서 멈춤', still * 0.016 > 0.2 && still * 0.016 < 0.35, `${(still * 16).toFixed(0)}ms`);
  check('멈칫 공: 다시 날아가 상대 코트에', bounceOpp(r.ev));
}
// 꺾이는 바운드: 상대 코트에 튄 뒤 옆으로 꺾임
{
  const g = setup(0); give(g, 0, 'kick'); const r = run(g, 150, { until: (ev) => ev.some((e) => e.type === 'fx' && e.id === 'kickTurn') });
  const k = r.track.length - 1;
  const ang = (v) => (Math.atan2(v[0], v[2]) * 180) / Math.PI;
  const turn = Math.abs(((ang(r.track[k].v) - ang(r.track[k - 1].v) + 540) % 360) - 180);
  check('꺾이는 바운드: 옆으로 약 40° 꺾임', turn > 30 && turn < 50, `${turn.toFixed(0)}°`);
}
// 거울 라켓 (상대가 켬): 떨어지는 곳 좌우가 반대
{
  const opts = { padV: [1.6, 4, -3] };
  const g0 = setup(0, opts); run(g0, 80, { until: (ev) => ev.some((e) => e.type === 'hit') });
  const l0 = landing(g0.world.ball);
  const g = setup(0, opts); give(g, 1, 'mirror'); run(g, 80, { until: (ev) => ev.some((e) => e.type === 'hit') });
  const l = landing(g.world.ball);
  check('거울 라켓: 좌우 반대로', l0 && l && Math.sign(l0.p[0]) !== Math.sign(l.p[0]) && Math.abs(l.p[0] + l0.p[0]) < 0.08, l0 && l ? `x ${f(l0.p[0])} → ${f(l.p[0])}` : '안 떨어짐');
  check('거울 라켓: 쓰고 나면 쿨타임', g.ab.armed[1] === null && g.ab.owned[1][0].cd === 3);
}
// 만세 필살기: 두 팔을 안 들면 그대로, 들면 충전 → 빠르게
{
  const J = (up) => ({ head: [0, 1.6, HL + 0.5], lWr: [-0.3, up ? 1.8 : 1.0, HL + 0.5], rWr: [0.3, up ? 1.8 : 1.0, HL + 0.5] });
  const g0 = setup(0, { joints: J(false) }); const e0 = run(g0, 80, { until: (ev) => ev.some((e) => e.type === 'hit') }).ev.find((e) => e.type === 'hit');
  const gn = setup(0, { joints: J(false) }); give(gn, 0, 'banzai'); const en = run(gn, 80, { until: (ev) => ev.some((e) => e.type === 'hit') }).ev.find((e) => e.type === 'hit');
  check('만세: 충전 안 되면 그대로, 계속 켜져 있음', en && Math.abs(en.speed - e0.speed) < 0.3 && gn.ab.armed[0] === 'banzai', `${f(en.speed)} m/s`);
  const g = setup(0, { joints: J(true) }); give(g, 0, 'banzai');
  const r = run(g, 80, { until: (ev) => ev.some((e) => e.type === 'hit') });
  const e1 = r.ev.find((e) => e.type === 'hit');
  check('만세: 두 팔 들면 충전', r.ev.some((e) => e.type === 'fx' && e.id === 'charge'));
  check('만세: 충전되면 빠르게 (판정 없으면 GREAT로 1.5배)', e1 && e1.speed > e0.speed * 1.3, `${f(e0.speed)} → ${e1 && f(e1.speed)} m/s`);
}
// 몸으로 받기: 라켓에서 먼 공이 몸통에 맞으면 넘어감
{
  const body = { head: [0.45, 1.5, HL + 0.33], shMid: [0.45, 1.25, HL + 0.33], hip: [0.45, 0.62, HL + 0.33], lSh: [0.3, 1.25, HL + 0.33], rSh: [0.6, 1.25, HL + 0.33], lEl: [0.3, 1.0, HL + 0.33], rEl: [0.6, 1.0, HL + 0.33], lWr: [0.3, 0.8, HL + 0.33] };
  const g0 = setup(0.45, { joints: body }); const r0 = run(g0, 80);
  check('(실험 확인) 몸으로 받기 없으면 놓침', !r0.ev.some((e) => e.type === 'hit'));
  const g = setup(0.45, { joints: body }); give(g, 0, 'body'); const r = run(g, 80, { until: (ev) => ev.some((e) => e.type === 'hit') });
  const l = landing(g.world.ball);
  check('몸으로 받기: 몸에 맞고 넘어감', r.ev.some((e) => e.type === 'fx' && e.id === 'body') && l && l.side === -1, l ? `z ${f(l.p[2])}` : '안 떨어짐');
}
// 분신술: 70cm 옆으로 오는 공도 침
{
  const g0 = setup(0.7); const r0 = run(g0, 80, { reach: true });
  check('(실험 확인) 분신 없으면 70cm 옆 공은 놓침', !r0.ev.some((e) => e.type === 'hit'));
  const g = setup(0.7); give(g, 0, 'twins'); const r = run(g, 80, { reach: true });
  check('분신술: 70cm 옆 공도 침', r.ev.some((e) => e.type === 'hit'));
}
// 집중·판정 조이기: 판정 폭
{
  const g = setup(0); give(g, 0, 'focus');
  check('집중: 판정 폭 2배', g._judgeScale(0) === 2);
  give(g, 1, 'squeeze');
  check('판정 조이기: 상대 판정 폭이 줄어듦', Math.abs(g._judgeScale(0) - 2 * 15 / 35) < 1e-9);
  const g2 = setup(0); give(g2, 1, 'fog');
  check('안개: 켜면 상대 화면에', g2.ab.fog[1] === true);
  g2._abEndRally();
  check('안개: 랠리가 끝나면 꺼짐', g2.ab.fog[1] === false && g2.ab.owned[1][0].cd === 3);
}
// 되감기: 점수를 잃으면 1.5초 전으로, 한 번만
{
  const g = setup(0.6); give(g, 0, 'rewind');
  const ev = [];
  g.onEvent = (e) => ev.push(e);
  let t = 0;
  for (let k = 0; k < 400 && !ev.some((e) => e.type === 'fx' && e.id === 'rewind'); k++) { t = k * 16; g.update(t, 0.016); }
  check('되감기: 잃은 점수가 없던 일이 됨', ev.some((e) => e.type === 'fx' && e.id === 'rewind') && g.match.score[1] === 0 && g.state === 'play', `점수 ${g.match.score}, ${g.state}`);
  check('되감기: 한 번 쓰면 끝', g.ab.armed[0] === null && g.ab.owned[0][0].cd >= 90);
  for (let k = 0; k < 400 && g.state === 'play'; k++) { t += 16; g.update(t, 0.016); }
  check('되감기 뒤 또 놓치면 점수를 잃음', g.match.score[1] === 1, `점수 ${g.match.score}`);
}
// 연출: 분신 공은 컷인 동안 시간이 거의 멈췄다가 돌아옴, 온라인은 시간 그대로
{
  const g = setup(0); give(g, 0, 'clone');
  const ev = [];
  g.onEvent = (e) => ev.push(e);
  let k = 0;
  for (; k < 80 && !g.cine; k++) g.update(k * 16, 0.016);
  const slow = g.cine && g.effSpeed < 0.2;
  check('분신 공: 컷인 동안 시간이 거의 멈춤', slow && ev.some((e) => e.type === 'cine' && e.kind === 'clone'), g.cine ? `빠르기 ${g.effSpeed.toFixed(2)}` : '컷인 없음');
  for (let n = 0; n < 60; n++, k++) g.update(k * 16, 0.016);
  check('컷인이 끝나면 원래 빠르기', !g.cine && Math.abs(g.effSpeed - g.speed) < 1e-9);
  const g2 = setup(0); g2.cine = { kind: 'clone', t: 0.3, dur: 0.8, scale: 0.12 };
  Object.defineProperty(g2, 'online', { get: () => true });
  check('온라인은 컷인 중에도 시간 그대로', g2.cineScale === 1);
  const g3 = setup(0); g3.cine = { kind: 'fire', t: 0.1, dur: 0.7, scale: 0.15, stop: 0.2 };
  check('불꽃 스매시: 처음 0.2초는 완전히 멈춤 (히트스톱)', g3.cineScale === 0);
}
console.log(fails ? `${fails}개 실패` : '모두 통과');
process.exit(fails ? 1 : 0);
