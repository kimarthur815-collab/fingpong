import assert from 'node:assert/strict';
import { danceSetup, twerkJoints, blendJoints, TWERK } from '../js/dance.js';
import { AV, JOINTS } from '../js/body.js';
import { v3 } from '../js/physics.js';

for (const side of [1, -1]) {
  const d = danceSetup(side, [0.1, 0.9, side * 2.0]);
  assert.ok(Math.abs(d.root[2]) > 2.0, '탁구대에서 물러남');
  let minHipBack = Infinity, maxHipBack = -Infinity;
  for (let t = -0.5; t < 12; t += 0.037) {
    const { J, paddle } = twerkJoints({ root: d.root, face: d.face, t });
    for (const k of JOINTS) assert.ok(J[k] && J[k].every(Number.isFinite), `${k} 값`);
    for (const s of ['l', 'r']) {
      assert.ok(Math.abs(v3.len(v3.sub(J[s + 'Kn'], J[s + 'Hip'])) - AV.thigh) < 1e-3, '허벅지 길이');
      assert.ok(Math.abs(v3.len(v3.sub(J[s + 'An'], J[s + 'Kn'])) - AV.shin) < 1e-3, '정강이 길이');
      assert.ok(Math.abs(J[s + 'An'][1] - AV.ankleH) < 0.02, '발이 바닥에');
      assert.ok(v3.len(v3.sub(J[s + 'El'], J[s + 'Sh'])) - AV.upper < 1e-3, '위팔 길이');
    }
    assert.ok(Math.abs(v3.len(v3.sub(J.shMid, J.hip)) - AV.torso) < 1e-6, '몸통 길이');
    assert.ok(paddle.p.every(Number.isFinite) && Math.abs(Math.hypot(...paddle.q) - 1) < 1e-6, '라켓');
    // 엉덩이는 바라보는 쪽 반대(카메라 쪽)로 빠짐
    const back = -v3.dot(v3.sub(J.hip, d.root), d.face);
    if (t >= 0) { minHipBack = Math.min(minHipBack, back); maxHipBack = Math.max(maxHipBack, back); }
    assert.ok(back > 0, '엉덩이가 카메라 쪽');
  }
  assert.ok(maxHipBack - minHipBack > TWERK.pump * 0.8, '엉덩이를 흔듦');
  // 카메라가 엉덩이 쪽에 있음
  const cam = [d.root[0] + Math.sin(d.a0), 0, d.root[2] + Math.cos(d.a0)];
  assert.ok(v3.dot(v3.sub(cam, d.root), d.face) < -0.9, '카메라 = 등 뒤');
}
// 섞기: 0이면 원래 자세, 1이면 춤
{
  const d = danceSetup(1, [0, 0.9, 2]);
  const a = twerkJoints({ root: d.root, face: d.face, t: 0 }).J, b = twerkJoints({ root: d.root, face: d.face, t: 0.3 }).J;
  assert.deepEqual(blendJoints(a, b, 0).hip, a.hip);
  assert.deepEqual(blendJoints(a, b, 1).hip, b.hip);
}
console.log('dance ok');
