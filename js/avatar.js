// 매끈한 마네킹: 관절 위치를 받아 각 부위를 관절 사이에 배치
import * as THREE from '../vendor/three.min.js';
import { AV } from './body.js';

const UP = new THREE.Vector3(0, 1, 0);
const _a = new THREE.Vector3(), _b = new THREE.Vector3(), _d = new THREE.Vector3();
const _m = new THREE.Matrix4();

// 두 반지름이 다른 캡슐 (아래 r1, 위 r2, 길이 L, y=0..L)
function taperedCapsule(r1, r2, L, seg = 20) {
  const pts = [];
  const n = 8;
  for (let i = 0; i <= n; i++) {
    const a = -Math.PI / 2 + (i / n) * (Math.PI / 2);
    pts.push(new THREE.Vector2(Math.cos(a) * r1, Math.sin(a) * r1));
  }
  for (let i = 0; i <= n; i++) {
    const a = (i / n) * (Math.PI / 2);
    pts.push(new THREE.Vector2(Math.cos(a) * r2, L + Math.sin(a) * r2));
  }
  const g = new THREE.LatheGeometry(pts, seg);
  g.computeVertexNormals();
  return g;
}

function torsoGeometry() {
  // 엉덩이(0) → 어깨(torso) 높이의 옆모습 반지름, 앞뒤는 0.62배
  const T = AV.torso;
  const prof = [
    [0.0, -0.1], [0.1, -0.095], [0.145, -0.06], [0.16, 0.0], [0.15, 0.08], [0.128, 0.19], [0.135, 0.27],
    [0.16, 0.36], [0.172, 0.44], [0.165, 0.5], [0.14, 0.545], [0.09, 0.575], [0.0, 0.585],
  ].map(([r, y]) => new THREE.Vector2(r, (y / 0.52) * T));
  const g = new THREE.LatheGeometry(prof, 32);
  g.scale(1, 1, 0.62);
  g.computeVertexNormals();
  return g;
}

export class Mannequin {
  constructor(color, accent) {
    this.group = new THREE.Group();
    const skin = new THREE.MeshPhysicalMaterial({ color, roughness: 0.32, metalness: 0.0, clearcoat: 0.55, clearcoatRoughness: 0.22 });
    const joint = new THREE.MeshPhysicalMaterial({ color: accent, roughness: 0.4, metalness: 0.1, clearcoat: 0.4 });
    this.mat = skin;
    this.jointMat = joint;
    const mk = (geo, mat = skin) => {
      const m = new THREE.Mesh(geo, mat);
      m.castShadow = true;
      m.receiveShadow = true;
      this.group.add(m);
      return m;
    };
    this.parts = {
      torso: mk(torsoGeometry()),
      head: mk(new THREE.SphereGeometry(0.105, 32, 24)),
      neck: mk(taperedCapsule(0.05, 0.045, AV.neck + 0.06)),
      lUpper: mk(taperedCapsule(0.05, 0.042, AV.upper)), rUpper: mk(taperedCapsule(0.05, 0.042, AV.upper)),
      lFore: mk(taperedCapsule(0.041, 0.031, AV.fore)), rFore: mk(taperedCapsule(0.041, 0.031, AV.fore)),
      lHand: mk(taperedCapsule(0.032, 0.026, AV.hand * 0.75)), rHand: mk(taperedCapsule(0.032, 0.026, AV.hand * 0.75)),
      lThigh: mk(taperedCapsule(0.08, 0.056, AV.thigh)), rThigh: mk(taperedCapsule(0.08, 0.056, AV.thigh)),
      lShin: mk(taperedCapsule(0.054, 0.038, AV.shin)), rShin: mk(taperedCapsule(0.054, 0.038, AV.shin)),
      lFoot: mk(taperedCapsule(0.042, 0.036, AV.foot)), rFoot: mk(taperedCapsule(0.042, 0.036, AV.foot)),
    };
    this.parts.head.scale.set(0.92, 1.18, 1.0);
    this.joints = {};
    for (const [k, r] of [['lSh', 0.058], ['rSh', 0.058], ['lEl', 0.043], ['rEl', 0.043], ['lWr', 0.033], ['rWr', 0.033],
      ['lHip', 0.074], ['rHip', 0.074], ['lKn', 0.058], ['rKn', 0.058], ['lAn', 0.041], ['rAn', 0.041]]) {
      this.joints[k] = mk(new THREE.SphereGeometry(r, 20, 14), joint);
    }
  }
  // 만세 필살기: 몸에 노란 빛 (0 = 없음, 1 = 가득, 1보다 크면 번쩍)
  setGlow(k) {
    if (this._glow === k) return;
    this._glow = k;
    for (const m of [this.mat, this.jointMat]) {
      m.emissive.setHex(0xffcf33);
      m.emissiveIntensity = Math.max(0, k) * 0.55;
    }
  }
  // 관절 사이에 부위 배치 (부위 길이는 고정, 방향만)
  _seg(mesh, A, B) {
    _a.set(A[0], A[1], A[2]);
    _b.set(B[0], B[1], B[2]);
    _d.subVectors(_b, _a);
    const L = _d.length();
    if (L < 1e-5) return;
    mesh.position.copy(_a);
    mesh.quaternion.setFromUnitVectors(UP, _d.multiplyScalar(1 / L));
  }
  setVisible(v) { this.group.visible = v; }
  setOpacity(o) {
    for (const m of [this.mat, this.jointMat]) {
      m.transparent = o < 1;
      m.opacity = o;
      m.depthWrite = o >= 1;
    }
  }
  update(J) {
    if (!J) { this.group.visible = false; return; }
    this.group.visible = true;
    const P = this.parts;
    // 몸통: y=척추, x=어깨선
    const y = new THREE.Vector3(...J.shMid).sub(new THREE.Vector3(...J.hip)).normalize();
    const x = new THREE.Vector3(...J.rSh).sub(new THREE.Vector3(...J.lSh));
    x.sub(y.clone().multiplyScalar(x.dot(y))).normalize();
    const z = new THREE.Vector3().crossVectors(x, y);
    _m.makeBasis(x, y, z);
    P.torso.quaternion.setFromRotationMatrix(_m);
    P.torso.position.set(...J.hip);
    this._seg(P.neck, J.shMid, J.head);
    // 머리: 위쪽 = 목→머리, 앞쪽 = 코 방향
    const hy = new THREE.Vector3(...J.head).sub(new THREE.Vector3(...J.neck)).normalize();
    const hz = new THREE.Vector3(...J.nose).sub(new THREE.Vector3(...J.head));
    hz.sub(hy.clone().multiplyScalar(hz.dot(hy))).normalize();
    const hx = new THREE.Vector3().crossVectors(hy, hz);
    _m.makeBasis(hx, hy, hz);
    P.head.quaternion.setFromRotationMatrix(_m);
    P.head.position.set(...J.head);
    for (const s of ['l', 'r']) {
      this._seg(P[s + 'Upper'], J[s + 'Sh'], J[s + 'El']);
      this._seg(P[s + 'Fore'], J[s + 'El'], J[s + 'Wr']);
      this._seg(P[s + 'Hand'], J[s + 'Wr'], J[s + 'Tip']);
      this._seg(P[s + 'Thigh'], J[s + 'Hip'], J[s + 'Kn']);
      this._seg(P[s + 'Shin'], J[s + 'Kn'], J[s + 'An']);
      this._seg(P[s + 'Foot'], J[s + 'An'], J[s + 'Toe']);
    }
    for (const k in this.joints) this.joints[k].position.set(...J[k]);
  }
}
