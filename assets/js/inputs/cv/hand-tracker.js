/**
 * Integración con MediaPipe Tasks Vision (@mediapipe/tasks-vision@0.10.14) portado de 5.1.
 * Renderiza 21 landmarks anatómicos sobre <canvas> y ejecuta inferencia 100 % local en navegador.
 */

import { MEDIAPIPE_CONFIG, resolvePhysicalHandedness } from "./gesture-engine.js?v=22";

const HAND_CONNECTIONS = Object.freeze([
  [0, 1], [1, 2], [2, 3], [3, 4],
  [0, 5], [5, 6], [6, 7], [7, 8],
  [5, 9], [9, 10], [10, 11], [11, 12],
  [9, 13], [13, 14], [14, 15], [15, 16],
  [13, 17], [17, 18], [18, 19], [19, 20],
  [0, 17]
]);

function getLandmarkGroupColor(index) {
  if (index === 0) return "#f59e0b";
  if (index <= 4) return "#f472b6";
  if (index <= 8) return "#22d3ee";
  if (index <= 12) return "#34d399";
  if (index <= 16) return "#a78bfa";
  return "#fb7185";
}

export class HandTracker {
  constructor() {
    this.handLandmarker = null;
    this.delegateUsed = null;
    this.preferCpu = false;
    this.loadingPromise = null;

    this.rafId = null;
    this.running = false;
    this._loopToken = 0;
    this.lastVideoTime = -1;
    this.lastTimestampMs = 0;
    this.lastProcessedWallMs = 0;
    this.maxFps = 30;
  }

  isReady() {
    return Boolean(this.handLandmarker);
  }

  setMaxFps(maxFps) {
    const parsed = Number(maxFps);
    if (Number.isFinite(parsed) && parsed >= 5 && parsed <= 60) {
      this.maxFps = parsed;
    }
  }

  async init({ onStatus = null, forceCpu = false } = {}) {
    if (forceCpu) {
      this.preferCpu = true;
    }
    if (this.handLandmarker && !(this.preferCpu && this.delegateUsed !== "CPU")) {
      return { delegate: this.delegateUsed };
    }
    if (this.loadingPromise) {
      return this.loadingPromise;
    }

    const useCpuOnly = Boolean(forceCpu || this.preferCpu);

    this.loadingPromise = (async () => {
      onStatus?.(`Cargando MediaPipe @${MEDIAPIPE_CONFIG.VERSION}...`);
      const visionModule = await import(MEDIAPIPE_CONFIG.VISION_BUNDLE_URL);
      const { FilesetResolver, HandLandmarker } = visionModule;

      const fileset = await FilesetResolver.forVisionTasks(MEDIAPIPE_CONFIG.WASM_URL);
      const baseOptionsCommon = { modelAssetPath: MEDIAPIPE_CONFIG.MODEL_URL };
      const sharedConfig = {
        runningMode: "VIDEO",
        numHands: MEDIAPIPE_CONFIG.NUM_HANDS,
        minHandDetectionConfidence: MEDIAPIPE_CONFIG.MIN_DETECTION_CONFIDENCE,
        minHandPresenceConfidence: MEDIAPIPE_CONFIG.MIN_PRESENCE_CONFIDENCE,
        minTrackingConfidence: MEDIAPIPE_CONFIG.MIN_TRACKING_CONFIDENCE
      };

      if (useCpuOnly) {
        onStatus?.("Inicializando HandLandmarker (CPU)...");
        this.handLandmarker = await HandLandmarker.createFromOptions(fileset, {
          baseOptions: { ...baseOptionsCommon, delegate: "CPU" },
          ...sharedConfig
        });
        this.delegateUsed = "CPU";
        return { delegate: this.delegateUsed };
      }

      try {
        onStatus?.("Inicializando HandLandmarker (GPU)...");
        this.handLandmarker = await HandLandmarker.createFromOptions(fileset, {
          baseOptions: { ...baseOptionsCommon, delegate: "GPU" },
          ...sharedConfig
        });
        this.delegateUsed = "GPU";
      } catch (gpuError) {
        this.preferCpu = true;
        onStatus?.(`GPU no disponible (${gpuError?.message ?? "fallback"}); usando CPU...`);
        this.handLandmarker = await HandLandmarker.createFromOptions(fileset, {
          baseOptions: { ...baseOptionsCommon, delegate: "CPU" },
          ...sharedConfig
        });
        this.delegateUsed = "CPU";
      }

      return { delegate: this.delegateUsed };
    })();

    try {
      return await this.loadingPromise;
    } catch (err) {
      this.loadingPromise = null;
      throw err;
    }
  }

