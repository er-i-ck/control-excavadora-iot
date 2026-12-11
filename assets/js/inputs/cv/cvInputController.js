/**
 * Controlador de entrada por Visión Artificial (cvInputController.js).
 * Integra CameraManager + HandTracker + classifyFrame con filtro de estabilidad 250 ms,
 * pérdida/conflicto 200 ms -> PARAR (5) y ambos puños 0 ms -> PARAR (5), bajo el ControlArbitrator.
 */

import { CONFIG } from "../../config.js?v=22";
import { INPUT_SOURCES } from "../controlArbitrator.js?v=22";
import { CameraManager } from "./camera.js?v=22";
import { HandTracker } from "./hand-tracker.js?v=22";
import {
  COMMAND_CODES,
  CONTINUOUS_COMMAND_CODES,
  CV_DEFAULT_THRESHOLDS,
  KNOWN_CATALOG,
  classifyFrame,
  createNeutralCalibration
} from "./gesture-engine.js?v=22";

const CONTINUOUS_SET = new Set(CONTINUOUS_COMMAND_CODES);

export class CvInputController {
  constructor({ arbitrator, sessionStore = null, onStatusUpdate = null } = {}) {
    this.arbitrator = arbitrator;
    this.sessionStore = sessionStore;
    this.onStatusUpdate = typeof onStatusUpdate === "function" ? onStatusUpdate : null;

    this.camera = new CameraManager();
    this.tracker = new HandTracker();

    this.videoEl = null;
    this.canvasEl = null;
    this.running = false;
    this._starting = false;
    this._startToken = 0;
    this.mirrorMode = true;
    this.invertHandedness = false;
    this.calibration = null;
    this.lastHands = [];

    this.activeCommandCode = null;
    this.lastDispatchedGestureId = null;
    this.candidate = null;
    this.lossOrAmbiguitySinceMs = null;
    this.stopGestureLatched = false;
    this.requireNeutralAfterStop = false;
    this.statusText = "Cámara apagada";
    this.detectedLabel = "Sin actividad";
    this.delegateUsed = "—";
  }

  bindElements({ videoEl, canvasEl }) {
    this.videoEl = videoEl;
    this.canvasEl = canvasEl;
    this._syncMirrorCss();
  }

  setMirrorMode(enabled) {
    this.mirrorMode = Boolean(enabled);
    this._syncMirrorCss();
    this._emitStatus();
  }

  setInvertHandedness(enabled) {
    this.invertHandedness = Boolean(enabled);
    this._emitStatus();
  }

  _syncMirrorCss() {
    if (this.videoEl) {
      this.videoEl.style.transform = this.mirrorMode ? "scaleX(-1)" : "none";
    }
  }

  calibrateNeutral() {
    if (!this.running) {
      this.statusText = "Activa la cámara antes de calibrar.";
      this._emitStatus();
      return false;
    }
    this.calibration = createNeutralCalibration(this.lastHands, {
      mirrorMode: this.mirrorMode,
      invertHandedness: this.invertHandedness
    });
    this.statusText = "Posición neutral calibrada";
    this._emitStatus();
    return true;
  }

  hasActiveMotion() {
    return CONTINUOUS_SET.has(this.activeCommandCode);
  }

