// 카메라+폰 융합 검증 (가짜 랜드마크): node tests/body.test.mjs
import { HumanPlayer, TUNE } from '../js/body.js';
import { quat, v3 } from '../js/physics.js';

let fails = 0;
const check = (n, ok, info = '') => { console.log(`${ok ? 'PASS' : 'FAIL'}  ${n}  ${info}`); if (!ok) fails++; };
const f = (x) => x.toFixed(2);

// MediaPipe 좌표계(세계: x=화면 오른쪽=사람 왼쪽, y=아래, z=카메라 쪽이 -)로 서 있는 사람
function standing() {
  const w = new Array(33).fill(null).map(() => [0, 0, 0]);
  const set = (i, x, y, z) => { w[i] = [x, y, z]; };
  set(0, 0, -0.62, -0.08); set(7, 0.07, -0.6, 0); set(8, -0.07, -0.6, 0);
  for (const i of [1, 2, 3]) set(i, 0.03, -0.65, -0.06);
  for (const i of [4, 5, 6]) set(i, -0.03, -0.65, -0.06);
  set(9, 0.02, -0.57, -0.07); set(10, -0.02, -0.57, -0.07);
  set(11, 0.18, -0.48, 0); set(12, -0.18, -0.48, 0);
  set(13, 0.22, -0.22, -0.05); set(14, -0.22, -0.22, -0.1);
  set(15, 0.2, 0.0, -0.15); set(16, -0.25, -0.05, -0.3);
  set(17, 0.2, 0.05, -0.2); set(18, -0.27, -0.06, -0.36);
  set(19, 0.2, 0.06, -0.2); set(20, -0.27, -0.08, -0.38);
  set(21, 0.19, 0.03, -0.19); set(22, -0.26, -0.07, -0.35);
  set(23, 0.1, 0, 0); set(24, -0.1, 0, 0);
  set(25, 0.12, 0.42, -0.05); set(26, -0.12, 0.42, -0.05);
  set(27, 0.13, 0.84, 0); set(28, -0.13, 0.84, 0);
  set(29, 0.13, 0.87, 0.05); set(30, -0.13, 0.87, 0.05);
  set(31, 0.14, 0.88, -0.15); set(32, -0.14, 0.88, -0.15);
  return w;
}
// 카메라 투영 (가로 화각 62°, 16:9, 거리 D, 사람이 화면 x로 offX만큼 이동)
const FX = 1 / (2 * Math.tan(TUNE.hfov / 2));
function project(w, D, offX) {
  const lm = w.map(([x, y, z]) => {
    const Z = D + z;
    return { x: 0.5 + (FX * (x + offX)) / Z, y: 0.5 + (FX * (16 / 9) * (y - 0.1)) / Z, z: z, visibility: 0.99 };
  });
  return { lm, wl: w.map(([x, y, z]) => ({ x, y, z, visibility: 0.99 })) };
}

