/**
 * Motor de movimiento continuo del Gemelo Digital 3D (twin-motion.js).
 * - Integra por `delta` de tiempo en segundos en un único bucle requestAnimationFrame.
 * - Mapea los 13 códigos reales (1-9, 11-14; rechaza el 10).
 * - Aplica cinemática diferencial en orugas (L = 0.034 m) y límites seguros por plazo/ángulo.
 * - Separa `resetVisualPose()` de `resetCamera()`.
 */

import {
  COMMAND_CODES,
  COUPLED_ARM_KEYFRAMES,
  OFFICIAL_CODES,
  PIVOT_SPECS,
  TWIN_DIMENSIONS,
  TWIN_SPEEDS,
  clamp,
  computeCoupledArmAngles,
  createInitialTwinState,
  degToRad,
  isOfficialCommandCode,
  radToDeg
} from "./twin-kinematics.js?v=22";

export const DEFAULT_MOTION_CALIBRATION = Object.freeze({
  linearSpeed: TWIN_SPEEDS.LINEAR_SPEED_MPS,   // m/s para AVANZAR / RETROCEDER
  turnSpeed: 80,                               // deg/s para giro diferencial DIAG_IZQ / DIAG_DER
  turretSpeed: TWIN_SPEEDS.TURRET_SPEED_DPS,   // deg/s para GIRAR_IZQUIERDA / GIRAR_DERECHA
  armSpeed: TWIN_SPEEDS.ARM_COUPLED_SPEED_UPS  // u/s [0..1] para GRUA_SUBIR / GRUA_BAJAR
});

export const COMMAND_MOTION_SPECS = Object.freeze({
  1: Object.freeze({ code: 1, key: "AVANZAR", joint: "chassis+tracks", direction: 1, continuous: true, defaultDurationMs: 4000, minDurationMs: 100, maxDurationMs: 10000 }),
  2: Object.freeze({ code: 2, key: "RETROCEDER", joint: "chassis+tracks", direction: -1, continuous: true, defaultDurationMs: 4000, minDurationMs: 100, maxDurationMs: 10000 }),
  3: Object.freeze({ code: 3, key: "GIRAR_IZQUIERDA", joint: "turret_pivot", direction: 1, continuous: true, defaultDurationMs: 3000, minDurationMs: 100, maxDurationMs: 10000 }),
  4: Object.freeze({ code: 4, key: "GIRAR_DERECHA", joint: "turret_pivot", direction: -1, continuous: true, defaultDurationMs: 3000, minDurationMs: 100, maxDurationMs: 10000 }),
  5: Object.freeze({ code: 5, key: "PARAR", joint: "all", direction: 0, continuous: false, defaultDurationMs: 0, minDurationMs: 0, maxDurationMs: 0 }),
  6: Object.freeze({ code: 6, key: "GRUA_SUBIR", joint: "boom_stick_bucket", direction: 1, continuous: true, defaultDurationMs: 2600, minDurationMs: 100, maxDurationMs: 10000 }),
  7: Object.freeze({ code: 7, key: "GRUA_BAJAR", joint: "boom_stick_bucket", direction: -1, continuous: true, defaultDurationMs: 2600, minDurationMs: 100, maxDurationMs: 10000 }),
  8: Object.freeze({ code: 8, key: "DIAG_IZQ", joint: "differential_tracks", direction: 1, continuous: true, defaultDurationMs: 3000, minDurationMs: 100, maxDurationMs: 10000 }),
  9: Object.freeze({ code: 9, key: "DIAG_DER", joint: "differential_tracks", direction: -1, continuous: true, defaultDurationMs: 3000, minDurationMs: 100, maxDurationMs: 10000 }),
  11: Object.freeze({ code: 11, key: "SONIDO", joint: "audio_synth", direction: 0, continuous: false, defaultDurationMs: 0, minDurationMs: 0, maxDurationMs: 0 }),
  12: Object.freeze({ code: 12, key: "ENCENDER", joint: "power_system", direction: 1, continuous: false, defaultDurationMs: 0, minDurationMs: 0, maxDurationMs: 0 }),
  13: Object.freeze({ code: 13, key: "APAGAR", joint: "power_system", direction: -1, continuous: false, defaultDurationMs: 0, minDurationMs: 0, maxDurationMs: 0 }),
  14: Object.freeze({ code: 14, key: "LUZ", joint: "cab_led", direction: 0, continuous: false, defaultDurationMs: 0, minDurationMs: 0, maxDurationMs: 0 })
});

