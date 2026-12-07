// 사람 배정: 카메라는 거울이 아니므로 화면 오른쪽(x 큼)에 찍힌 사람이 실제로는 왼쪽에 선 사람 → 1P
// prev: 사람마다 마지막으로 본 위치 {cx, t}. 한 명만 잡혔을 때 화면 반쪽이 아니라 가까웠던 사람에게 줌
// (가운데 쪽으로 몸을 기울였다고 아바타가 상대 것으로 바뀌지 않게)
export const ASSIGN = { keep: 1.5, near: 0.25 };
export function assign(poses, nPlayers, prev, t = 0) {
  const out = new Array(nPlayers).fill(null);
  if (nPlayers === 1) {
    if (!poses.length) return out;
    // 가운데에 가장 가까운 사람
    out[0] = poses.slice().sort((a, b) => Math.abs(a.cx - 0.5) - Math.abs(b.cx - 0.5))[0];
    return out;
  }
  if (poses.length >= 2) {
    const s = poses.slice().sort((a, b) => b.cx - a.cx);
    out[0] = s[0];
    out[1] = s[s.length - 1];
  } else if (poses.length === 1) {
    const p = poses[0];
    let k = p.cx >= 0.5 ? 0 : 1;
    if (prev) {
      let best = Infinity;
      for (let i = 0; i < nPlayers; i++) {
        const q = prev[i];
        if (!q || t - q.t > ASSIGN.keep) continue;
        const d = Math.abs(p.cx - q.cx);
        if (d < best) { best = d; if (d < ASSIGN.near) k = i; }
      }
    }
    out[k] = p;
  }
  if (prev) out.forEach((p, i) => { if (p) prev[i] = { cx: p.cx, t }; });
  return out;
}
