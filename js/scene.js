// 3D 장면: 실내 경기장, 탁구대, 네트, 공, 라켓, 마네킹, 시점(분할 화면)
import * as THREE from '../vendor/three.min.js';
import { RoomEnvironment } from '../vendor/three.min.js';
import { TABLE, BALL_R, PADDLE } from './physics.js';
import { Mannequin } from './avatar.js';
import { PHONE_DISPLAY } from './device.js';

const HL = TABLE.L / 2, HW = TABLE.W / 2;
export const PLAYER_COLORS = [
  { body: 0xece9e2, joint: 0xb9b3a8, css: '#f1ede4' }, // 1P 진주색
  { body: 0x3b4049, joint: 0x23272e, css: '#8d97a8' }, // 2P 흑연색
];

function canvasTex(w, h, draw) {
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  draw(c.getContext('2d'), w, h);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 8;
  return t;
}

function makeTable() {
  const g = new THREE.Group();
  const topTex = canvasTex(2048, 1140, (x, w, h) => {
    x.fillStyle = '#1d4c8c';
    x.fillRect(0, 0, w, h);
    // 미세한 결
    for (let i = 0; i < 9000; i++) {
      x.fillStyle = `rgba(255,255,255,${Math.random() * 0.025})`;
      x.fillRect(Math.random() * w, Math.random() * h, 2, 2);
    }
    const px = w / TABLE.L;
    x.fillStyle = '#f4f4f0';
    const e = 0.02 * px;
    x.fillRect(0, 0, w, e); x.fillRect(0, h - e, w, e); x.fillRect(0, 0, e, h); x.fillRect(w - e, 0, e, h);
    x.fillRect(0, h / 2 - 1.5, w, 3); // 중앙선 3mm
  });
  const top = new THREE.Mesh(
    new THREE.BoxGeometry(TABLE.W, TABLE.T, TABLE.L),
    [
      new THREE.MeshStandardMaterial({ color: 0x173f75, roughness: 0.5 }),
      new THREE.MeshStandardMaterial({ color: 0x173f75, roughness: 0.5 }),
      new THREE.MeshStandardMaterial({ map: topTex, roughness: 0.62, metalness: 0 }),
      new THREE.MeshStandardMaterial({ color: 0x10223f }),
      new THREE.MeshStandardMaterial({ color: 0xf2f2ee, roughness: 0.5 }),
      new THREE.MeshStandardMaterial({ color: 0xf2f2ee, roughness: 0.5 }),
    ],
  );
  // BoxGeometry 윗면 uv가 x→u, z→v 이므로 길이 방향(z)이 텍스처 가로가 되게 회전
  topTex.center.set(0.5, 0.5);
  topTex.rotation = Math.PI / 2;
  top.position.y = TABLE.H - TABLE.T / 2;
  top.castShadow = true;
  top.receiveShadow = true;
  g.add(top);
  // 다리와 프레임
  const metal = new THREE.MeshStandardMaterial({ color: 0x2b2f36, roughness: 0.45, metalness: 0.6 });
  const legGeo = new THREE.BoxGeometry(0.05, TABLE.H - TABLE.T, 0.05);
  for (const sx of [-1, 1]) for (const sz of [-1, 1]) {
    const leg = new THREE.Mesh(legGeo, metal);
    leg.position.set(sx * (HW - 0.12), (TABLE.H - TABLE.T) / 2, sz * (HL - 0.3));
    leg.castShadow = true;
    g.add(leg);
  }
  for (const sz of [-1, 1]) {
    const bar = new THREE.Mesh(new THREE.BoxGeometry(TABLE.W - 0.3, 0.05, 0.05), metal);
    bar.position.set(0, 0.2, sz * (HL - 0.3));
    g.add(bar);
    const apron = new THREE.Mesh(new THREE.BoxGeometry(TABLE.W - 0.12, 0.08, 0.04), metal);
    apron.position.set(0, TABLE.H - TABLE.T - 0.05, sz * (HL - 0.12));
    g.add(apron);
  }
  // 네트
  const netTex = canvasTex(512, 64, (x, w, h) => {
    x.clearRect(0, 0, w, h);
    x.strokeStyle = 'rgba(20,28,48,0.95)';
    x.lineWidth = 1.4;
    for (let i = 0; i <= w; i += 6) { x.beginPath(); x.moveTo(i, 0); x.lineTo(i, h); x.stroke(); }
    for (let j = 0; j <= h; j += 6) { x.beginPath(); x.moveTo(0, j); x.lineTo(w, j); x.stroke(); }
  });
  netTex.wrapS = THREE.RepeatWrapping;
  netTex.repeat.set(3, 1);
  const NW = TABLE.W + 2 * TABLE.netOver;
  const net = new THREE.Mesh(new THREE.PlaneGeometry(NW, TABLE.netH - 0.015),
    new THREE.MeshStandardMaterial({ map: netTex, transparent: true, side: THREE.DoubleSide, roughness: 0.9, alphaTest: 0.05 }));
  net.position.set(0, TABLE.H + (TABLE.netH - 0.015) / 2, 0);
  net.castShadow = true;
  g.add(net);
  const tape = new THREE.Mesh(new THREE.BoxGeometry(NW, 0.015, 0.006), new THREE.MeshStandardMaterial({ color: 0xf6f6f2, roughness: 0.6 }));
  tape.position.set(0, TABLE.H + TABLE.netH - 0.0075, 0);
  tape.castShadow = true;
  g.add(tape);
  for (const sx of [-1, 1]) {
    const post = new THREE.Mesh(new THREE.BoxGeometry(0.02, TABLE.netH + 0.03, 0.03), metal);
    post.position.set(sx * (NW / 2 + 0.01), TABLE.H + (TABLE.netH + 0.03) / 2 - 0.03, 0);
    post.castShadow = true;
    g.add(post);
    const clamp = new THREE.Mesh(new THREE.BoxGeometry(0.06, 0.04, 0.05), metal);
    clamp.position.set(sx * (HW + 0.05), TABLE.H - 0.02, 0);
    g.add(clamp);
  }
  return g;
}

