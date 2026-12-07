// 경기 끝 놀리기 춤: 이긴 마네킹이 카메라(진 사람 쪽)에 엉덩이를 대고 흔듦
// 관절은 게임 중과 같은 뼈 길이로 만들어서 마네킹이 그대로 그림
import { v3 } from './physics.js';
import { AV, ik2, JOINTS } from './body.js';
import { quatFromBasis } from './ai.js';

export const TWERK = {
  bpm: 104, // 비트 (소리와 같이)
  start: 0.9, // 경기 끝나고 춤 시작까지 (팡파르 끝나고)
  blend: 0.6, // 원래 자세 → 춤 자세로 넘어가는 시간
  back: 0.35, // 탁구대에서 이만큼 물러나서 춤 (카메라에 탁구대가 안 걸리게)
  hipY: 0.64, // 쪼그린 엉덩이 높이
  pump: 0.07, // 엉덩이 튕기는 폭 (뒤로)
  lean: 0.85, // 상체 숙임 (라디안)
  camAngle: 1.0, // 탁구대 옆 대각선에서 봄
  camDist: 2.9,
};

const U = [0, 1, 0];
const smooth = (x) => { const t = Math.min(1, Math.max(0, x)); return t * t * (3 - 2 * t); };

// 춤 기준: 선 자리와 바라볼 방향 (엉덩이가 카메라 쪽)
export function danceSetup(side, hip) {
  const root = [hip[0], 0, hip[2] + side * TWERK.back];
  const a0 = (side > 0 ? Math.PI : 0) + TWERK.camAngle;
  const face = [-Math.sin(a0), 0, -Math.cos(a0)];
  return { side, root, a0, face };
}

