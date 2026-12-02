// 카메라 + MediaPipe 자세 인식. 두 명이면 화면 왼쪽/오른쪽으로 나눠 배정
import { FilesetResolver, PoseLandmarker } from '../vendor/mediapipe/vision_bundle.js';
import { PHONE_DISPLAY } from './device.js';

export class PoseTracker {
  constructor() {
    this.video = document.createElement('video');
    this.video.playsInline = true;
    this.video.muted = true;
    this.landmarker = null; // 메인 스레드 방식일 때
    this.worker = null; // 워커 방식일 때
    this.busy = false;
    this.numPoses = 1;
    this.lastVT = -1;
    this.inferMs = 0;
    this.model = PHONE_DISPLAY ? 'lite' : 'full'; // 폰은 가벼운 모델로 시작
    this.slowFrames = 0;
    this.result = null;
    this.fresh = false;
    this.frameTime = 0;
    this.ok = false;
  }
  async startCamera() {
    if (this.stream) return;
    this.stream = await navigator.mediaDevices.getUserMedia({
      audio: false,
      // 폰이 화면일 땐 앞 카메라를 낮은 해상도로 (인식은 256px로 줄여서 하므로 정확도 차이 거의 없음). 4:3 = 폰 카메라 센서 전체(가장 넓음)
      video: PHONE_DISPLAY
        ? { facingMode: 'user', width: { ideal: 640 }, height: { ideal: 480 }, frameRate: { ideal: 30 } }
        : { facingMode: 'user', width: { ideal: 1280 }, height: { ideal: 720 }, frameRate: { ideal: 30 } },
    });
    // 가능한 가장 넓게: 줌 최소 (지원하는 기기만)
    try {
      const track = this.stream.getVideoTracks()[0];
      const cap = track.getCapabilities ? track.getCapabilities() : {};
      if (cap.zoom && cap.zoom.min != null) await track.applyConstraints({ advanced: [{ zoom: cap.zoom.min }] });
    } catch (e) { /* 지원 안 함 */ }
    this.video.srcObject = this.stream;
    await this.video.play();
    if ('requestVideoFrameCallback' in this.video) {
      const cb = (now, meta) => {
        // 촬영 시각: 브라우저가 알려 주면 그대로, 아니면 표시 시각에서 카메라 지연(약 45ms)을 뺌
        this.frameTime = meta.captureTime || (meta.expectedDisplayTime || now) - 45;
        this.video.requestVideoFrameCallback(cb);
      };
      this.video.requestVideoFrameCallback(cb);
    }
  }
  async loadModel(model = this.model) {
    this.model = model;
    // 1) 워커 + GPU (화면이 안 끊김)
    if (typeof OffscreenCanvas !== 'undefined' && 'createImageBitmap' in window) {
      try {
        await this._initWorker(model);
        this.ok = true;
        return;
      } catch (e) {
        console.warn('pose worker unavailable, main thread fallback', e);
        if (this.worker) this.worker.terminate();
        this.worker = null;
      }
    }
    // 2) 메인 스레드
    const fs = await FilesetResolver.forVisionTasks(new URL('../vendor/mediapipe/wasm', import.meta.url).href, true);
    const opts = (delegate) => ({
      baseOptions: { modelAssetPath: new URL(`../models/pose_landmarker_${model}.task`, import.meta.url).href, delegate },
      runningMode: 'VIDEO', numPoses: this.numPoses,
      minPoseDetectionConfidence: 0.3, minPosePresenceConfidence: 0.3, minTrackingConfidence: 0.3, // 후하게
    });
    let lm;
    try { lm = await PoseLandmarker.createFromOptions(fs, opts('GPU')); } catch (e) { lm = await PoseLandmarker.createFromOptions(fs, opts('CPU')); }
    if (this.landmarker) this.landmarker.close();
    this.landmarker = lm;
    this.ok = true;
  }
  _initWorker(model) {
    return new Promise((resolve, reject) => {
      if (!this.worker) {
        this.worker = new Worker(new URL('./pose-worker.js' + new URL(import.meta.url).search, import.meta.url), { type: 'module' });
        this.worker.onmessage = (e) => this._onWorker(e.data);
        this.worker.onerror = (e) => { if (this._initReject) this._initReject(e); };
      }
      this._initResolve = resolve;
      this._initReject = reject;
      this.worker.postMessage({ type: 'init', model, numPoses: this.numPoses });
      setTimeout(() => { if (this._initReject) { this._initReject(new Error('timeout')); this._initReject = null; } }, 60000);
    });
  }
  _onWorker(d) {
    if (d.type === 'ready') { this._initReject = null; if (this._initResolve) this._initResolve(); this._initResolve = null; return; }
    if (d.type === 'error') {
      if (this._initReject) { this._initReject(new Error(d.message)); this._initReject = null; }
      this.busy = false;
      return;
    }
    this.busy = false;
    if (d.type !== 'result') return;
    this._note(d.ms);
    this.result = { poses: d.poses.map((p) => ({ ...p, cx: (p.lm[23].x + p.lm[24].x) / 2 })), tCam: d.tCam };
    this.fresh = true;
  }
  _note(ms) {
    this.inferMs = this.inferMs ? this.inferMs * 0.9 + ms * 0.1 : ms;
    // 너무 느리면 가벼운 모델로 (한 번만)
    // 워커면 그리기와 따로 돌아서 조금 더 버틸 수 있음
    const limit = this.worker ? 45 : 25;
    if (this.model === 'full' && this.inferMs > limit && ++this.slowFrames > 90) {
      this.slowFrames = -1e9;
      if (this.worker) this.worker.postMessage({ type: 'init', model: 'lite', numPoses: this.numPoses });
      else this.loadModel('lite');
      this.model = 'lite';
    }
  }
  async setNumPoses(n) {
    this.numPoses = n;
    if (this.worker) this.worker.postMessage({ type: 'numPoses', numPoses: n });
    if (this.landmarker) await this.landmarker.setOptions({ numPoses: n });
  }
  get aspect() { return (this.video.videoWidth || 16) / (this.video.videoHeight || 9); }
  _tCam(now) { return (this.frameTime && now - this.frameTime < 250 ? this.frameTime : now - 60) / 1000; }
  // 매 프레임 호출. 새 인식 결과가 있으면 돌려줌: { poses: [{lm, wl, cx}], tCam }
  update() {
    const v = this.video;
    if (!this.ok || v.readyState < 2) return null;
    const newFrame = v.currentTime !== this.lastVT;
    if (this.worker) {
      const now = performance.now();
      // 폰 화면은 인식을 초당 15번으로 제한 (라켓은 폰 센서로 바로 움직이니, 남는 힘으로 화면을 빠르게)
      if (newFrame && !this.busy && !(PHONE_DISPLAY && now - (this.lastStart || 0) < 66)) {
        this.lastVT = v.currentTime;
        this.busy = true;
        this.lastStart = now;
        const tCam = this._tCam(now);
        createImageBitmap(v).then((bmp) => {
          this.worker.postMessage({ type: 'frame', bmp, t: now, tCam }, [bmp]);
        }).catch(() => { this.busy = false; });
      }
      if (this.fresh) { this.fresh = false; return this.result; }
      return null;
    }
    if (!this.landmarker || !newFrame) return null;
    this.lastVT = v.currentTime;
    const t0 = performance.now();
    let res;
    try { res = this.landmarker.detectForVideo(v, t0); } catch (e) { return null; }
    this._note(performance.now() - t0);
    const poses = res.landmarks.map((lm, k) => ({ lm, wl: res.worldLandmarks[k], cx: (lm[23].x + lm[24].x) / 2 }));
    this.result = { poses, tCam: this._tCam(t0) };
    return this.result;
  }
}