function makeArena(scene) {
  // 바닥: 경기장용 붉은 갈색 매트 + 바깥 어두운 바닥
  const floor = new THREE.Mesh(new THREE.PlaneGeometry(60, 60), new THREE.MeshStandardMaterial({ color: 0x1b1c20, roughness: 0.85 }));
  floor.rotation.x = -Math.PI / 2;
  floor.receiveShadow = true;
  scene.add(floor);
  const court = new THREE.Mesh(new THREE.PlaneGeometry(7, 14), new THREE.MeshStandardMaterial({ color: 0x6e2c27, roughness: 0.62, metalness: 0.0 }));
  court.rotation.x = -Math.PI / 2;
  court.position.y = 0.002;
  court.receiveShadow = true;
  scene.add(court);
  // 펜스
  const fenceMat = new THREE.MeshStandardMaterial({ color: 0x15264a, roughness: 0.55 });
  const capMat = new THREE.MeshStandardMaterial({ color: 0x2c4a86, roughness: 0.4 });
  const fence = (w, x, z, ry) => {
    const m = new THREE.Mesh(new THREE.BoxGeometry(w, 0.72, 0.05), fenceMat);
    m.position.set(x, 0.36, z);
    m.rotation.y = ry;
    m.receiveShadow = true;
    scene.add(m);
    const c = new THREE.Mesh(new THREE.BoxGeometry(w, 0.025, 0.06), capMat);
    c.position.set(x, 0.735, z);
    c.rotation.y = ry;
    scene.add(c);
  };
  fence(7, 0, -7, 0); fence(7, 0, 7, 0); fence(14, -3.5, 0, Math.PI / 2); fence(14, 3.5, 0, Math.PI / 2);
  // 관중석(어둠 속 계단) — 사람 없이 형태만
  const standMat = new THREE.MeshStandardMaterial({ color: 0x14161b, roughness: 0.9 });
  const seatMat = new THREE.MeshStandardMaterial({ color: 0x232838, roughness: 0.8 });
  for (const [cx, cz, w, ry] of [[0, -12, 18, 0], [0, 12, 18, Math.PI], [-10, 0, 22, Math.PI / 2], [10, 0, 22, -Math.PI / 2]]) {
    const g = new THREE.Group();
    for (let k = 0; k < 9; k++) {
      const step = new THREE.Mesh(new THREE.BoxGeometry(w, 0.45, 0.9), k % 2 ? standMat : seatMat);
      step.position.set(0, 0.6 + k * 0.45, -k * 0.9);
      g.add(step);
    }
    g.position.set(cx, 0, cz);
    g.rotation.y = ry;
    scene.add(g);
  }
  // 천장 조명 띠
  const lampMat = new THREE.MeshBasicMaterial({ color: 0xfff3dc });
  for (const x of [-2.2, 2.2]) for (const z of [-4, 0, 4]) {
    const lamp = new THREE.Mesh(new THREE.BoxGeometry(1.4, 0.04, 0.35), lampMat);
    lamp.position.set(x, 7.5, z);
    scene.add(lamp);
  }
}

