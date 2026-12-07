import assert from 'node:assert/strict';
import { assign } from '../js/assign.js';

const P = (cx) => ({ cx });
// 두 명: x 큰 쪽이 1P
{
  const a = P(0.8), b = P(0.2);
  const out = assign([b, a], 2, [], 0);
  assert.equal(out[0], a); assert.equal(out[1], b);
}
// 1P가 가운데로 기울다가 2P가 잠깐 안 잡힘: 화면 반쪽(0.45 → 2P)이 아니라 1P로 남아야 함
{
  const prev = [];
  assign([P(0.62), P(0.22)], 2, prev, 0);
  const p = P(0.47);
  const out = assign([p], 2, prev, 0.1);
  assert.equal(out[0], p, '가까웠던 1P에게');
  assert.equal(out[1], null);
}
// 오래 안 보였던 기록은 안 씀 → 화면 반쪽으로
{
  const prev = [];
  assign([P(0.7), P(0.25)], 2, prev, 0);
  const p = P(0.47);
  const out = assign([p], 2, prev, 5);
  assert.equal(out[1], p);
}
// 기록이 멀면(새로 들어온 사람) 화면 반쪽으로
{
  const prev = [{ cx: 0.9, t: 0 }];
  const p = P(0.2);
  const out = assign([p], 2, prev, 0.1);
  assert.equal(out[1], p);
}
// 한 명 모드는 가운데 사람
{
  const out = assign([P(0.1), P(0.55)], 1);
  assert.equal(out[0].cx, 0.55);
}
console.log('assign ok');