function nowMonotonicMs() {
  return typeof performance !== "undefined" && typeof performance.now === "function"
    ? performance.now()
    : Date.now();
}

export class TwinMotionEngine {
  constructor({
    calibration = {},
    enableAudio = true,
    onTelemetry = null,
    onMotionStopped = null
  } = {}) {
    this.state = createInitialTwinState();
    this.calibration = {
      ...DEFAULT_MOTION_CALIBRATION,
      ...calibration
    };
    this.enableAudio = Boolean(enableAudio);
    this.onTelemetry = typeof onTelemetry === "function" ? onTelemetry : null;
    this.onMotionStopped = typeof onMotionStopped === "function" ? onMotionStopped : null;

    this.viewer = null;
    this.containerEl = null;
    this.audioArmedByUser = false;

    this.rafId = null;
    this.lastFrameMs = 0;
    this.fpsAccum = 0;
    this.fpsFrames = 0;
    this.fpsValue = 60;

    this.activeMotionDeadlineMs = null;
    this.activeAuthorizedDurationMs = 0;
    this.lastStopReason = "INICIAL";
    this.lastAppliedOrigin = "INICIAL";
    this.pendingWssReceivedAtMs = null;
    this.lastWssToRenderLatencyMs = null;
    this.visualResetNotice = null;
    this._lastTelemetryEmitMs = -Infinity;
    this._lastEmittedFps = this.fpsValue;
    this._lastEmittedMotionCode = this.state.activeMotionCode;
  }

  async mount(containerEl, { enableAudio = this.enableAudio } = {}) {
    if (!containerEl) {
      throw new Error("TwinMotionEngine.mount requiere un elemento contenedor.");
    }
    this.containerEl = containerEl;
    this.enableAudio = Boolean(enableAudio);

    const { ExcavatorTwinViewer } = await import("./twin-model.js?v=22");
    this.viewer = new ExcavatorTwinViewer(containerEl, {
      enableAudio: this.enableAudio
    });
    this.viewer.mount();
    this.viewer.syncExternalState(this.state, { audioArmed: this.audioArmedByUser });
    this.viewer.renderOnce(this.fpsValue);
    this._emitTelemetry();
    return this.getTelemetry();
  }

  start() {
    if (this.rafId !== null || typeof window === "undefined") return;
    this.lastFrameMs = nowMonotonicMs();

    const loop = (nowMs) => {
      this.rafId = window.requestAnimationFrame(loop);
      const dtSec = Math.min(0.05, Math.max(0, (nowMs - this.lastFrameMs) / 1000));
      this.lastFrameMs = nowMs;

      this.fpsAccum += dtSec;
      this.fpsFrames += 1;
      if (this.fpsAccum >= 0.4) {
        this.fpsValue = Math.round(this.fpsFrames / this.fpsAccum);
        this.fpsAccum = 0;
        this.fpsFrames = 0;
      }

      this.step(dtSec, nowMs);
    };

    this.rafId = window.requestAnimationFrame(loop);
  }