function makePaddle() {
  const g = new THREE.Group();
  const shape = new THREE.Shape();
  shape.absellipse(0, 0, PADDLE.ax, PADDLE.ay, 0, Math.PI * 2, false, 0);
  const wood = new THREE.MeshStandardMaterial({ color: 0xc9a06a, roughness: 0.65 });
  const blade = new THREE.Mesh(new THREE.ExtrudeGeometry(shape, { depth: 0.0058, bevelEnabled: false, curveSegments: 48 }), wood);
  blade.position.z = -0.0029;
  g.add(blade);
  const rubberGeo = new THREE.ExtrudeGeometry(shape, { depth: 0.0021, bevelEnabled: true, bevelThickness: 0.0004, bevelSize: 0.0006, bevelSegments: 2, curveSegments: 48 });
  const red = new THREE.Mesh(rubberGeo, new THREE.MeshPhysicalMaterial({ color: 0xc8231d, roughness: 0.42, clearcoat: 0.3 }));
  red.position.z = 0.0029;
  const black = new THREE.Mesh(rubberGeo, new THREE.MeshPhysicalMaterial({ color: 0x141414, roughness: 0.45, clearcoat: 0.3 }));
  black.position.z = -0.0029 - 0.0021;
  g.add(red, black);
  const handle = new THREE.Mesh(new THREE.CapsuleGeometry(0.0135, 0.085, 6, 16), wood);
  handle.scale.set(1, 1, 0.82);
  handle.position.y = -(PADDLE.ay + 0.042);
  g.add(handle);
  g.traverse((m) => { if (m.isMesh) { m.castShadow = true; } });
  return g;
}

function makeBall() {
  const tex = canvasTex(256, 128, (x, w, h) => {
    x.fillStyle = '#fbfbf8';
    x.fillRect(0, 0, w, h);
    x.fillStyle = 'rgba(150,150,150,0.55)';
    x.fillRect(0, h / 2 - 2, w, 4); // 이음선 — 회전이 보이게
    x.fillStyle = '#d0372c';
    x.beginPath(); x.arc(w * 0.25, h * 0.33, 10, 0, Math.PI * 2); x.fill();
  });
  const m = new THREE.Mesh(new THREE.SphereGeometry(BALL_R, 32, 20), new THREE.MeshPhysicalMaterial({ map: tex, roughness: 0.4, clearcoat: 0.2 }));
  m.castShadow = true;
  return m;
}

// 1인칭 세로 화각: 기본 76°, 아주 넓은 화면(폰 가로)은 가로 화각이 108°를 넘지 않게
function fpFov(aspect) {
  if (aspect < 0.8) return 96; // 세로 화면(폰을 세워 둠)
  if (aspect < 1.2) return 84;
  const capped = (2 * Math.atan(Math.tan((54 * Math.PI) / 180) / aspect) * 180) / Math.PI;
  return Math.min(76, capped);
}

