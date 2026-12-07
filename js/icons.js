// 능력 아이콘 (24×24, 선 2px, currentColor). 카드·폰 버튼·화면 옆 목록에 같이 씀
const P = (d, extra = '') => `<path d="${d}"${extra}/>`;
const C = (cx, cy, r, extra = '') => `<circle cx="${cx}" cy="${cy}" r="${r}"${extra}/>`;
const FILL = ' fill="currentColor" stroke="none"';
const DIM = ' opacity=".45"';
// 라켓: 둥근 면 + 세로 손잡이 (cx, cy = 면 가운데, r = 면 반지름)
const PAD = (cx, cy, r, extra = '') => C(cx, cy, r, extra + ' fill="currentColor" fill-opacity=".22"') + `<rect x="${cx - r * 0.3}" y="${cy + r * 0.82}" width="${r * 0.6}" height="${r * 1.05}" rx="${r * 0.22}" fill="currentColor" stroke="none"${extra}/>`;

export const ICONS = {
  // 공격
  fire: P('M12 2.5c.6 3.2 5.5 5.2 5.5 10.5a5.5 5.5 0 0 1-11 0c0-2.6 1.3-4.4 2.7-5.4.1 2 1 3.3 2.4 3.8-.6-3.3.1-6.4.4-8.9z'),
  clone: C(12, 12, 3.6, FILL) + C(4.3, 13.5, 2.4, DIM) + C(19.7, 13.5, 2.4, DIM),
  curve: P('M3 20.5c5 0 7.5-3 8.5-7.5S14.5 5 19 4.5') + C(19.5, 4.5, 2.2, FILL),
  ghost: C(11, 13, 6.5, ' stroke-dasharray="3 2.5"') + P('M19.5 2.5v4M17.5 4.5h4'),
  hitch: C(7, 12, 4, FILL) + P('M15 7v10M20 7v10'),
  kick: P('M3 19.5h12') + P('M4.5 3.5l5 16 9.5-10.5') + P('M14.5 8.5H19V13'),
  knuckle: P('M2 12c2.2-4.5 4-4.5 6.2 0s4 4.5 6.2 0') + C(19, 12, 2.6, FILL),
  meteor: C(15.5, 15.5, 4, FILL) + P('M3 3l6.5 6.5M8.5 2.5l4 4M2.5 8.5l4 4'),
  banzai: C(12, 4.8, 2.1) + P('M12 8v7M12 15l-3 6.5M12 15l3 6.5M12 10L7 3.5M12 10l5-6.5'),
  // 방어
  slow: P('M6 2.5h12M6 21.5h12M7.5 2.5L12 12l-4.5 9.5M16.5 2.5L12 12l4.5 9.5') + P('M9.2 19.8h5.6L12 15.5z', FILL),
  giant: PAD(12, 8.5, 6) + P('M3.5 6L1.5 8.5 3.5 11M20.5 6l2 2.5-2 2.5'),
  wall: P('M3 5h18v14H3zM3 9.7h18M3 14.3h18M9 5v4.7M15 5v4.7M6 9.7v4.6M12 9.7v4.6M18 9.7v4.6M9 14.3V19M15 14.3V19'),
  shrink: PAD(12, 10, 3) + P('M2 10h4.5M4.5 7.5L7 10l-2.5 2.5M22 10h-4.5M19.5 7.5L17 10l2.5 2.5'),
  body: C(8.5, 4.8, 2.2) + P('M8.5 8v8M5 11.5h7M8.5 16l-2.7 5.5M8.5 16l2.7 5.5') + P('M13 10.5c2.2-.2 3.7-1 4.7-2.2') + C(19.5, 7, 2.2, FILL),
  twins: PAD(12, 8.5, 4.5) + PAD(3.8, 10, 2.6, DIM) + PAD(20.2, 10, 2.6, DIM),
  focus: C(12, 12, 8) + C(12, 12, 3.8) + C(12, 12, 1.2, FILL) + P('M12 1.5v3.5M12 19v3.5M1.5 12H5M19 12h3.5'),
  rewind: P('M4.5 12a7.5 7.5 0 1 0 2.2-5.3') + P('M4.5 3.5v4.5H9') + P('M13 8.5L9.5 12l3.5 3.5M17 8.5L13.5 12l3.5 3.5'),
  // 방해
  squeeze: P('M2.5 12h6M6 9l3 3-3 3M21.5 12h-6M18 9l-3 3 3 3') + P('M12 5.5v13'),
  mirror: P('M12 2.5v19', ' stroke-dasharray="2.5 2"') + P('M9 7.5L3.5 12 9 16.5z') + P('M15 7.5l5.5 4.5-5.5 4.5z', DIM),
  fog: P('M3 8c2-1.6 4-1.6 6 0s4 1.6 6 0 4-1.6 6 0M3 12.5c2-1.6 4-1.6 6 0s4 1.6 6 0 4-1.6 6 0M3 17c2-1.6 4-1.6 6 0s4 1.6 6 0 4-1.6 6 0'),
};

export function icon(id, cls = 'ico') {
  const body = ICONS[id] || C(12, 12, 6);
  return `<svg class="${cls}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${body}</svg>`;
}