// 1) 기본 자세: 머리 > 어깨 > 엉덩이, 발은 바닥 근처, 1P는 탁구대 뒤(+z)
{
  const h = new HumanPlayer(0);
  for (let k = 0; k < 10; k++) h.onPose(project(standing(), 2.5, 0), k / 30, 16 / 9);
  h.update(10 / 30 * 1000);
  const J = h.joints;
  check('자세 높이 순서', J.head[1] > J.shMid[1] && J.shMid[1] > J.hip[1] && J.hip[1] > J.lKn[1], `머리 ${f(J.head[1])}, 어깨 ${f(J.shMid[1])}, 엉덩이 ${f(J.hip[1])}`);
  check('발이 바닥 근처', Math.abs(Math.min(J.lAn[1], J.rAn[1]) - 0.08) < 0.03, f(Math.min(J.lAn[1], J.rAn[1])));
  check('오른손(라켓)은 화면에서 오른쪽(+x)', J.rWr[0] > J.lWr[0], `오른손 x ${f(J.rWr[0])}, 왼손 x ${f(J.lWr[0])}`);
  check('탁구대 뒤에 섬', J.hip[2] > 1.5, `z ${f(J.hip[2])}`);
}
// 2) 몸 이동 증폭: 오른쪽으로 0.5m → 게임에서 약 1.0m
{
  const h = new HumanPlayer(0);
  for (let k = 0; k < 20; k++) h.onPose(project(standing(), 2.5, 0), k / 30, 16 / 9);
  h.lockDepth();
  const x0 = h.cam.root[0];
  for (let k = 20; k < 60; k++) h.onPose(project(standing(), 2.5, -0.5), k / 30, 16 / 9); // 사람 오른쪽 = 화면 왼쪽
  const dx = h.cam.root[0] - x0;
  check('좌우 이동 증폭', Math.abs(dx - 0.5 * TUNE.ampX) < 0.08, `실제 0.5m → 게임 ${f(dx)}m`);
  for (let k = 60; k < 100; k++) h.onPose(project(standing(), 2.0, -0.5), k / 30, 16 / 9); // 화면 쪽으로 0.5m
  const dz = h.cam.root[2] - (1.37 + 0.65);
  check('앞으로 다가가면 탁구대 쪽으로', dz < -0.4 && dz > -0.6, `실제 0.5m → 게임 ${f(dz)}m (상한 0.45m)`);
}
// 3) 토스: 빈손(왼손)을 위로 약 2.3m/s로 올렸다 멈춤
{
  const h = new HumanPlayer(0);
  let toss = null;
  const base = standing();
  for (let k = 0; k < 40 && !toss; k++) {
    const w = base.map((p) => p.slice());
    const t = k / 30;
    const up = k < 10 ? 0 : k < 16 ? (k - 10) * (2.3 / 30) : 6 * (2.3 / 30) + Math.max(0, (k - 16)) * 0.005;
    for (const i of [15, 17, 19, 21]) w[i][1] -= up; // y 아래가 + 이므로 위로 = 빼기
    h.onPose(project(w, 2.5, 0), t, 16 / 9);
    h.update(t * 1000);
    toss = h.detectToss();
  }
  check('토스 감지', !!toss && toss[1] > 1.9 && toss[1] < 3.2, toss ? `공 속도 위 ${f(toss[1])} m/s (높이 약 ${f(toss[1] ** 2 / 19.62 * 100)}cm)` : '감지 안 됨');
}
// 4) 폰 → 라켓: 세워서 영점 → 포핸드 면이 상대 쪽(-z), 위로 섬
function eulerToQuat(a, b, g) {
  const d = Math.PI / 360;
  const qz = [0, 0, Math.sin(a * d), Math.cos(a * d)], qx = [Math.sin(b * d), 0, 0, Math.cos(b * d)], qy = [0, Math.sin(g * d), 0, Math.cos(g * d)];
  return quat.mul(quat.mul(qz, qx), qy);
}
{
  for (const idx of [0, 1]) {
    const h = new HumanPlayer(idx);
    const s = { t: 1000, q: eulerToQuat(37, 90, 0), w: [0, 0, 0], recv: 1000 };
    h.calibrate(s);
    const link = { sample: s, open: true, clock: { rtt: 4, samples: [] } };
    const net = { sampleTime: () => 1000 };
    h.updatePhone(1000, link, net);
    const n = quat.rotate(h.qNow, [0, 0, 1]), up = quat.rotate(h.qNow, [0, 1, 0]);
    const want = idx === 0 ? -1 : 1;
    check(`${idx + 1}P 영점: 포핸드 면이 상대 쪽`, n[2] * want > 0.99 && up[1] > 0.99, `법선 ${n.map(f)}, 위 ${up.map(f)}`);
    // 폰을 왼쪽으로 30° 돌림(위에서 볼 때 반시계, 지구 기준 alpha +30) → 라켓도 같은 쪽으로
    const s2 = { t: 1016, q: eulerToQuat(67, 90, 0), w: [0, 0, 0], recv: 1016 };
    link.sample = s2;
    net.sampleTime = () => 1016;
    h.updatePhone(1016, link, net);
    const n2 = quat.rotate(h.qNow, [0, 0, 1]);
    const turned = Math.atan2(n2[0], -n2[2] * -want) ;
    // 플레이어 기준 왼쪽으로 돌면 법선이 플레이어의 왼쪽(-right)으로 감
    const right = idx === 0 ? 1 : -1;
    check(`${idx + 1}P 폰을 왼쪽으로 돌리면 라켓 면도 왼쪽`, n2[0] * right < -0.45, `법선 x ${f(n2[0])}`);
  }
}
// 5) 회전 속도 → 라켓 속도: 세운 폰을 수직축으로 10rad/s(반시계) 돌리면 라켓은 왼쪽으로 움직임
{
  const h = new HumanPlayer(0);
  for (let k = 0; k < 10; k++) h.onPose(project(standing(), 2.5, 0), k / 30, 16 / 9);
  const s = { t: 400, q: eulerToQuat(0, 90, 0), w: [0, 0, 0], recv: 400 };
  h.calibrate(s);
  // 기기 좌표에서 회전축: 세운 폰의 위쪽 = 기기 y. 반시계(위에서) = +y 축 회전
  const s2 = { t: 410, q: eulerToQuat(0, 90, 0), w: [0, 10, 0], recv: 410 };
  const link = { sample: s2, open: true, clock: { rtt: 4, samples: [] } };
  h.updatePhone(410, link, { sampleTime: () => 410 });
  const p = h.update(410);
  check('스윙 속도 방향', p.v[0] < -1, `라켓 속도 ${p.v.map(f)} m/s, 각속도 ${h.wNow.map(f)}`);
}
// 6) 가속도 센서 융합
function accRun({ dur, accAt, wAt, cam = true }) {
  const h = new HumanPlayer(0);
  for (let k = 0; k < 10; k++) h.onPose(project(standing(), 2.5, 0), k / 30, 16 / 9);
  const link = { sample: null, open: true, queue: [], clock: { rtt: 4, samples: [] } };
  const net = { sampleTime: (l, x = l.sample) => x.t };
  const q0 = eulerToQuat(0, 90, 0);
  h.calibrate({ q: q0 });
  const t0 = 400; // ms, 카메라 마지막 프레임(10/30s ≈ 333ms) 이후
  let p0 = null, vmax = [0, 0, 0], out = null;
  for (let ms = t0; ms <= t0 + dur; ms += 16) {
    const tt = (ms - t0) / 1000;
    const sample = { t: ms, q: q0, w: wAt(tt), a: accAt(tt), recv: ms };
    link.sample = sample; link.queue.push(sample);
    h.updatePhone(ms, link, net);
    out = h.update(ms);
    if (!p0) p0 = out.p.slice();
    if (Math.abs(out.v[2]) > Math.abs(vmax[2])) vmax = out.v.slice();
  }
  return { dp: v3.sub(out.p, p0), vmax, vTrans: h.vTrans };
}
{
  // 기기 뒷면(-z) 쪽 = 상대 쪽으로 0.1초 가속, 0.1초 감속 (회전 없음)
  const r = accRun({ dur: 200, wAt: () => [0, 0, 0], accAt: (t) => (t < 0.1 ? [0, 0, -15] : t < 0.2 ? [0, 0, 15] : [0, 0, 0]) });
  check('회전 없이 밀기 → 라켓이 앞으로', r.dp[2] < -0.05 && r.vmax[2] < -1.2, `이동 ${f(r.dp[2])}m, 최고 속도 ${f(r.vmax[2])}m/s (이론 0.15m, 1.5m/s; 새는 적분 + 팔 길이 한계로 작음)`);
}
{
  // 빠른 회전(12rad/s) + 그 회전에 맞는 큰 구심 가속도 → 직선 이동으로 착각하면 안 됨
  const r = accRun({ dur: 200, wAt: () => [0, 12, 0], accAt: () => [8, 0, 40] });
  check('빠른 회전 중엔 가속도를 거의 안 믿음', v3.len(r.vTrans) < 0.05, `직선 속도 ${f(v3.len(r.vTrans))}m/s`);
}
{
  // 가만히 있는 폰의 센서 치우침 0.25m/s² → 쌓이면 안 됨
  const r = accRun({ dur: 2000, wAt: () => [0, 0, 0], accAt: () => [0.25, -0.2, 0.15] });
  check('센서 치우침이 쌓이지 않음', v3.len(r.vTrans) < 0.02, `직선 속도 ${f(v3.len(r.vTrans))}m/s`);
}
// 7) 반응 속도: 카메라가 멈춰도 폰 회전으로 손이 바로 움직이고, 카메라가 다른 곳을 보면 곧 따라감
{
  const h = new HumanPlayer(0);
  for (let k = 0; k < 10; k++) h.onPose(project(standing(), 2.5, 0), k / 30, 16 / 9);
  const q0 = eulerToQuat(0, 90, 0);
  h.calibrate({ q: q0 });
  const link = { sample: null, open: true, queue: [], clock: { rtt: 4, samples: [] } };
  const net = { sampleTime: (l, x = l.sample) => x.t };
  const step = (ms, q) => { link.sample = { t: ms, q, w: [0, 0, 0], recv: ms }; h.updatePhone(ms, link, net); return h.update(ms); };
  const p0 = step(400, q0).p.slice();
  const p1 = step(416, eulerToQuat(40, 90, 0)).p; // 한 프레임 만에 40° 돌림, 카메라 새 값 없음
  check('카메라 없이도 폰 회전 즉시 반영', v3.len(v3.sub(p1, p0)) > 0.12, `한 프레임 이동 ${f(v3.len(v3.sub(p1, p0)))}m`);
  // 다시 원래 각도로, 이번엔 카메라가 라켓 손을 20cm 오른쪽(사람 기준)에서 봄
  step(432, q0);
  const before = h.paddle.p.slice();
  const moved = standing();
  for (const i of [14, 16, 18, 20, 22]) moved[i] = [moved[i][0] - 0.2, moved[i][1], moved[i][2]];
  let ms = 448;
  for (let k = 0; k < 15; k++, ms += 33) { h.onPose(project(moved, 2.5, 0), ms / 1000 - 0.1, 16 / 9); step(ms, q0); }
  const dx = h.paddle.p[0] - before[0];
  check('카메라 보정이 0.5초 안에 따라감', dx > 0.12, `라켓 x 변화 ${f(dx)}m (손 0.2m 이동)`);
}
// 8) 다리가 안 보여도 앉기/점프: 몸 전체를 30cm 내리면 엉덩이도 약 30cm 내려감 (앞뒤로 움직여도)
{
  const noLegs = (pose) => { for (const k of [25, 26, 27, 28, 29, 30, 31, 32]) { pose.lm[k].visibility = 0.05; pose.wl[k].visibility = 0.05; } return pose; };
  const shifted = (dy, D) => {
    const st = standing();
    const pr = project(st.map(([x, y, z]) => [x, y + dy, z]), D, 0);
    pr.wl = project(st, D, 0).wl; // MediaPipe 세계 좌표는 엉덩이 중심이라 그대로
    return noLegs(pr);
  };
  const h = new HumanPlayer(0);
  let t = 0;
  for (let k = 0; k < 20; k++) h.onPose(shifted(0, 2.5), (t += 1 / 30), 16 / 9);
  h.lockDepth();
  const hip0 = h.cam.root[1];
  for (let k = 0; k < 40; k++) h.onPose(shifted(0.3, 2.5), (t += 1 / 30), 16 / 9);
  const crouch = hip0 - h.cam.root[1];
  check('다리 없이 앉기', crouch > 0.22 && crouch < 0.38, `엉덩이 ${f(crouch)}m 내려감 (몸 0.3m)`);
  for (let k = 0; k < 40; k++) h.onPose(shifted(0.3, 2.0), (t += 1 / 30), 16 / 9);
  const crouchNear = hip0 - h.cam.root[1];
  check('앉은 채 앞으로 가도 높이 유지', Math.abs(crouchNear - crouch) < 0.06, `${f(crouchNear)}m`);
  const J = h.update(t * 1000) && h.joints;
  check('앉을 때 발은 바닥', Math.min(J.lAn[1], J.rAn[1]) < 0.15, `발목 높이 ${f(Math.min(J.lAn[1], J.rAn[1]))}m`);
  for (let k = 0; k < 40; k++) h.onPose(shifted(-0.2, 2.5), (t += 1 / 30), 16 / 9);
  check('다리 없이 점프', h.cam.root[1] - hip0 > 0.12, `엉덩이 ${f(h.cam.root[1] - hip0)}m 올라감`);
}
// 9) 상체만 숙이면(어깨가 내려가도) 앉은 걸로 치지 않음
{
  const lean = (ang, D) => {
    const st = standing();
    // 엉덩이(y=0)를 축으로 엉덩이 위 전부를 카메라 쪽(탁구대 쪽)으로 ang만큼 숙임
    const bent = st.map(([x, y, z], k) => (k < 23 ? [x, y * Math.cos(ang) - z * Math.sin(ang), z * Math.cos(ang) + y * Math.sin(ang)] : [x, y, z]));
    const pr = project(bent, D, 0);
    for (const k of [25, 26, 27, 28, 29, 30, 31, 32]) { pr.lm[k].visibility = 0.05; pr.wl[k].visibility = 0.05; }
    return pr;
  };
  const h = new HumanPlayer(0);
  let t = 0;
  for (let k = 0; k < 20; k++) h.onPose(lean(0, 2.5), (t += 1 / 30), 16 / 9);
  h.lockDepth();
  const hip0 = h.cam.root[1];
  for (let k = 0; k < 40; k++) h.onPose(lean(0.6, 2.5), (t += 1 / 30), 16 / 9);
  const d = hip0 - h.cam.root[1];
  check('상체 숙이기는 앉기 아님', Math.abs(d) < 0.08, `엉덩이 ${f(d)}m 변화`);
}
// 10) 카메라 없이: 목표로 자동 이동, 폰 회전으로 라켓, 폰을 위로 툭 들면 토스
{
  const h = new HumanPlayer(0);
  h.setNoCam(true);
  const q0 = eulerToQuat(0, 90, 0);
  const link = { sample: null, open: true, queue: [], clock: { rtt: 4, samples: [] } };
  const net = { sampleTime: (l, x = l.sample) => x.t };
  const step = (ms, q, a = [0, 0, 0]) => { const smp = { t: ms, q, w: [0, 0, 0], a, recv: ms }; link.sample = smp; link.queue.push(smp); h.updatePhone(ms, link, net); return h.update(ms); };
  step(0, q0); h.calibrate({ q: q0 });
  check('카메라 없이도 몸 인식 통과', h.status.body && !!h.joints);
  const x0 = h.autoRoot[0];
  h.autoTarget = [x0 + 1, 0, h.autoRoot[2]];
  let ms = 16;
  for (let k = 0; k < 15; k++, ms += 16) step(ms, q0);
  const moved = h.autoRoot[0] - x0;
  check('자동 이동 (최대 3.2m/s)', moved > 0.6 && moved < 0.8, `0.24초에 ${f(moved)}m`);
  h.autoTarget = h.autoRoot.slice();
  step((ms += 16), q0);
  const p0 = h.paddle.p.slice();
  step((ms += 16), eulerToQuat(35, 90, 0));
  check('카메라 없이 폰 회전 → 라켓', v3.len(v3.sub(h.paddle.p, p0)) > 0.1, `${f(v3.len(v3.sub(h.paddle.p, p0)))}m`);
  step((ms += 16), q0);
  let toss = null;
  for (let k = 0; k < 30 && !toss; k++, ms += 16) {
    const ay = k < 6 ? 12 : k < 12 ? -12 : 0;
    step(ms, q0, [0, ay, 0]);
    toss = h.detectToss();
  }
  check('폰을 위로 툭 → 토스', toss && toss[1] >= 2 && toss[1] <= 3.6, toss ? `위로 ${f(toss[1])}m/s` : '안 됨');
  let still = null;
  for (let k = 0; k < 30; k++, ms += 16) { step(ms, q0); still = still || h.detectToss(); }
  check('가만히 있으면 토스 안 함', !still);
}
// 11) 앞당겨 예측: 일정하게 돌 땐 화면 지연만큼 앞서고, 스윙이 멈출 땐 거의 안 넘어감
{
  const h = new HumanPlayer(0);
  const link = { sample: null, open: true, queue: [], clock: { rtt: 4, samples: [] } };
  const net = { sampleTime: (l, x = l.sample) => x.t };
  // 0~0.2초: 초당 10rad로 돌다가, 0.2~0.3초: 0까지 감속, 이후 멈춤 (세운 폰을 좌우로 휘두름)
  const ang = (t) => (t < 0.2 ? 10 * t : t < 0.3 ? 2 + 10 * (t - 0.2) - 50 * (t - 0.2) ** 2 : 2.5);
  const om = (t) => (t < 0.2 ? 10 : t < 0.3 ? 10 - 100 * (t - 0.2) : 0);
  const qOf = (t) => eulerToQuat((ang(t) * 180) / Math.PI, 90, 0);
  h.calibrate({ q: qOf(0) });
  h.lead = 0.04;
  const err = (t) => { const d = quat.mul(h.qNow, quat.conj(h._phoneToGame(qOf(t + 0.04)))); return 2 * Math.acos(Math.min(1, Math.abs(d[3]))); };
  let constErr = 0, overshoot = 0;
  for (let ms = 0; ms <= 600; ms += 8) {
    const t = ms / 1000;
    if (ms % 16 === 0) { link.sample = { t: ms, q: qOf(t), w: [0, om(t), 0], recv: ms }; h.updatePhone(ms, link, net); } else h.updatePhone(ms, link, net);
    if (t > 0.05 && t < 0.15) constErr = Math.max(constErr, err(t));
    if (t >= 0.2) overshoot = Math.max(overshoot, err(t)); // 감속하는 동안 포함
  }
  check('예측: 일정하게 돌 때 앞섬', constErr < 0.03, `오차 ${f((constErr * 180) / Math.PI)}° (안 앞당기면 23°)`);
  check('예측: 멈출 때 덜 넘어감', overshoot < 0.15, `최대 ${f((overshoot * 180) / Math.PI)}°`);
}
// 12) 편한 자세로 영점: 45° 기울여 쥐고 영점 → 라켓은 서 있고, 거기서 더 기울이면 같은 방향으로 기울어짐
{
  const h = new HumanPlayer(0);
  const link = { sample: null, open: true, queue: [], clock: { rtt: 4, samples: [] } };
  const net = { sampleTime: (l, x = l.sample) => x.t };
  let ms = 0;
  const pose = (a, b, g) => { const q = eulerToQuat(a, b, g); link.sample = { t: (ms += 16), q, w: [0, 0, 0], recv: ms }; h.updatePhone(ms, link, net); return h.qNow; };
  pose(0, 45, 0);
  h.calibrate({ q: eulerToQuat(0, 45, 0) }, true);
  const n0 = quat.rotate(pose(0, 45, 0), [0, 0, 1]);
  check('기울여 쥔 영점 → 준비 자세 (라켓 머리가 앞으로 45°, 면은 앞·아래)', Math.abs(n0[1] + Math.SQRT1_2) < 0.02 && Math.abs(n0[2] + Math.SQRT1_2) < 0.02, `면 ${n0.map(f)}`);
  // 백핸드: 팔뚝을 180° 돌리면(폰 긴 축) 검은 면이 포핸드와 똑같이 45° 덮임, 젖히면 포핸드처럼 열림
  const qc = eulerToQuat(0, 45, 0);
  const setQ = (q) => { link.sample = { t: (ms += 16), q, w: [0, 0, 0], recv: ms }; h.updatePhone(ms, link, net); return h.qNow; };
  const nB = v3.mul(quat.rotate(setQ(quat.mul(qc, quat.fromAxisAngle([0, 1, 0], Math.PI))), [0, 0, 1]), -1);
  check('백핸드(팔뚝 180°): 검은 면도 준비 자세 (45° 덮임)', Math.abs(nB[1] + Math.SQRT1_2) < 0.02 && Math.abs(nB[2] + Math.SQRT1_2) < 0.02, `검은 면 ${nB.map(f)}`);
  const nF30 = quat.rotate(setQ(quat.mul(qc, quat.fromAxisAngle([1, 0, 0], Math.PI / 6))), [0, 0, 1]);
  const nB30 = v3.mul(quat.rotate(setQ(quat.mul(quat.mul(qc, quat.fromAxisAngle([0, 1, 0], Math.PI)), quat.fromAxisAngle([1, 0, 0], -Math.PI / 6))), [0, 0, 1]), -1);
  check('백핸드도 포핸드처럼 젖히면 같은 만큼 열림', Math.abs(nF30[1] - nB30[1]) < 0.02, `포핸드 ${f(nF30[1])}, 백핸드 ${f(nB30[1])}`);
  const nUp = quat.rotate(pose(0, 90, 0), [0, 0, 1]);
  check('폰을 세우면 라켓 면도 거의 상대 쪽', nUp[2] < -0.95, `면 ${nUp.map(f)}`);
  const n1 = quat.rotate(pose(0, 15, 0), [0, 0, 1]);
  check('위를 앞으로 더 기울이면 면이 아래로', n1[1] < -0.4 && n1[2] < 0, `면 ${n1.map(f)}`);
  const n2 = quat.rotate(pose(30, 45, 0), [0, 0, 1]);
  check('왼쪽으로 돌리면 라켓도 왼쪽', n2[0] < -0.3, `면 ${n2.map(f)}`);
}
console.log(fails ? `${fails}개 실패` : '모두 통과');
process.exit(fails ? 1 : 0);
