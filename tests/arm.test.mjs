// 라켓 팔 자세 검증: node tests/arm.test.mjs
// 사람 팔로 가능한 자세인지(뼈 길이, 손목·아래팔 회전 한계, 몸통 안 뚫기), 기울일 때 손이 제자리인지, 자세가 튀지 않는지
import { HumanPlayer, AV } from '../js/body.js';
import { ARM, wristAngles, pronation, handFrame } from '../js/arm.js';
import { v3, quat } from '../js/physics.js';

let fails = 0;
const check = (n, ok, info = '') => { console.log(`${ok ? 'PASS' : 'FAIL'}  ${n}  ${info}`); if (!ok) fails++; };
const f = (x) => x.toFixed(2);
const D = Math.PI / 180;
function eulerToQuat(a, b, g) {
  const _x = (b * D) / 2, _y = (g * D) / 2, _z = (a * D) / 2;
  const cX = Math.cos(_x), cY = Math.cos(_y), cZ = Math.cos(_z), sX = Math.sin(_x), sY = Math.sin(_y), sZ = Math.sin(_z);
  return [sX * cY * cZ - cX * sY * sZ, cX * sY * cZ + sX * cY * sZ, cX * cY * sZ + sX * sY * cZ, cX * cY * cZ - sX * sY * sZ];
}
// 카메라 없는 선수: 폰 자세(지구 좌표 쿼터니언)를 넣고 한 프레임 돌림
function player(i = 0, hand = 'R') {
  const h = new HumanPlayer(i);
  h.hand = hand;
  h.setNoCam(true);
  const link = { sample: null, open: true, queue: [], clock: { rtt: 4, samples: [] } };
  const net = { sampleTime: (l, x = l.sample) => x.t };
  let ms = 0;
  const step = (q) => { ms += 16; link.sample = { t: ms, q, w: [0, 0, 0], recv: ms }; h.updatePhone(ms, link, net); h.update(ms); return h; };
  const q0 = eulerToQuat(0, 90, 0); // 세운 폰, 화면이 나를 봄
  step(q0);
  h.calibrate({ q: q0 }, true);
  step(q0);
  return { h, step, q0 };
}
// 지금 자세가 사람 팔로 가능한지
function audit(h) {
  const R = h.racket, hs = R === 'r' ? 1 : -1, J = h.joints;
  const S = J[R + 'Sh'], E = J[R + 'El'], W = J[R + 'Wr'];
  const H = handFrame(quat.rotate(h.qHand, [0, 1, 0]), quat.rotate(h.qHand, [0, 0, 1]), hs);
  const d = v3.norm(v3.sub(W, E));
  const { e, u } = wristAngles(H, d);
  const pr = pronation(H, S, E, W, e, u, hs);
  const B = h._bodyFrame(J);
  const rel = v3.sub(E, B.chest);
  const lat = v3.dot(rel, B.R) * hs, fwd = v3.dot(rel, B.F);
  const inside = E[1] > B.hipY && E[1] < B.shY && (lat / 0.15) ** 2 + (fwd / 0.1) ** 2 < 1;
  return {
    bones: Math.abs(v3.len(v3.sub(E, S)) - AV.upper) < 0.003 && Math.abs(v3.len(v3.sub(W, E)) - AV.fore) < 0.003,
    wrist: e >= ARM.eMin - 3 * D && e <= ARM.eMax + 3 * D && u >= ARM.uMin - 3 * D && u <= ARM.uMax + 3 * D,
    pron: pr.w < 0.3 || Math.abs(pr.rho) <= ARM.pron + 5 * D,
    torso: !inside,
    e, u, rho: pr.rho,
  };
}