  stop() {
    if (this.rafId !== null && typeof window !== "undefined") {
      window.cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
  }

  resize() {
    if (!this.viewer) return;
    this.viewer.resize();
    this.viewer.renderOnce(this.fpsValue);
  }

  getCalibration() {
    return { ...this.calibration };
  }

  setCalibration(partial = {}) {
    if (Number.isFinite(Number(partial.linearSpeed))) {
      this.calibration.linearSpeed = clamp(Number(partial.linearSpeed), 0.01, 0.25);
    }
    if (Number.isFinite(Number(partial.turnSpeed))) {
      this.calibration.turnSpeed = clamp(Number(partial.turnSpeed), 10, 240);
    }
    if (Number.isFinite(Number(partial.turretSpeed))) {
      this.calibration.turretSpeed = clamp(Number(partial.turretSpeed), 10, 180);
    }
    if (Number.isFinite(Number(partial.armSpeed))) {
      this.calibration.armSpeed = clamp(Number(partial.armSpeed), 0.1, 1.5);
    }
    this._emitTelemetry();
    return this.getCalibration();
  }

  resetCalibration() {
    this.calibration = { ...DEFAULT_MOTION_CALIBRATION };
    this._emitTelemetry();
    return this.getCalibration();
  }

  applyCommand(rawCode, {
    durationMs = null,
    userInteraction = false,
    wssReceivedAtMs = null,
    origin = null,
    reason = null,
    nowMs = nowMonotonicMs()
  } = {}) {
    const code = Number(rawCode);
    if (!Number.isInteger(code) || !isOfficialCommandCode(code) || !OFFICIAL_CODES.includes(code)) {
      return {
        ok: false,
        rejected: true,
        reason: `Código ${rawCode} no existe en el catálogo real de 13 comandos.`
      };
    }

    if (userInteraction) {
      this.audioArmedByUser = true;
    }

    const spec = COMMAND_MOTION_SPECS[code];
    this.lastAppliedOrigin = origin || this.lastAppliedOrigin;

    if (Number.isFinite(wssReceivedAtMs)) {
      this.pendingWssReceivedAtMs = Number(wssReceivedAtMs);
    }

    if (code === COMMAND_CODES.PARAR) {
      this.stopImmediate(reason || "PARAR_5", { preservePendingLatency: true });
      return { ok: true, code, spec, authorizedDurationMs: 0 };
    }

    if (code === COMMAND_CODES.ENCENDER) {
      this.state.powered = true;
      this.state.lightsOn = true;
      this.state.soundEnabled = true;
      this._syncViewerAndLatency();
      this._emitTelemetry();
      return { ok: true, code, spec, authorizedDurationMs: 0 };
    }

    if (code === COMMAND_CODES.APAGAR) {
      this.state.powered = false;
      this.state.lightsOn = false;
      this.state.soundEnabled = false;
      this.state.activeMotionCode = COMMAND_CODES.PARAR;
      this.activeMotionDeadlineMs = null;
      this.activeAuthorizedDurationMs = 0;
      this.lastStopReason = "APAGAR_13";
      this._syncViewerAndLatency();
      this._emitTelemetry();
      return { ok: true, code, spec, authorizedDurationMs: 0 };
    }

    if (code === COMMAND_CODES.LUZ) {
      if (!this.state.powered) {
        return { ok: false, reason: "Vehículo apagado (13): enciéndelo (12) para alternar la luz." };
      }
      this.state.lightsOn = !this.state.lightsOn;
      this._syncViewerAndLatency();
      this._emitTelemetry();
      return { ok: true, code, spec, authorizedDurationMs: 0 };
    }

    if (code === COMMAND_CODES.SONIDO) {
      if (!this.state.powered) {
        return { ok: false, reason: "Vehículo apagado (13): enciéndelo (12) para alternar el sonido." };
      }
      this.state.soundEnabled = !this.state.soundEnabled;
      this._syncViewerAndLatency();
      this._emitTelemetry();
      return { ok: true, code, spec, authorizedDurationMs: 0 };
    }

    if (!this.state.powered) {
      return { ok: false, reason: "Vehículo apagado (13): enciéndelo (12) antes de mover." };
    }

    const parsedDuration = Number(durationMs);
    const authorizedDurationMs = Number.isFinite(parsedDuration) && parsedDuration > 0
      ? clamp(parsedDuration, spec.minDurationMs, spec.maxDurationMs)
      : spec.defaultDurationMs;

    this.state.activeMotionCode = code;
    this.activeAuthorizedDurationMs = authorizedDurationMs;
    this.activeMotionDeadlineMs = nowMs + authorizedDurationMs;
    this.visualResetNotice = null;
    this.lastStopReason = null;

    this._syncViewerAndLatency();
    this._emitTelemetry();

    return {
      ok: true,
      code,
      spec,
      authorizedDurationMs
    };
  }

  stopImmediate(reason = "STOP_INMEDIATO", { preservePendingLatency = false } = {}) {
    this.state.activeMotionCode = COMMAND_CODES.PARAR;
    this.activeMotionDeadlineMs = null;
    this.activeAuthorizedDurationMs = 0;
    this.lastStopReason = reason;
    if (!preservePendingLatency) {
      this.pendingWssReceivedAtMs = null;
    }
    this._syncViewerAndLatency();
    this._emitTelemetry();
    return true;
  }

  step(dtSec, nowMs = nowMonotonicMs()) {
    const dt = clamp(Number(dtSec) || 0, 0, 0.05);
    let autoStoppedReason = null;
    let stateChanged = false;

    if (this.state.powered && this.state.activeMotionCode !== COMMAND_CODES.PARAR) {
      if (this.activeMotionDeadlineMs !== null && nowMs >= this.activeMotionDeadlineMs) {
        autoStoppedReason = "TIMEOUT_AUTORIZADO";
      } else if (dt > 0) {
        stateChanged = true;
        const code = this.state.activeMotionCode;
        const yawRad = degToRad(this.state.chassisYawDeg);
        const fwdX = Math.sin(yawRad);
        const fwdZ = Math.cos(yawRad);

        if (code === COMMAND_CODES.AVANZAR || code === COMMAND_CODES.RETROCEDER) {
          const dir = code === COMMAND_CODES.AVANZAR ? 1 : -1;
          const vLeft = dir * this.calibration.linearSpeed;
          const vRight = dir * this.calibration.linearSpeed;
          const v = (vRight + vLeft) / 2;
          const omegaRad = (vRight - vLeft) / TWIN_DIMENSIONS.TRACK_GAUGE;

          this.state.chassisX += fwdX * v * dt;
          this.state.chassisZ += fwdZ * v * dt;
          this.state.chassisYawDeg += radToDeg(omegaRad * dt);
          this.state.trackOffsetLeft += vLeft * dt;
          this.state.trackOffsetRight += vRight * dt;
        } else if (code === COMMAND_CODES.DIAG_IZQ || code === COMMAND_CODES.DIAG_DER) {
          const sign = code === COMMAND_CODES.DIAG_IZQ ? 1 : -1;
          const targetOmegaRad = sign * degToRad(this.calibration.turnSpeed);
          const halfTrackSpeed = (targetOmegaRad * TWIN_DIMENSIONS.TRACK_GAUGE) / 2;
          const vLeft = -halfTrackSpeed;
          const vRight = halfTrackSpeed;
          const v = (vRight + vLeft) / 2;
          const omegaRad = (vRight - vLeft) / TWIN_DIMENSIONS.TRACK_GAUGE;

          this.state.chassisX += fwdX * v * dt;
          this.state.chassisZ += fwdZ * v * dt;
          this.state.chassisYawDeg += radToDeg(omegaRad * dt);
          this.state.trackOffsetLeft += vLeft * dt;
          this.state.trackOffsetRight += vRight * dt;
        } else if (code === COMMAND_CODES.GIRAR_IZQUIERDA || code === COMMAND_CODES.GIRAR_DERECHA) {
          const sign = code === COMMAND_CODES.GIRAR_IZQUIERDA ? 1 : -1;
          const rawNext = this.state.turretDeg + sign * this.calibration.turretSpeed * dt;
          const nextTurret = clamp(
            rawNext,
            PIVOT_SPECS.turret_pivot.minDeg,
            PIVOT_SPECS.turret_pivot.maxDeg
          );
          this.state.turretDeg = nextTurret;
          if (
            (sign > 0 && nextTurret >= PIVOT_SPECS.turret_pivot.maxDeg) ||
            (sign < 0 && nextTurret <= PIVOT_SPECS.turret_pivot.minDeg)
          ) {
            autoStoppedReason = "LIMITE_ANGULAR_TORRETA";
          }
        } else if (code === COMMAND_CODES.GRUA_SUBIR || code === COMMAND_CODES.GRUA_BAJAR) {
          const sign = code === COMMAND_CODES.GRUA_SUBIR ? 1 : -1;
          const nextLift = clamp(this.state.armLift + sign * this.calibration.armSpeed * dt, 0, 1);
          const angles = computeCoupledArmAngles(nextLift);
          this.state.armCoupled = true;
          this.state.armLift = angles.armLift;
          this.state.boomDeg = angles.boomDeg;
          this.state.stickDeg = angles.stickDeg;
          this.state.bucketDeg = angles.bucketDeg;
          if ((sign > 0 && nextLift >= 1) || (sign < 0 && nextLift <= 0)) {
            autoStoppedReason = "LIMITE_ANGULAR_BRAZO";
          }
        }
      }
    }

    if (autoStoppedReason) {
      stateChanged = true;
      this.state.activeMotionCode = COMMAND_CODES.PARAR;
      this.activeMotionDeadlineMs = null;
      this.activeAuthorizedDurationMs = 0;
      this.lastStopReason = autoStoppedReason;
      this.onMotionStopped?.({ reason: autoStoppedReason });
    }

    if (stateChanged || this.pendingWssReceivedAtMs !== null) {
      this._syncViewerAndLatency();
    } else if (this.viewer) {
      this.viewer.renderOnce(this.fpsValue);
    }

    this._emitTelemetry({ force: Boolean(autoStoppedReason), nowMs });
    return this.getTelemetry({ includeEnvelope: false });
  }

  _syncViewerAndLatency() {
    if (this.viewer) {
      this.viewer.syncExternalState(this.state, { audioArmed: this.audioArmedByUser });
      this.viewer.renderOnce(this.fpsValue);
    }
    if (this.pendingWssReceivedAtMs !== null) {
      const latency = Math.max(0, nowMonotonicMs() - this.pendingWssReceivedAtMs);
      this.lastWssToRenderLatencyMs = Number(latency.toFixed(2));
      this.pendingWssReceivedAtMs = null;
    }
  }

  /**
   * Reinicia únicamente la pose visual 3D local (no altera ni envía comandos al vehículo físico).
   */
  resetVisualPose() {
    const keepAudioArmed = this.audioArmedByUser;
    this.state = createInitialTwinState();
    this.audioArmedByUser = keepAudioArmed;
    this.activeMotionDeadlineMs = null;
    this.activeAuthorizedDurationMs = 0;
    this.pendingWssReceivedAtMs = null;
    this.lastStopReason = "RESET_POSE_VISUAL";
    this.visualResetNotice = "Solo visual (no altera el vehículo físico)";
    this._syncViewerAndLatency();
    this._emitTelemetry();
    return this.getTelemetry();
  }

  /**
   * Restablece únicamente el encuadre de cámara OrbitControls (no altera la pose del modelo).
   */
  resetCamera(preset = "iso") {
    this.viewer?.resetCamera(preset);
  }

  setCameraPreset(preset = "iso") {
    this.viewer?.setCameraPreset(preset);
  }

  setDebugOptions(options = {}) {
    this.viewer?.setDebugOptions(options);
  }

  setJointAngles(angles) {
    if (!this.viewer) return;
    this.viewer.setJointAngles(angles);
    Object.assign(this.state, {
      turretDeg: this.viewer.state.turretDeg,
      boomDeg: this.viewer.state.boomDeg,
      stickDeg: this.viewer.state.stickDeg,
      bucketDeg: this.viewer.state.bucketDeg,
      armCoupled: this.viewer.state.armCoupled
    });
    this.viewer.renderOnce(this.fpsValue);
    this._emitTelemetry();
  }

  setCoupledArmLift(armLift) {
    const angles = computeCoupledArmAngles(armLift);
    this.state.armCoupled = true;
    this.state.armLift = angles.armLift;
    this.state.boomDeg = angles.boomDeg;
    this.state.stickDeg = angles.stickDeg;
    this.state.bucketDeg = angles.bucketDeg;
    this._syncViewerAndLatency();
    this._emitTelemetry();
  }

  getTelemetry({ includeEnvelope = false } = {}) {
    const remainingMs = this.activeMotionDeadlineMs !== null
      ? Math.max(0, Math.round(this.activeMotionDeadlineMs - nowMonotonicMs()))
      : 0;
    const envelope = includeEnvelope && this.viewer?.rig ? this.viewer.rig.measureEnvelope() : null;
    return {
      ...this.state,
      fps: this.fpsValue,
      envelope,
      calibration: { ...this.calibration },
      authorizedRemainingMs: remainingMs,
      lastStopReason: this.lastStopReason,
      lastAppliedOrigin: this.lastAppliedOrigin,
      lastWssToRenderLatencyMs: this.lastWssToRenderLatencyMs,
      visualResetNotice: this.visualResetNotice
    };
  }

  _emitTelemetry({ force = true, nowMs = nowMonotonicMs(), includeEnvelope = false } = {}) {
    if (!this.onTelemetry) return;
    const fpsChanged = this.fpsValue !== this._lastEmittedFps;
    const motionChanged = this.state.activeMotionCode !== this._lastEmittedMotionCode;
    if (!force && !fpsChanged && !motionChanged && nowMs - this._lastTelemetryEmitMs < 100) {
      return;
    }
    this._lastTelemetryEmitMs = nowMs;
    this._lastEmittedFps = this.fpsValue;
    this._lastEmittedMotionCode = this.state.activeMotionCode;
    this.onTelemetry(this.getTelemetry({ includeEnvelope }));
  }

  dispose() {
    this.stop();
    this.viewer?.dispose();
    this.viewer = null;
  }
}

export { COUPLED_ARM_KEYFRAMES, PIVOT_SPECS };
