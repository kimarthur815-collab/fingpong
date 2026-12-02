// 물리엔진 검증: node tests/physics.test.mjs
import {
  World, TABLE, BALL_R, predict, makePaddle, setPaddlePose, teleportPaddle, quat, v3,
} from '../js/physics.js';

let fails = 0;
const check = (name, ok, info) => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}  ${info}`);
  if (!ok) fails++;
};
const H = TABLE.H;
const rps = (w) => v3.len(w) / (2 * Math.PI);

// 1) ITTF 규정: 30cm에서 떨어뜨리면 약 23cm 튀어야 함
{
  const r = predict({ p: [0, H + 0.30 + BALL_R, 0.5], v: [0, 0, 0], w: [0, 0, 0] }, 1.2, { dt: 0.0005 });
  const bounce = r.events.find((e) => e.type === 'table');
  let apex = 0;
  for (const s of r.samples) if (bounce && s.t > bounce.t + 0.01) apex = Math.max(apex, s.p[1] - BALL_R - H);
  check('낙하 30cm → 반등', apex > 0.215 && apex < 0.245, `${(apex * 100).toFixed(1)} cm (규정 약 23cm)`);
}

// 2) 종단 속도 (탁구공 약 8~9 m/s)
{
  const r = predict({ p: [0, 200, 0], v: [0, 0, 0], w: [0, 0, 0] }, 8, { dt: 0.002 });
  const v = v3.len(r.samples[r.samples.length - 1].v);
  check('종단 속도', v > 7.8 && v < 9.2, `${v.toFixed(2)} m/s`);
}

// 3) 같은 속도로 쳐도 톱스핀은 더 빨리 떨어지고, 백스핀은 더 뜸
function landing(wx) {
  const sp = 12, el = (6 * Math.PI) / 180;
  const r = predict(
    { p: [0, H + 0.25, TABLE.L / 2 + 0.3], v: [0, sp * Math.sin(el), -sp * Math.cos(el)], w: [wx, 0, 0] },
    2,
    { until: (b, ev) => ev.some((e) => e.type === 'table' || e.type === 'floor') },
  );
  const e = r.events.find((x) => x.type === 'table' || x.type === 'floor');
  return e ? e.p[2] : NaN;
}
{
  const flat = landing(0), top = landing(-2 * Math.PI * 80), back = landing(2 * Math.PI * 40);
  check('톱스핀은 짧게, 백스핀은 길게', top > flat && back < flat,
    `착지 z: 톱스핀 ${top.toFixed(2)}, 무회전 ${flat.toFixed(2)}, 백스핀 ${back.toFixed(2)} (작을수록 멀리)`);
}

// 4) 바운드: 톱스핀은 앞으로 튀어 나가고, 백스핀은 앞으로 덜 나감
function bounce(wx) {
  const w = new World();
  w.live = true;
  w.setBall([0, H + BALL_R + 0.02, -0.6], [0, -3, -3], [wx, 0, 0]);
  for (let i = 0; i < 40; i++) {
    const ev = w.step(0.001);
    const e = ev.find((x) => x.type === 'table');
    if (e) return { vout: e.vout, w: w.ball.w };
  }
  return null;
}
{
  const top = bounce(-2 * Math.PI * 80), back = bounce(2 * Math.PI * 80), none = bounce(0);
  // 쿨롱 마찰로 계속 미끄러지는 구간에선 백스핀·무회전의 감속이 같음 (모델 그대로)
  check('톱스핀 바운드 후 수평속도 > 무회전 ≥ 백스핀', -top.vout[2] > -none.vout[2] && -none.vout[2] >= -back.vout[2] - 1e-6,
    `수평속도 톱 ${(-top.vout[2]).toFixed(2)}, 무 ${(-none.vout[2]).toFixed(2)}, 백 ${(-back.vout[2]).toFixed(2)} m/s`);
}

// 5) 라켓: 아래→위로 문지르면 강한 톱스핀 (선수급 루프 60~150rps)
function swing({ paddleV, normalTilt, ballV }) {
  const w = new World();
  const pd = makePaddle('p1');
  w.paddles.push(pd);
  // 포핸드 면이 -z(상대 쪽)를 보게 한 뒤 normalTilt 만큼 아래로 덮음
  const q0 = quat.fromAxisAngle([0, 1, 0], Math.PI);
  const q = quat.mul(quat.fromAxisAngle([1, 0, 0], -normalTilt), q0);
  const n = quat.rotate(q, [0, 0, 1]);
  const hitP = [0, 1.0, 1.6];
  const tc = 0.05, dt = 1 / 120;
  // tc 초 뒤에 공 중심이 hitP에 오도록 (중력 보정)
  w.setBall([hitP[0] - ballV[0] * tc, hitP[1] - ballV[1] * tc + 0.5 * 9.81 * tc * tc, hitP[2] - ballV[2] * tc], ballV, [0, 0, 0]);
  w.live = true;
  const center = (t) => v3.add(v3.sub(hitP, v3.mul(n, BALL_R + 0.005)), v3.mul(paddleV, t - tc));
  teleportPaddle(pd, center(0), q);
  for (let i = 1; i < 30; i++) {
    setPaddlePose(pd, center(i * dt), q, paddleV, [0, 0, 0]);
    const ev = w.step(dt);
    const h = ev.find((e) => e.type === 'paddle');
    if (h) return h;
  }
  return null;
}
{
  const h = swing({ paddleV: [0, 9, -9], normalTilt: 0.6, ballV: [0, -1, 6] });
  const spin = h ? rps(h.wout) : 0;
  const sp = h ? v3.len(h.vout) : 0;
  check('루프(위·앞으로 문지르기) 회전', !!h && spin > 60 && spin < 160, `${spin.toFixed(0)} rps, 속도 ${sp.toFixed(1)} m/s, 방향 ${h ? h.vout.map((x) => x.toFixed(1)).join(',') : '-'}`);
  const topspin = h && h.wout[0] < 0;
  check('루프 회전 방향 = 톱스핀', !!topspin, `ωx=${h ? h.wout[0].toFixed(0) : '-'}`);
}
// 6) 블록: 가만히 댄 라켓에 10m/s 공 → 반발 약 0.68
{
  const h = swing({ paddleV: [0, 0, -0.0001], normalTilt: 0, ballV: [0, 0, 10] });
  const sp = h ? -h.vout[2] : 0;
  check('블록 반발', !!h && sp > 6.0 && sp < 7.6, `들어온 10 m/s → ${sp.toFixed(2)} m/s`);
}
// 7) 네트: 그물에 맞으면 넘어가지 못하고 떨어짐
{
  const r = predict({ p: [0, H + 0.08, 0.5], v: [0, 0, -5], w: [0, 0, 0] }, 1.0);
  const net = r.events.find((e) => e.type === 'net');
  const last = r.samples[r.samples.length - 1];
  check('네트에 걸림', !!net && last.p[2] > 0, `네트 후 속도 ${net ? v3.len(net.vout).toFixed(2) : '-'} m/s, 최종 z ${last.p[2].toFixed(2)}`);
}
// 8) 에너지: 탁구대 충돌 후 운동에너지(병진+회전)가 늘지 않음
{
  let worst = -1;
  for (let k = 0; k < 300; k++) {
    const w = new World();
    w.live = true;
    const rnd = (a) => (Math.random() * 2 - 1) * a;
    w.setBall([0, H + BALL_R + 0.005, 0.5], [rnd(5), -0.5 - Math.random() * 6, rnd(15)], [rnd(700), rnd(700), rnd(700)]);
    const E = (v, om) => 0.5 * v3.dot(v, v) + 0.5 * (BALL_R * BALL_R / 1.5) * v3.dot(om, om);
    const e0 = E(w.ball.v, w.ball.w);
    const ev = w.step(0.004);
    if (ev.some((e) => e.type === 'table')) worst = Math.max(worst, E(w.ball.v, w.ball.w) / e0);
  }
  check('충돌 에너지 보존 위반 없음', worst <= 1.0005, `최대 비율 ${worst.toFixed(4)}`);
}

console.log(fails ? `\n${fails}개 실패` : '\n모두 통과');
process.exit(fails ? 1 : 0);