// 1) 여러 방향 폰 자세 → 대부분 사람 팔로 가능한 자세
{
  const { h, step } = player();
  let seed = 7;
  const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
  let ok = 0, bones = 0, n = 400;
  const bad = [];
  for (let k = 0; k < n; k++) {
    const q = eulerToQuat(rnd() * 360, rnd() * 360 - 180, rnd() * 180 - 90);
    for (let r = 0; r < 40; r++) step(q); // 자세가 자리 잡게 (팔꿈치는 빠르게 돌아가지만 순간이동은 안 함)
    const a = audit(h);
    if (a.bones) bones++;
    if (a.bones && a.wrist && a.pron && a.torso) ok++;
    else if (bad.length < 3) bad.push(`e${(a.e / D).toFixed(0)} u${(a.u / D).toFixed(0)} pr${(a.rho / D).toFixed(0)} torso${a.torso ? 'ok' : 'X'}`);
  }
  check('뼈 길이 항상 그대로', bones === n, `${bones}/${n}`);
  check('무작위 폰 자세의 95% 이상이 사람 팔로 가능', ok / n >= 0.95, `${ok}/${n} ${bad.join(' | ')}`);
}
// 2) 왼쪽·오른쪽으로 기울이면 라켓은 그만큼(조금 더) 기울고 손은 거의 제자리
{
  const { h, step, q0 } = player();
  const W0 = h.joints.rWr.slice();
  const qr0 = h.qNow.slice(); // 영점(준비 자세) 라켓
  for (const [name, g] of [['왼쪽', -1], ['오른쪽', 1]]) {
    let worst = 0, tilt = 0;
    for (let a = 0; a <= 60; a += 5) {
      step(quat.mul(q0, quat.fromAxisAngle([0, 0, 1], -g * a * D))); // 세운 폰을 화면 수직축으로 돌림 (화면에서 볼 때 기울이기)
      worst = Math.max(worst, v3.len(v3.sub(h.joints.rWr, W0)));
      const a1 = audit(h);
      if (!(a1.wrist && a1.pron)) worst = 9;
      tilt = (2 * Math.acos(Math.min(1, Math.abs(h.qNow.reduce((acc, x, i) => acc + x * qr0[i], 0))))) / D; // 라켓이 돈 각도
    }
    check(`${name}으로 60° 기울이기: 라켓이 더 기울고 손은 제자리`, tilt > 70 && worst < 0.05, `라켓 ${tilt.toFixed(0)}° · 손 이동 ${f(worst)}m`);
    step(q0);
  }
}
// 3) 세로축으로 돌리면(스윙) 손이 어깨 둘레로 따라 돎
{
  const { h, step } = player();
  const W0 = h.joints.rWr.slice();
  for (let a = 0; a <= 90; a += 5) step(eulerToQuat(a, 90, 0));
  const dW = v3.sub(h.joints.rWr, W0);
  check('폰을 왼쪽으로 90° 돌리면 손이 앞·왼쪽으로', v3.len(dW) > 0.2 && dW[0] < -0.1, `손 이동 ${dW.map(f)}`);
}
// 4) 자세가 튀지 않음: 매끄럽게 아무렇게나 돌릴 때 한 프레임 이동
{
  const { h, step } = player();
  let a = 0, b = 90, g = 0, worstE = 0, worstW = 0, big = 0;
  let pE = h.joints.rEl.slice(), pW = h.joints.rWr.slice();
  let seed = 3;
  const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647) - 0.5;
  let va = 0, vb = 0, vg = 0;
  for (let k = 0; k < 1500; k++) {
    va = va * 0.97 + rnd() * 0.6; vb = vb * 0.97 + rnd() * 0.6; vg = vg * 0.97 + rnd() * 0.6;
    a += va; b = Math.max(-170, Math.min(170, b + vb)); g = Math.max(-85, Math.min(85, g + vg));
    step(eulerToQuat(a, b, g));
    const dE = v3.len(v3.sub(h.joints.rEl, pE)), dW = v3.len(v3.sub(h.joints.rWr, pW));
    worstE = Math.max(worstE, dE); worstW = Math.max(worstW, dW);
    if (dE > 0.12) big++;
    pE = h.joints.rEl.slice(); pW = h.joints.rWr.slice();
  }
  check('팔꿈치가 순간이동하지 않음', big <= 5 && worstE < 0.25, `한 프레임 12cm 넘게 움직인 프레임 ${big}/1500, 최대 ${f(worstE)}m`);
  check('손목이 안 튐 (초속 8m 이하)', worstW < 0.14, `한 프레임 최대 ${f(worstW)}m`);
}
// 5) 왼손잡이는 거울처럼
{
  const r = player(0, 'R'), l = player(0, 'L');
  const show = (p, q) => { for (let k = 0; k < 4; k++) p.step(q); return p.h; };
  const hr = show(r, eulerToQuat(0, 90, 0));
  const hl = show(l, eulerToQuat(0, 90, 0));
  const wr = v3.sub(hr.joints.rWr, hr.joints.rSh), wl = v3.sub(hl.joints.lWr, hl.joints.lSh);
  check('왼손잡이 자세가 오른손잡이의 거울', Math.abs(wr[0] + wl[0]) < 0.05 && Math.abs(wr[1] - wl[1]) < 0.05 && Math.abs(wr[2] - wl[2]) < 0.05, `오른손 ${wr.map(f)} / 왼손 ${wl.map(f)}`);
  const al = audit(hl);
  check('왼손잡이도 가능한 자세', al.bones && al.wrist && al.pron && al.torso);
}
// 6) 영점: 아무렇게나 움직이다 영점 자세로 돌아오면 손도 영점 자리로
{
  const { h, step, q0 } = player();
  const W0 = v3.sub(h.joints.rWr, h.joints.rSh);
  for (let k = 0; k < 60; k++) step(eulerToQuat(k * 4, 90 - k, k * 0.7));
  for (let k = 0; k < 10; k++) step(q0);
  const W1 = v3.sub(h.joints.rWr, h.joints.rSh);
  check('영점 자세로 돌아오면 손도 제자리', v3.len(v3.sub(W1, W0)) < 0.03, `차이 ${f(v3.len(v3.sub(W1, W0)))}m`);
}

console.log(fails ? `${fails}개 실패` : '모두 통과');
process.exit(fails ? 1 : 0);