  async startCamera() {
    if (!this.videoEl || !this.canvasEl) {
      throw new Error("Elementos video/canvas de CV no vinculados.");
    }
    if (this._starting || this.running) {
      return;
    }
    this._starting = true;
    const myToken = ++this._startToken;

    try {
      if (!this.arbitrator.isSourceActive(INPUT_SOURCES.CV)) {
        await this.arbitrator.setActiveSource(INPUT_SOURCES.CV, { reason: "INICIO_CAMARA_CV" });
      }
      if (myToken !== this._startToken || !this.arbitrator.isSourceActive(INPUT_SOURCES.CV)) {
        return;
      }

      this.statusText = "Abriendo cámara...";
      this._emitStatus();

      await this.camera.start(this.videoEl, this.canvasEl, {
        onTrackEnded: () => {
          this.stopCamera("CAMARA_DESCONECTADA").catch(() => {});
        }
      });

      if (myToken !== this._startToken || !this.arbitrator.isSourceActive(INPUT_SOURCES.CV)) {
        this.camera.stop();
        return;
      }

      const initRes = await this.tracker.init({
        onStatus: (msg) => {
          if (myToken === this._startToken) {
            this.statusText = msg;
            this._emitStatus();
          }
        }
      });

      if (myToken !== this._startToken || !this.arbitrator.isSourceActive(INPUT_SOURCES.CV)) {
        this.camera.stop();
        return;
      }

      this.delegateUsed = initRes.delegate || "CPU";
      this.running = true;
      this._resetFilters();
      this.statusText = `Cámara activa (${this.delegateUsed}) · Estabilidad 250 ms`;
      this._emitStatus();

      this.tracker.startLoop({
        videoEl: this.videoEl,
        canvasEl: this.canvasEl,
        onFrame: ({ hands, nowMs, ctx, canvasEl }) => this._onFrame({ hands, nowMs, ctx, canvasEl }),
        onDelegateFallback: (info) => {
          if (info?.phase === "ready") {
            this.delegateUsed = info.delegate || "CPU";
            this.statusText = `Cámara activa (${this.delegateUsed}) · Fallback GPU→CPU`;
          } else if (info?.message) {
            this.statusText = info.message;
          }
          this._emitStatus();
        },
        onError: (err) => {
          this.statusText = `Error MediaPipe: ${err?.message || err}`;
          this.stopCamera("ERROR_MEDIAPIPE").catch(() => {});
        }
      });
    } catch (err) {
      this.running = false;
      this.tracker.stopLoop();
      this.camera.stop();
      this._resetFilters();
      this.statusText = `Error cámara/CV: ${err?.message || err}`;
      this.detectedLabel = "Sin actividad";
      this._emitStatus();
      throw err;
    } finally {
      this._starting = false;
    }
  }

  async stopCamera(reason = "DETENIDA", { suppressStop = false } = {}) {
    this._startToken += 1;
    const hadMotion = CONTINUOUS_SET.has(this.activeCommandCode);
    this.running = false;
    this.tracker.stopLoop();
    this.camera.stop();
    this._resetFilters();
    this.activeCommandCode = null;
    this.lastDispatchedGestureId = null;
    this.lastHands = [];
    this.statusText = `Cámara detenida (${reason})`;
    this.detectedLabel = "Sin actividad";
    this._emitStatus();

    if (!suppressStop && hadMotion && this.arbitrator.isSourceActive(INPUT_SOURCES.CV)) {
      await this.arbitrator
        .dispatchFromSource(INPUT_SOURCES.CV, COMMAND_CODES.PARAR, {
          origin: CONFIG.ORIGENES.CV,
          label: `PARAR (${reason})`
        })
        .catch(() => {});
    }
  }

  async deactivate(reason = "CAMBIO_FUENTE", { suppressStop = false } = {}) {
    this._startToken += 1;
    if (this.running || this._starting || this.camera.isActive()) {
      await this.stopCamera(reason, { suppressStop });
    } else {
      this._resetFilters();
    }
  }

  onEmergencyStop() {
    this._resetFilters();
    this.requireNeutralAfterStop = true;
    this.activeCommandCode = COMMAND_CODES.PARAR;
    this.lastDispatchedGestureId = "PARAR";
    this.detectedLabel = "PARAR prioritario (vuelve a neutral)";
    this._emitStatus();
  }

  _resetFilters() {
    this.candidate = null;
    this.lossOrAmbiguitySinceMs = null;
    this.stopGestureLatched = false;
    this.requireNeutralAfterStop = false;
  }

  _getAllowedCodes() {
    if (this.arbitrator.twinSync.isRealMode() && this.sessionStore?.getAllowedCommandCodes) {
      return this.sessionStore.getAllowedCommandCodes();
    }
    return CONFIG.VALID_COMMAND_CODES;
  }