// t: 춤 시간(초, 0보다 작으면 자세만 잡고 가만히). 반환: 관절 J, 라켓 {p, q}
export function twerkJoints({ root, face, t, hand = 'R' }) {
  const F = face, Rt = v3.cross(F, U);
  const b = Math.max(0, t) * TWERK.bpm / 60; // 박자
  const on = t >= 0 ? 1 : 0;
  const pump = on * Math.pow(0.5 - 0.5 * Math.cos(2 * Math.PI * 2 * b), 0.7); // 한 박에 두 번
  const bar = Math.floor(b / 4);
  const wave = on && bar % 4 === 3; // 네 마디마다 한 마디는 어깨 너머로 손 흔들며 약 올림
  const lookSide = bar % 2 ? 1 : -1;
  const sway = on * 0.03 * Math.sin(Math.PI * b);
  const yaw = on * 0.14 * Math.sin(Math.PI * b);
  const hipLine = v3.norm(v3.add(v3.mul(Rt, Math.cos(yaw)), v3.mul(F, Math.sin(yaw))));
  const J = {};
  // 엉덩이: 뒤로·위로 튕김, 어깨는 거의 그 자리 (골반만 움직이는 느낌)
  J.hip = v3.add([root[0], TWERK.hipY + 0.035 * pump, root[2]], v3.add(v3.mul(F, -0.04 - TWERK.pump * pump), v3.mul(Rt, sway)));
  const S0 = v3.add([root[0], TWERK.hipY + AV.torso * Math.cos(TWERK.lean), root[2]], v3.mul(F, AV.torso * Math.sin(TWERK.lean) - 0.04));
  const spine = v3.norm(v3.sub(S0, J.hip));
  J.lHip = v3.add(J.hip, v3.mul(hipLine, -AV.hipHalf));
  J.rHip = v3.add(J.hip, v3.mul(hipLine, AV.hipHalf));
  J.shMid = v3.add(J.hip, v3.mul(spine, AV.torso));
  J.lSh = v3.add(J.shMid, v3.mul(Rt, -AV.shHalf));
  J.rSh = v3.add(J.shMid, v3.mul(Rt, AV.shHalf));
  J.neck = v3.add(J.shMid, v3.mul(spine, AV.neck));
  J.head = v3.add(J.neck, v3.mul(v3.norm(v3.add(spine, v3.mul(F, 0.35))), AV.head));
  // 고개: 어깨 너머로 뒤(카메라)를 돌아봄
  const look = v3.norm(v3.add(v3.add(v3.mul(F, -0.45), v3.mul(Rt, lookSide * 0.85)), [0, 0.15, 0]));
  J.nose = v3.add(J.head, v3.mul(look, 0.1));
  // 다리: 넓게 벌리고 무릎은 바깥으로
  for (const s of ['l', 'r']) {
    const sg = s === 'r' ? 1 : -1;
    const an = v3.add([root[0], AV.ankleH, root[2]], v3.add(v3.mul(Rt, sg * 0.3), v3.mul(F, 0.03)));
    const leg = ik2(J[s + 'Hip'], an, AV.thigh, AV.shin, v3.add(J[s + 'Hip'], v3.add(v3.mul(F, 1), v3.mul(Rt, sg * 0.8))));
    J[s + 'Kn'] = leg.elbow;
    J[s + 'An'] = leg.wrist;
    J[s + 'Toe'] = v3.add(J[s + 'An'], v3.add(v3.mul(v3.norm(v3.add(F, v3.mul(Rt, sg * 0.7))), AV.foot), [0, -0.05, 0]));
  }
  // 팔: 두 손은 무릎 위, 약 올리는 마디에는 라켓 손을 어깨 너머로 흔듦
  const R = hand === 'R' ? 'r' : 'l';
  for (const s of ['l', 'r']) {
    const sg = s === 'r' ? 1 : -1, sh = J[s + 'Sh'];
    let target, hint;
    if (wave && s === R) {
      target = v3.add(sh, v3.add(v3.add([0, 0.3, 0], v3.mul(Rt, sg * (0.22 + 0.12 * Math.sin(2 * Math.PI * 2 * b)))), v3.mul(F, -0.18)));
      hint = v3.add(sh, v3.add(v3.mul(Rt, sg), [0, -0.4, 0]));
    } else {
      target = v3.add(J[s + 'Kn'], v3.add([0, 0.07, 0], v3.mul(Rt, sg * 0.02)));
      hint = v3.add(sh, v3.add(v3.mul(Rt, sg), [0, 0.3, 0]));
    }
    const a = ik2(sh, target, AV.upper, AV.fore, hint);
    J[s + 'El'] = a.elbow;
    J[s + 'Wr'] = a.wrist;
    J[s + 'Tip'] = v3.add(a.wrist, v3.mul(v3.norm(v3.sub(a.wrist, a.elbow)), AV.hand));
  }
  // 라켓: 라켓 손에 쥔 채로 (손잡이 = 손 방향)
  const y = v3.norm(v3.sub(J[R + 'Tip'], J[R + 'Wr']));
  let x = v3.cross(y, F);
  if (v3.len(x) < 1e-3) x = v3.cross(y, Rt);
  x = v3.norm(x);
  const z = v3.cross(x, y);
  const paddle = { p: v3.add(J[R + 'Wr'], v3.mul(y, AV.grip)), q: quatFromBasis(x, y, z) };
  return { J, paddle };
}

// 원래 자세(A) → 춤(B) 섞기, w = 0~1
export function blendJoints(A, B, w) {
  if (!A || w >= 1) return B;
  const J = {};
  for (const k of JOINTS) J[k] = A[k] && B[k] ? A[k].map((x, i) => x + (B[k][i] - x) * w) : B[k];
  return J;
}
export function blendPaddle(A, B, w) {
  if (!A || w >= 1) return B;
  let q = B.q;
  if (A.q[0] * q[0] + A.q[1] * q[1] + A.q[2] * q[2] + A.q[3] * q[3] < 0) q = q.map((x) => -x);
  const m = A.q.map((x, i) => x + (q[i] - x) * w), n = Math.hypot(...m) || 1;
  return { p: A.p.map((x, i) => x + (B.p[i] - x) * w), q: m.map((x) => x / n) };
}
export const danceWeight = (heroT) => smooth((heroT - 0.2) / TWERK.blend);