export class Scene3D {
  constructor(canvas) {
    // 폰 화면은 가볍게: 계단 현상 보정 끄고 해상도 1배 (fps가 반응 속도에 더 중요)
    // desynchronized: 브라우저 합성 단계를 건너뛰어 화면에 한 프레임 빨리 보임 (지원하는 브라우저만)
    let context = null;
    try { context = canvas.getContext('webgl2', { antialias: !PHONE_DISPLAY, powerPreference: 'high-performance', desynchronized: true, alpha: false, depth: true, stencil: false }); } catch (e) { /* */ }
    const r = new THREE.WebGLRenderer(context ? { canvas, context, antialias: !PHONE_DISPLAY } : { canvas, antialias: !PHONE_DISPLAY, powerPreference: 'high-performance' });
    r.setPixelRatio(Math.min(window.devicePixelRatio || 1, PHONE_DISPLAY ? 1 : 1.75));
    r.shadowMap.enabled = true;
    r.shadowMap.type = THREE.PCFShadowMap;
    r.toneMapping = THREE.ACESFilmicToneMapping;
    r.toneMappingExposure = 1.0;
    r.outputColorSpace = THREE.SRGBColorSpace;
    r.setScissorTest(true);
    this.renderer = r;
    const scene = new THREE.Scene();
    scene.background = new THREE.Color(0x070c1c);
    scene.fog = new THREE.Fog(0x070c1c, 9, 26);
    const pm = new THREE.PMREMGenerator(r);
    scene.environment = pm.fromScene(new RoomEnvironment(), 0.04).texture;
    scene.environmentIntensity = 0.32;
    this.scene = scene;
    scene.add(new THREE.HemisphereLight(0xc4d0ff, 0x2a1715, 0.45));
    const key = new THREE.DirectionalLight(0xfff4e2, 2.6);
    key.position.set(1.2, 9, 1.6);
    key.target.position.set(0, 0, 0);
    key.castShadow = true;
    key.shadow.mapSize.set(PHONE_DISPLAY ? 1024 : 2048, PHONE_DISPLAY ? 1024 : 2048);
    const sc = key.shadow.camera;
    sc.left = -3.2; sc.right = 3.2; sc.top = 4.6; sc.bottom = -4.6; sc.near = 4; sc.far = 13;
    key.shadow.bias = -0.0003;
    key.shadow.normalBias = 0.01;
    key.shadow.radius = 3;
    scene.add(key, key.target);
    for (const z of [-3.5, 3.5]) {
      const s = new THREE.SpotLight(0xffe7c4, 30, 16, 0.55, 0.6, 1.6);
      s.position.set(0, 7, z);
      s.target.position.set(0, 0, z * 0.4);
      scene.add(s, s.target);
    }
    makeArena(scene);
    this.table = makeTable();
    scene.add(this.table);
    this.ball = makeBall();
    this.ball.material.transparent = true;
    scene.add(this.ball);
    // 능력 탁구 효과: 분신 공 2개, 불꽃 꼬리, 방어벽
    this.decoys = [makeBall(), makeBall()];
    for (const d of this.decoys) { d.visible = false; scene.add(d); }
    const fireTex = canvasTex(64, 64, (x, w, h) => {
      const g = x.createRadialGradient(w / 2, h / 2, 0, w / 2, h / 2, w / 2);
      g.addColorStop(0, 'rgba(255,240,180,1)'); g.addColorStop(0.35, 'rgba(255,140,40,0.8)'); g.addColorStop(1, 'rgba(255,60,0,0)');
      x.fillStyle = g; x.fillRect(0, 0, w, h);
    });
    this.trail = [];
    this.trailPts = [];
    for (let k = 0; k < 12; k++) {
      const sp = new THREE.Sprite(new THREE.SpriteMaterial({ map: fireTex, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending }));
      sp.visible = false;
      scene.add(sp);
      this.trail.push(sp);
    }
    this.walls = [1, -1].map((side) => {
      const m = new THREE.Mesh(new THREE.PlaneGeometry(3.2, 1.9, 16, 10), new THREE.MeshBasicMaterial({ color: 0x4fc3ff, transparent: true, opacity: 0.16, side: THREE.DoubleSide, depthWrite: false }));
      const edge = new THREE.LineSegments(new THREE.WireframeGeometry(m.geometry), new THREE.LineBasicMaterial({ color: 0x8fdcff, transparent: true, opacity: 0.35 }));
      m.add(edge);
      m.position.set(0, 0.35 + 0.95, side * (HL + 0.3));
      m.visible = false;
      scene.add(m);
      return m;
    });
    this.paddles = [makePaddle(), makePaddle()];
    scene.add(...this.paddles);
    // 분신술: 좌우 반투명 분신 라켓 (선수마다 2개)
    this.twins = [0, 1].map(() => [0, 1].map(() => {
      const g = makePaddle();
      g.traverse((m) => { if (m.isMesh) { m.material = m.material.clone(); m.material.transparent = true; m.material.opacity = 0.38; m.castShadow = false; } });
      g.visible = false;
      scene.add(g);
      return g;
    }));
    this.avatars = PLAYER_COLORS.map((c) => new Mannequin(c.body, c.joint));
    for (const a of this.avatars) scene.add(a.group);
    this.cams = [0, 1].map(() => new THREE.PerspectiveCamera(50, 1, 0.05, 80));
    this.camState = [null, null];
    this.fpState = [null, null];
    this.mirrorCam = new THREE.PerspectiveCamera(36, 1, 0.05, 50);
    this.orbitCam = new THREE.PerspectiveCamera(40, 1, 0.05, 80);
    this.cineCam = new THREE.PerspectiveCamera(42, 1, 0.03, 80); // 컷인: 공으로 다가가는 카메라
    this.heroCam = new THREE.PerspectiveCamera(38, 1, 0.05, 80); // 경기 끝: 이긴 사람 주위를 도는 카메라
    this.ballQ = new THREE.Quaternion();
    // 타격 이펙트: 맞은 자리에서 퍼지는 빛 (재사용 6개)
    const tex = canvasTex(128, 128, (x, w, h) => {
      const g = x.createRadialGradient(w / 2, h / 2, 0, w / 2, h / 2, w / 2);
      g.addColorStop(0, 'rgba(255,255,255,1)');
      g.addColorStop(0.18, 'rgba(255,236,200,0.9)');
      g.addColorStop(0.45, 'rgba(255,190,120,0.25)');
      g.addColorStop(0.62, 'rgba(255,220,180,0.55)'); // 바깥 고리
      g.addColorStop(0.72, 'rgba(255,200,150,0)');
      g.addColorStop(1, 'rgba(255,200,150,0)');
      x.fillStyle = g;
      x.fillRect(0, 0, w, h);
    });
    this.flashes = [];
    for (let k = 0; k < 6; k++) {
      const sp = new THREE.Sprite(new THREE.SpriteMaterial({ map: tex, transparent: true, depthWrite: false, depthTest: false, blending: THREE.AdditiveBlending }));
      sp.visible = false;
      sp.renderOrder = 10;
      this.scene.add(sp);
      this.flashes.push({ sp, age: 1, life: 0.25, size: 0.2 });
    }
    this.shakes = [0, 0];
    // 불꽃 퍼짐: 맞은 자리에서 사방으로 튀는 불티 (재사용 18개)
    this.sparks = [];
    for (let k = 0; k < 18; k++) {
      const sp = new THREE.Sprite(new THREE.SpriteMaterial({ map: tex, color: 0xff8a3d, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending }));
      sp.visible = false;
      sp.renderOrder = 11;
      this.scene.add(sp);
      this.sparks.push({ sp, v: new THREE.Vector3(), age: 1, life: 0.45 });
    }
    // 멈칫 공: 공 주위 시계 링 + 바늘 (카메라를 봄)
    const clock = new THREE.Group();
    const cmat = new THREE.MeshBasicMaterial({ color: 0xfff2c4, transparent: true, opacity: 0.9, depthTest: false, side: THREE.DoubleSide });
    clock.add(new THREE.Mesh(new THREE.RingGeometry(0.105, 0.118, 56), cmat));
    for (let k = 0; k < 12; k++) {
      const t = new THREE.Mesh(new THREE.PlaneGeometry(0.007, k % 3 ? 0.014 : 0.026), cmat);
      const a = (k / 12) * Math.PI * 2;
      t.position.set(Math.sin(a) * 0.135, Math.cos(a) * 0.135, 0);
      t.rotation.z = -a;
      clock.add(t);
    }
    this.clockHand = new THREE.Mesh(new THREE.PlaneGeometry(0.009, 0.095), new THREE.MeshBasicMaterial({ color: 0xffcf33, depthTest: false, side: THREE.DoubleSide }));
    this.clockHand.geometry.translate(0, 0.0475, 0);
    clock.add(this.clockHand);
    clock.renderOrder = 12;
    clock.traverse((m) => { m.renderOrder = 12; });
    clock.visible = false;
    this.scene.add(clock);
    this.clock = clock;
  }
  // 불꽃 스매시: 맞은 자리에서 불티가 사방으로
  burst(p, dir = [0, 0, -1]) {
    if (!p) return;
    for (const s of this.sparks) {
      const a = Math.random() * Math.PI * 2, e = (Math.random() - 0.3) * 1.2;
      s.v.set(Math.cos(a) * Math.cos(e), Math.sin(e) + 0.3, Math.sin(a) * Math.cos(e)).multiplyScalar(1.4 + Math.random() * 2.2);
      s.v.x += dir[0] * 1.5; s.v.z += dir[2] * 1.5;
      s.sp.position.set(p[0], p[1], p[2]);
      s.age = 0; s.life = 0.35 + Math.random() * 0.3;
      s.sp.visible = true;
    }
  }
  // 멈칫 공 시계: u = 0~1 (바늘이 한 바퀴), p = null 이면 숨김
  setClock(p, u = 0) {
    this.clock.visible = !!p;
    if (!p) return;
    this.clock.position.set(p[0], p[1], p[2]);
    this.clockHand.rotation.z = -u * Math.PI * 2;
    const k = 1 + 0.15 * Math.sin(u * Math.PI);
    this.clock.scale.setScalar(k);
  }
  impact(p, power) {
    if (!p) return;
    const k = Math.min(1, Math.max(0.15, power / 14));
    const f = this.flashes.reduce((a, b) => (a.age / a.life > b.age / b.life ? a : b));
    f.sp.position.set(p[0], p[1], p[2]);
    f.age = 0; f.life = 0.16 + 0.1 * k; f.size = 0.07 + 0.17 * k; f.k = k;
    f.sp.visible = true;
  }
  // 세게 칠 때(부딪힌 속도 10m/s 이상) 그 사람 화면만 살짝 흔들림
  shake(i, power) { this.shakes[i] = Math.max(this.shakes[i], Math.min(1, (power - 10) / 8)); }
  _fx(dt) {
    for (const f of this.flashes) {
      if (!f.sp.visible) continue;
      f.age += dt;
      const u = f.age / f.life;
      if (u >= 1) { f.sp.visible = false; continue; }
      const s = f.size * (0.4 + 0.9 * Math.sqrt(u));
      f.sp.scale.set(s, s, 1);
      f.sp.material.opacity = (1 - u) * (0.55 + 0.45 * f.k);
    }
    this.shakes = this.shakes.map((a) => Math.max(0, a - dt * 4.5));
    for (const s of this.sparks) {
      if (!s.sp.visible) continue;
      s.age += dt;
      const u = s.age / s.life;
      if (u >= 1) { s.sp.visible = false; continue; }
      s.v.y -= 3 * dt;
      s.sp.position.addScaledVector(s.v, dt);
      const sc = 0.05 * (1 - u * 0.6);
      s.sp.scale.set(sc, sc, 1);
      s.sp.material.opacity = 1 - u;
    }
  }
  // 흔들기 (power 0~1 그대로)
  shakeAmt(i, a) { this.shakes[i] = Math.max(this.shakes[i], Math.min(1, a)); }
  _applyShake(i, cam) {
    const a = this.shakes[i];
    if (a <= 0) return;
    const m = 0.018 * a * a;
    cam.position.x += (Math.random() * 2 - 1) * m;
    cam.position.y += (Math.random() * 2 - 1) * m;
    cam.rotation.z += (Math.random() * 2 - 1) * 0.012 * a * a;
  }
  // 느린 기기면 화질을 단계적으로 낮춤 (해상도 → 그림자)
  adapt(dt) {
    const a = (this._adapt ||= { acc: 0, n: 0, level: 0, cool: 3 });
    a.cool -= dt;
    a.acc += dt; a.n++;
    if (a.acc < 2) return;
    const avg = a.acc / a.n;
    a.acc = 0; a.n = 0;
    if (a.cool > 0 || avg < (PHONE_DISPLAY ? 0.02 : 0.024) || a.level >= 3) return; // 폰은 50fps 밑이면 낮춤
    a.level++;
    a.cool = 3;
    const r = this.renderer;
    if (a.level === 1) r.setPixelRatio(Math.min(window.devicePixelRatio || 1, PHONE_DISPLAY ? 0.85 : 1.3));
    if (a.level === 2) r.setPixelRatio(PHONE_DISPLAY ? 0.8 : 1);
    if (a.level === 3) {
      this.scene.traverse((o) => { if (o.isDirectionalLight && o.shadow.map) { o.shadow.mapSize.set(1024, 1024); o.shadow.map.dispose(); o.shadow.map = null; } });
    }
  }
  resize() {
    const c = this.renderer.domElement;
    const w = c.clientWidth, h = c.clientHeight;
    if (c.width !== Math.floor(w * this.renderer.getPixelRatio()) || c.height !== Math.floor(h * this.renderer.getPixelRatio())) {
      this.renderer.setSize(w, h, false);
    }
    return [w, h];
  }
  setPaddle(i, p, q, visible = true) {
    const m = this.paddles[i];
    m.visible = visible;
    if (!visible) return;
    m.position.set(p[0], p[1], p[2]);
    m.quaternion.set(q[0], q[1], q[2], q[3]);
  }
  setBall(p, w, dt, visible = true) {
    this.ball.visible = visible;
    this.ball.position.set(p[0], p[1], p[2]);
    if (w && dt) {
      const a = Math.hypot(w[0], w[1], w[2]);
      if (a > 1e-3) {
        // 화면에서 너무 빠른 회전은 줄무늬처럼 보이므로 시각적으로만 제한
        const ang = Math.min(a * dt, 0.9);
        const dq = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(w[0] / a, w[1] / a, w[2] / a), ang);
        this.ball.quaternion.premultiply(dq);
      }
    }
  }
  // 능력 효과: opacity(투명 공), fire(불꽃 꼬리), decoys(분신 공 위치 2개)
  setBallFx(fx) {
    const op = fx ? fx.opacity : 1;
    this.ball.material.opacity = op;
    this.ball.castShadow = op > 0.5;
    this.decoys.forEach((d, k) => {
      const p = fx && fx.decoys && fx.decoys[k];
      d.visible = !!p;
      if (p) { d.position.set(p[0], p[1], p[2]); d.quaternion.copy(this.ball.quaternion); }
    });
    const fire = fx && fx.fire && this.ball.visible;
    if (!fire) { this.trailPts = []; for (const t of this.trail) t.visible = false; return; }
    this.trailPts.unshift(this.ball.position.clone());
    if (this.trailPts.length > this.trail.length) this.trailPts.pop();
    this.trail.forEach((t, k) => {
      const p = this.trailPts[k];
      t.visible = !!p;
      if (!p) return;
      const u = k / this.trail.length;
      t.position.copy(p);
      const sc = 0.14 * (1 - u * 0.7);
      t.scale.set(sc, sc, 1);
      t.material.opacity = 0.9 * (1 - u);
    });
  }
  setPaddleScale(i, k) { this.paddles[i].scale.setScalar(k); }
  // 분신 라켓: 진짜 라켓 자세 그대로 좌우(right 방향)로 off만큼
  setTwins(i, on, right = [1, 0, 0], off = 0.7) {
    const m = this.paddles[i];
    this.twins[i].forEach((g, k) => {
      g.visible = on && m.visible;
      if (!g.visible) return;
      const s = k === 0 ? 1 : -1;
      g.position.set(m.position.x + right[0] * off * s, m.position.y + right[1] * off * s, m.position.z + right[2] * off * s);
      g.quaternion.copy(m.quaternion);
      g.scale.copy(m.scale);
    });
  }
  setWall(i, on) { this.walls[i].visible = on; }
  // 플레이어 i 뒤에서 보는 3인칭 카메라
  _followCam(i, rootX, dt) {
    const side = i === 0 ? 1 : -1;
    const cam = this.cams[i];
    const s = (this.camState[i] ||= { x: 0 });
    s.x += (rootX * 0.5 - s.x) * Math.min(1, dt * 3);
    cam.position.set(s.x, 2.45, side * (HL + 3.35));
    cam.lookAt(s.x * 0.35, 0.7, -side * 0.85);
  }
  // 1인칭: 눈은 내 머리 위치를 부드럽게 따라가고, 보는 방향은 상대 쪽으로 고정(살짝 아래)
  _fpCam(i, eye, dt, aspect) {
    const side = i === 0 ? 1 : -1;
    const cam = this.cams[i];
    const s = (this.fpState[i] ||= { p: eye.slice() });
    const k = 1 - Math.exp(-dt / 0.08);
    s.p = s.p.map((v, j) => v + (eye[j] - v) * k);
    cam.position.set(s.p[0], s.p[1], s.p[2]);
    const dx = s.p[0] * 0.35 - s.p[0], dz = -side * 1.2 - s.p[2];
    const hd = Math.hypot(dx, dz);
    const pitch = ((aspect < 0.8 ? 30 : aspect < 1.2 ? 24 : 25 + (76 - fpFov(aspect)) * 0.3) * Math.PI) / 180;
    cam.lookAt(s.p[0] + dx, s.p[1] - Math.tan(pitch) * hd, s.p[2] + dz);
  }
  render(views, dt) {
    this._fx(dt);
    const [W, H] = this.resize();
    const r = this.renderer;
    for (const v of views) {
      const x = Math.round(v.rect[0] * W), y = Math.round(v.rect[1] * H);
      const w = Math.round(v.rect[2] * W), h = Math.round(v.rect[3] * H);
      r.setViewport(x, y, w, h);
      r.setScissor(x, y, w, h);
      let cam, hid = null;
      this.table.visible = !v.mirror;
      if (v.orbit !== undefined) {
        cam = this.orbitCam;
        const a = v.orbit * 0.08 + 0.9;
        cam.position.set(Math.sin(a) * 5.6, 2.5, Math.cos(a) * 5.6);
        cam.lookAt(0, 0.75, 0);
      } else if (v.mirror) {
        // 거울처럼 보이게 장면 전체를 좌우 반전 (three.js가 면 방향도 맞춰 줌)
        cam = this.mirrorCam;
        const side = v.player === 0 ? 1 : -1;
        const c = v.center || [0, 1.0, side * (HL + 0.65)];
        this.scene.scale.x = -1;
        // 거울 카메라가 상대 쪽 끝에 있어서 상대 라켓·몸이 화면을 가림 → 이 칸에서만 숨김
        const o = 1 - v.player;
        hid = [this.avatars[o].group, this.paddles[o], ...this.twins[o]].filter((m) => m.visible);
        for (const m of hid) m.visible = false;
        this.scene.updateMatrixWorld(true);
        cam.position.set(-c[0], 1.3, c[2] - side * 3.6);
        cam.lookAt(-c[0], 0.95, c[2]);
      } else if (v.replay) {
        // 리플레이: 탁구대 옆 중계 카메라, 공을 따라 부드럽게
        cam = this.orbitCam;
        const s = (this.replayCam ||= { z: v.ball[2] });
        s.z += (v.ball[2] * 0.6 - s.z) * Math.min(1, dt * 2);
        cam.position.set(3.6, 1.7, s.z);
        cam.lookAt(0, 0.9, s.z * 0.9);
      } else if (v.hero) {
        // 경기 끝: 이긴 사람 마네킹 주위를 천천히 돎
        cam = this.heroCam;
        const c = v.hero.center, a = v.hero.angle, D = v.hero.dist || 4.2;
        // 점수판이 화면 아래를 덮으니, 사람이 화면 위쪽에 오게 조금 아래를 봄
        cam.position.set(c[0] + Math.sin(a) * D, c[1] + (v.hero.lift ?? 0.1), c[2] + Math.cos(a) * D);
        // shift: 보는 점을 카메라 기준 왼쪽으로 옮겨 사람이 화면 오른쪽에 오게
        const sh = v.hero.shift || 0;
        cam.lookAt(c[0] - Math.cos(a) * sh, c[1] - (v.hero.drop ?? 0.62), c[2] + Math.sin(a) * sh);
      } else if (v.fp) {
        cam = this.cams[v.player];
        this._fpCam(v.player, v.eye, dt, w / h);
        this._applyShake(v.player, cam);
        this.avatars[v.player].parts.head.visible = false; // 내 머리만 숨김
      } else {
        cam = this.cams[v.player];
        this._followCam(v.player, v.rootX || 0, dt);
        this._applyShake(v.player, cam);
      }
      // 메테오: 높이 뜬 공을 살짝 올려다봄
      if (v.lookUp && cam === this.cams[v.player]) cam.rotateX(v.lookUp * 0.17);
      // 컷인: 이 선수 시점에서 공 옆으로 다가갔다가 돌아옴 (w = 0~1)
      if (v.cine && v.cine.w > 0) {
        const base = cam, cc = this.cineCam, k = v.cine;
        const B = new THREE.Vector3(...k.ball);
        const d = new THREE.Vector3(k.vel[0], 0, k.vel[2]);
        if (d.lengthSq() < 1e-4) d.set(0, 0, -1); else d.normalize();
        const side = new THREE.Vector3(d.z, 0, -d.x);
        if (side.dot(new THREE.Vector3().subVectors(base.position, B)) < 0) side.negate();
        const dist = 1.0 - 0.28 * k.dolly;
        const P = B.clone().addScaledVector(side, dist * 0.85).addScaledVector(d, -dist * 0.5).add(new THREE.Vector3(0, 0.2, 0));
        cc.position.copy(P);
        cc.lookAt(B);
        const q = cc.quaternion.clone();
        cc.position.lerpVectors(base.position, P, k.w);
        cc.quaternion.slerpQuaternions(base.quaternion, q, k.w);
        cc.fov = (v.fp ? fpFov(w / h) : w / h < 0.8 ? 76 : w / h < 1.2 ? 58 : 48) * (1 - k.w) + 40 * k.w;
        cam = cc;
        if (v.fp && k.w > 0.3) this.avatars[v.player].parts.head.visible = true;
      }
      if (this.clock.visible) this.clock.quaternion.copy(cam.quaternion);
      cam.aspect = w / h;
      if (v.cine && v.cine.w > 0) { /* fov는 위에서 */ } else if (v.hero) cam.fov = w / h < 0.8 ? 60 : 38;
      else if (v.fp) cam.fov = fpFov(w / h);
      else if (v.replay) cam.fov = w / h < 0.8 ? 80 : 50;
      else if (cam === this.mirrorCam) cam.fov = w / h < 0.9 ? 34 / Math.max(0.45, w / h) * 0.9 : 34; // 좁은 칸이면 팔 벌려도 다 보이게
      else cam.fov = cam === this.orbitCam ? 40 : (w / h < 0.8 ? 76 : w / h < 1.2 ? 58 : 48);
      cam.updateProjectionMatrix();
      // 안개(능력): 이 선수 화면만 네트 너머가 뿌옇게
      const fog = this.scene.fog;
      if (v.fog && fog) { const dz = Math.abs(cam.position.z); fog.near = Math.max(0.5, dz - 0.25); fog.far = fog.near + 1.7; }
      r.render(this.scene, cam);
      if (v.fog && fog) { fog.near = 9; fog.far = 26; }
      if (this.scene.scale.x !== 1) { this.scene.scale.x = 1; this.scene.updateMatrixWorld(true); }
      if (v.fp) this.avatars[v.player].parts.head.visible = true;
      if (hid) for (const m of hid) m.visible = true;
    }
  }
}
