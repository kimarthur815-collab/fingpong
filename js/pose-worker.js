// 자세 인식을 별도 스레드에서 (화면 그리기가 끊기지 않게)
import { FilesetResolver, PoseLandmarker } from '../vendor/mediapipe/vision_bundle.js';

let lm = null;
let fileset = null;
async function create(model, numPoses) {
  fileset ||= await FilesetResolver.forVisionTasks(new URL('../vendor/mediapipe/wasm', import.meta.url).href, true);
  const opts = (delegate) => ({
    baseOptions: { modelAssetPath: new URL(`../models/pose_landmarker_${model}.task`, import.meta.url).href, delegate },
    runningMode: 'VIDEO', numPoses,
    minPoseDetectionConfidence: 0.3, minPosePresenceConfidence: 0.3, minTrackingConfidence: 0.3, // 후하게
    canvas: new OffscreenCanvas(1, 1),
  });
  let next;
  try { next = await PoseLandmarker.createFromOptions(fileset, opts('GPU')); } catch (e) { next = await PoseLandmarker.createFromOptions(fileset, opts('CPU')); }
  if (lm) lm.close();
  lm = next;
}
self.onmessage = async (e) => {
  const d = e.data;
  try {
    if (d.type === 'init') { await create(d.model, d.numPoses); self.postMessage({ type: 'ready', model: d.model }); return; }
    if (d.type === 'numPoses') { if (lm) await lm.setOptions({ numPoses: d.numPoses }); return; }
    if (d.type === 'frame') {
      if (!lm) { d.bmp.close(); self.postMessage({ type: 'skip' }); return; }
      const t0 = performance.now();
      const r = lm.detectForVideo(d.bmp, d.t);
      d.bmp.close();
      const pack = (arr) => arr.map((p) => ({ x: p.x, y: p.y, z: p.z, visibility: p.visibility }));
      self.postMessage({
        type: 'result', tCam: d.tCam, ms: performance.now() - t0,
        poses: r.landmarks.map((l, k) => ({ lm: pack(l), wl: pack(r.worldLandmarks[k]) })),
      });
    }
  } catch (err) {
    self.postMessage({ type: 'error', message: String((err && err.message) || err) });
  }
};