  startLoop({ videoEl, canvasEl, onFrame, onError, onDelegateFallback = null }) {
    this.stopLoop();
    if (!this.handLandmarker) {
      throw new Error("HandLandmarker no está inicializado.");
    }

    const loopToken = ++this._loopToken;
    this.running = true;
    this.lastVideoTime = -1;
    this.lastProcessedWallMs = 0;

    const ctx = canvasEl.getContext("2d");

    const tick = () => {
      if (!this.running || loopToken !== this._loopToken) return;

      try {
        if (videoEl.readyState >= 2 && videoEl.videoWidth > 0 && videoEl.videoHeight > 0) {
          if (canvasEl.width !== videoEl.videoWidth || canvasEl.height !== videoEl.videoHeight) {
            canvasEl.width = videoEl.videoWidth;
            canvasEl.height = videoEl.videoHeight;
          }

          const now = performance.now();
          const minIntervalMs = 1000 / this.maxFps;
          const timeOk = now - this.lastProcessedWallMs >= minIntervalMs;
          const newFrame = videoEl.currentTime !== this.lastVideoTime;

          if (newFrame && timeOk) {
            this.lastVideoTime = videoEl.currentTime;
            this.lastProcessedWallMs = now;

            const monotonicTs = now > this.lastTimestampMs ? now : this.lastTimestampMs + 0.1;
            this.lastTimestampMs = monotonicTs;

            const rawResult = this.handLandmarker.detectForVideo(videoEl, monotonicTs);
            const hands = this.normalizeResult(rawResult);
            onFrame?.({ hands, rawResult, nowMs: monotonicTs, ctx, canvasEl });
          }
        }
      } catch (err) {
        if (this.delegateUsed === "GPU") {
          this.dispose();
          this.preferCpu = true;
          const fallbackToken = this._loopToken;
          onDelegateFallback?.({
            phase: "retrying",
            message: "GPU WebGL falló en inferencia; cambiando a CPU..."
          });
          this.init({ forceCpu: true })
            .then(() => {
              if (fallbackToken !== this._loopToken) return;
              onDelegateFallback?.({ phase: "ready", delegate: "CPU" });
              this.startLoop({ videoEl, canvasEl, onFrame, onError, onDelegateFallback });
            })
            .catch((cpuErr) => {
              if (fallbackToken !== this._loopToken) return;
              onError?.(cpuErr);
            });
          return;
        }
        this.stopLoop();
        onError?.(err);
        return;
      }

      if (this.running && loopToken === this._loopToken) {
        this.rafId = window.requestAnimationFrame(tick);
      }
    };

    this.rafId = window.requestAnimationFrame(tick);
  }