  _onFrame({ hands, nowMs, ctx, canvasEl }) {
    if (!this.running || !this.arbitrator.isSourceActive(INPUT_SOURCES.CV)) {
      return;
    }

    this.lastHands = hands;
    this.tracker.drawOverlay(ctx, canvasEl.width, canvasEl.height, {
      hands,
      mirrorMode: this.mirrorMode,
      invertHandedness: this.invertHandedness,
      showLandmarkIds: false
    });

    const result = classifyFrame({
      hands,
      calibration: this.calibration,
      config: {
        mirrorMode: this.mirrorMode,
        invertHandedness: this.invertHandedness,
        allowedCodes: this._getAllowedCodes()
      },
      previousGestureId: this.lastDispatchedGestureId
    });

    this.detectedLabel = result.label || result.gestureId;

    // 1. Parada 0 ms ante ambos puños cerrados
    if (result.immediateStop) {
      if (!this.stopGestureLatched) {
        this.stopGestureLatched = true;
        this.requireNeutralAfterStop = true;
        this.candidate = null;
        this.activeCommandCode = COMMAND_CODES.PARAR;
        this.lastDispatchedGestureId = "PARAR";
        this.arbitrator
          .dispatchFromSource(INPUT_SOURCES.CV, COMMAND_CODES.PARAR, {
            origin: CONFIG.ORIGENES.CV,
            label: "PARAR (Ambos puños 0 ms)"
          })
          .catch(() => {});
      }
      this._emitStatus();
      return;
    }

    // 2. Pérdida de seguimiento o conflicto 200 ms -> PARAR (5)
    if (result.trackingLost || result.ambiguous) {
      this.candidate = null;
      if (this.lossOrAmbiguitySinceMs === null) {
        this.lossOrAmbiguitySinceMs = nowMs;
      } else if (nowMs - this.lossOrAmbiguitySinceMs >= CV_DEFAULT_THRESHOLDS.lossTimeoutMs) {
        if (CONTINUOUS_SET.has(this.activeCommandCode)) {
          this.activeCommandCode = COMMAND_CODES.PARAR;
          this.lastDispatchedGestureId = "PARAR";
          this.arbitrator
            .dispatchFromSource(INPUT_SOURCES.CV, COMMAND_CODES.PARAR, {
              origin: CONFIG.ORIGENES.CV,
              label: result.ambiguous ? "PARAR (Conflicto gestos)" : "PARAR (Pérdida 200 ms)"
            })
            .catch(() => {});
        }
      }
      this._emitStatus();
      return;
    }

    this.lossOrAmbiguitySinceMs = null;

    if (result.gestureId === "NEUTRAL") {
      this.stopGestureLatched = false;
      this.requireNeutralAfterStop = false;
    }

    if (this.requireNeutralAfterStop) {
      this._emitStatus();
      return;
    }

    // 3. Filtro temporal de estabilidad (250 ms)
    const gestureId = result.gestureId || "NEUTRAL";
    const commandCode = result.commandCode ?? null;

    if (!this.candidate || this.candidate.gestureId !== gestureId) {
      this.candidate = { gestureId, commandCode, sinceMs: nowMs };
      this._emitStatus();
      return;
    }

    if (nowMs - this.candidate.sinceMs < CV_DEFAULT_THRESHOLDS.stabilityMs) {
      this._emitStatus();
      return;
    }

    if (gestureId === "NEUTRAL") {
      if (CONTINUOUS_SET.has(this.activeCommandCode)) {
        this.activeCommandCode = COMMAND_CODES.PARAR;
        this.lastDispatchedGestureId = "PARAR";
        this.arbitrator
          .dispatchFromSource(INPUT_SOURCES.CV, COMMAND_CODES.PARAR, {
            origin: CONFIG.ORIGENES.CV,
            label: "PARAR (Retorno a neutral CV)"
          })
          .catch(() => {});
      } else {
        this.activeCommandCode = null;
        this.lastDispatchedGestureId = "NEUTRAL";
      }
      this._emitStatus();
      return;
    }

    if (commandCode == null || commandCode === this.activeCommandCode) {
      this._emitStatus();
      return;
    }

    this.activeCommandCode = commandCode;
    this.lastDispatchedGestureId = gestureId;
    const entry = KNOWN_CATALOG[commandCode];
    this.arbitrator
      .dispatchFromSource(INPUT_SOURCES.CV, commandCode, {
        origin: CONFIG.ORIGENES.CV,
        label: `CV · ${entry?.label || gestureId}`,
        commandKey: gestureId
      })
      .catch(() => {});
    this._emitStatus();
  }

  getSnapshot() {
    return {
      running: this.running,
      delegateUsed: this.delegateUsed,
      statusText: this.statusText,
      detectedLabel: this.detectedLabel,
      activeCommandCode: this.activeCommandCode,
      calibrated: Boolean(this.calibration),
      mirrorMode: this.mirrorMode,
      invertHandedness: this.invertHandedness
    };
  }

  _emitStatus() {
    this.onStatusUpdate?.(this.getSnapshot());
  }
}