// 사람 배정: 카메라는 거울이 아니므로 화면 오른쪽(x 큼)에 찍힌 사람이 실제로는 왼쪽에 선 사람 → 1P
export function assign(poses, nPlayers, prev) {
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
    out[poses[0].cx >= 0.5 ? 0 : 1] = poses[0];
  }
  return out;
}

// 확인 화면용: 카메라 영상 + 뼈대 그리기 (거울처럼 좌우 반전해서 보여줌)
const BONES = [[11, 12], [11, 13], [13, 15], [12, 14], [14, 16], [11, 23], [12, 24], [23, 24], [23, 25], [25, 27], [24, 26], [26, 28], [27, 31], [28, 32], [15, 19], [16, 20]];
export function drawPreview(ctx, tracker, colors, lanes) {
  const c = ctx.canvas, v = tracker.video;
  if (v.readyState < 2) return;
  ctx.save();
  ctx.translate(c.width, 0);
  ctx.scale(-1, 1);
  ctx.drawImage(v, 0, 0, c.width, c.height);
  ctx.fillStyle = 'rgba(8,10,14,0.35)';
  ctx.fillRect(0, 0, c.width, c.height);
  if (lanes === 2) {
    ctx.strokeStyle = 'rgba(255,255,255,0.5)';
    ctx.setLineDash([10, 10]);
    ctx.beginPath(); ctx.moveTo(c.width / 2, 0); ctx.lineTo(c.width / 2, c.height); ctx.stroke();
    ctx.setLineDash([]);
  }
  const r = tracker.result;
  if (r) {
    const asg = assign(r.poses, lanes);
    asg.forEach((p, k) => {
      if (!p) return;
      ctx.strokeStyle = colors[k];
      ctx.fillStyle = colors[k];
      ctx.lineWidth = 5;
      for (const [a, b] of BONES) {
        if ((p.lm[a].visibility ?? 1) < 0.3 || (p.lm[b].visibility ?? 1) < 0.3) continue;
        ctx.beginPath();
        ctx.moveTo(p.lm[a].x * c.width, p.lm[a].y * c.height);
        ctx.lineTo(p.lm[b].x * c.width, p.lm[b].y * c.height);
        ctx.stroke();
      }
      for (const k2 of [0, 11, 12, 13, 14, 15, 16, 23, 24, 25, 26, 27, 28]) {
        if ((p.lm[k2].visibility ?? 1) < 0.3) continue;
        ctx.beginPath();
        ctx.arc(p.lm[k2].x * c.width, p.lm[k2].y * c.height, 6, 0, Math.PI * 2);
        ctx.fill();
      }
    });
  }
  ctx.restore();
}