  stopLoop() {
    this._loopToken += 1;
    this.running = false;
    if (this.rafId !== null) {
      window.cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
  }

  normalizeResult(rawResult) {
    const landmarksList = rawResult?.landmarks ?? [];
    const handednessList = rawResult?.handedness ?? [];

    return landmarksList.map((landmarks, idx) => {
      const cat = handednessList[idx]?.[0] ?? null;
      return {
        landmarks,
        handedness: cat?.categoryName ?? cat?.displayName ?? "Unknown",
        handednessScore: typeof cat?.score === "number" ? cat.score : null
      };
    });
  }

  drawOverlay(ctx, width, height, {
    hands = [],
    mirrorMode = true,
    invertHandedness = false,
    showLandmarkIds = false
  } = {}) {
    ctx.clearRect(0, 0, width, height);

    const projectX = (x) => (mirrorMode ? (1 - x) * width : x * width);
    const projectY = (y) => y * height;

    for (const hand of hands) {
      const lms = hand.landmarks;
      if (!Array.isArray(lms) || lms.length < 21) continue;

      const physicalRole = resolvePhysicalHandedness(hand.handedness, { invertHandedness });

      ctx.lineWidth = 2.2;
      ctx.strokeStyle = physicalRole === "LEFT" ? "rgba(56, 189, 248, 0.85)" : "rgba(52, 211, 153, 0.85)";
      for (const [startIdx, endIdx] of HAND_CONNECTIONS) {
        const a = lms[startIdx];
        const b = lms[endIdx];
        ctx.beginPath();
        ctx.moveTo(projectX(a.x), projectY(a.y));
        ctx.lineTo(projectX(b.x), projectY(b.y));
        ctx.stroke();
      }

      ctx.save();
      ctx.setLineDash([5, 4]);
      ctx.strokeStyle = "#f59e0b";
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(projectX(lms[0].x), projectY(lms[0].y));
      ctx.lineTo(projectX(lms[9].x), projectY(lms[9].y));
      ctx.stroke();

      ctx.strokeStyle = "#f472b6";
      ctx.beginPath();
      ctx.moveTo(projectX(lms[4].x), projectY(lms[4].y));
      ctx.lineTo(projectX(lms[8].x), projectY(lms[8].y));
      ctx.stroke();
      ctx.restore();

      if (physicalRole === "LEFT") {
        ctx.save();
        ctx.strokeStyle = "#38bdf8";
        ctx.lineWidth = 3;
        ctx.beginPath();
        ctx.moveTo(projectX(lms[5].x), projectY(lms[5].y));
        ctx.lineTo(projectX(lms[8].x), projectY(lms[8].y));
        ctx.stroke();
        ctx.restore();
      }

      for (let i = 0; i < 21; i += 1) {
        const pt = lms[i];
        const px = projectX(pt.x);
        const py = projectY(pt.y);
        ctx.fillStyle = getLandmarkGroupColor(i);
        ctx.beginPath();
        ctx.arc(px, py, i === 0 || i === 4 || i === 8 || i === 9 ? 5 : 3.4, 0, Math.PI * 2);
        ctx.fill();

        if (showLandmarkIds) {
          ctx.font = "11px monospace";
          ctx.fillStyle = "#f8fafc";
          ctx.fillText(String(i), px + 6, py - 4);
        }
      }

      const wristX = projectX(lms[0].x);
      const wristY = projectY(lms[0].y);
      const roleLabel =
        physicalRole === "LEFT"
          ? "Izq (Desplaz.)"
          : physicalRole === "RIGHT"
            ? "Der (Brazo/Aux)"
            : "Lateralidad ?";

      ctx.font = "600 12px system-ui, sans-serif";
      const textWidth = ctx.measureText(roleLabel).width;
      const boxX = Math.max(6, Math.min(width - textWidth - 16, wristX - textWidth / 2));
      const boxY = Math.max(24, Math.min(height - 8, wristY + 22));

      ctx.fillStyle = "rgba(15, 23, 42, 0.85)";
      ctx.fillRect(boxX - 5, boxY - 14, textWidth + 10, 20);
      ctx.strokeStyle = physicalRole === "LEFT" ? "#38bdf8" : "#34d399";
      ctx.lineWidth = 1;
      ctx.strokeRect(boxX - 5, boxY - 14, textWidth + 10, 20);
      ctx.fillStyle = "#f8fafc";
      ctx.fillText(roleLabel, boxX, boxY);
    }
  }

  dispose() {
    this.stopLoop();
    if (this.handLandmarker) {
      try {
        this.handLandmarker.close();
      } catch {
        // ignorar
      }
      this.handLandmarker = null;
    }
    this.loadingPromise = null;
  }
}
