/**
 * Controlador de entrada por Sensores Móviles (sensorInputController.js).
 * Integra SensorManager + orientation-engine + shake-engine con habilitación mantenida (deadman),
 * estabilidad 250 ms, pulso de grúa 500 ms -> PARAR, watchdog 1000 ms y bloqueo de simulador en REAL.
 */

import { CONFIG } from "../../config.js?v=22";
import { INPUT_SOURCES } from "../controlArbitrator.js?v=22";
import { SENSOR_SOURCE_MODES, SensorManager } from "./sensor-manager.js?v=22";
import {
  createOrientationCalibration,
  createOrientationState,
  evaluateOrientation
} from "./orientation-engine.js?v=22";
import {
  COMMAND_CODES,
  CONTINUOUS_COMMAND_CODES,
  DEFAULT_SENSOR_CONFIG,
  createShakeState,
  evaluateShake
} from "./shake-engine.js?v=22";

const CONTINUOUS_SET = new Set(CONTINUOUS_COMMAND_CODES);

export class SensorInputController {
  constructor({ arbitrator, sessionStore = null, onStatusUpdate = null } = {}) {
    this.arbitrator = arbitrator;
    this.sessionStore = sessionStore;
    this.onStatusUpdate = typeof onStatusUpdate === "function" ? onStatusUpdate : null;

    this.orientationCalibration = null;
    this.orientationState = createOrientationState();
    this.shakeState = createShakeState();

    this.holdEnabled = false;
    this.lastOrientationNeutral = false;
    this.activeCommandCode = null;
    this.lastDispatchedGestureId = null;
    this.candidate = null;
    this.activeCranePulse = null;
    this.requireNeutralAfterAction = false;
    this._pulseTimerId = null;

    this.statusText = "Sensores inactivos";
    this.lastTelemetry = {
      betaRel: 0,
      gammaRel: 0,
      alphaRel: 0,
      azWorld: 0,
      gestureId: "INACTIVO"
    };

    this.manager = new SensorManager({
      callbacks: {
        onOrientationSample: (sample) => this._onOrientationSample(sample),
        onMotionSample: (sample) => this._onMotionSample(sample),
        onStatusChange: () => this._emitStatus(),
        onStale: () => this._handleStaleFault(),
        onLog: (_level, msg) => {
          this.statusText = msg;
          this._emitStatus();
        }
      }
    });
  }

  _getAllowedCodes() {
    if (this.arbitrator.twinSync.isRealMode() && this.sessionStore?.getAllowedCommandCodes) {
      return this.sessionStore.getAllowedCommandCodes();
    }
    return CONFIG.VALID_COMMAND_CODES;
  }

  async startHardwareSensors() {
    if (!this.arbitrator.isSourceActive(INPUT_SOURCES.SENSORES)) {
      await this.arbitrator.setActiveSource(INPUT_SOURCES.SENSORES, { reason: "INICIO_SENSORES" });
    }
    const res = await this.manager.startFromUserGesture();
    if (!res.ok) {
      this.statusText = res.message || "No se pudieron activar sensores";
    } else {
      this.orientationCalibration = null;
      this.orientationState = createOrientationState();
      this.shakeState = createShakeState();
      this.statusText = "Sensores activos · Calibra en neutral y mantén habilitación";
    }
    this._emitStatus();
    return res;
  }

  async startSimulator(initialValues = {}) {
    if (this.arbitrator.twinSync.isRealMode()) {
      this.statusText = "Simulador bloqueado en modo REAL (solo DEMO local).";
      this._emitStatus();
      return { ok: false, reason: "SIMULATOR_BLOCKED_IN_REAL" };
    }
    if (!this.arbitrator.isSourceActive(INPUT_SOURCES.SENSORES)) {
      await this.arbitrator.setActiveSource(INPUT_SOURCES.SENSORES, { reason: "INICIO_SIMULADOR_SENSORES" });
    }
    const res = this.manager.startSimulator(initialValues);
    this.orientationCalibration = createOrientationCalibration(this.manager.lastOrientationSample);
    this.orientationState = createOrientationState();
    this.shakeState = createShakeState();
    this.lastOrientationNeutral = true;
    this.statusText = "Simulador de sensores activo (solo DEMO)";
    this._emitStatus();
    return res;
  }

  setSimulatedValues(partial) {
    if (this.arbitrator.twinSync.isRealMode() && this.manager.isSimulatorActive()) {
      this.stop("MODO_REAL_BLOQUEA_SIMULADOR");
      return;
    }
    this.manager.setSimulatedValues(partial);
  }

  injectSimulatedShake(direction = "UP") {
    if (this.arbitrator.twinSync.isRealMode()) return false;
    return this.manager.injectSimulatedShake(direction);
  }

  calibrateNeutral() {
    const sample = this.manager.lastOrientationSample;
    if (!this.manager.isActive() || !sample || !sample.valid) {
      this.statusText = "Activa los sensores y espera una muestra válida antes de calibrar.";
      this._emitStatus();
      return false;
    }
    this.orientationCalibration = createOrientationCalibration(sample);
    this.orientationState = createOrientationState();
    this.lastOrientationNeutral = true;
    this.statusText = "Referencia neutral calibrada correctamente";
    this._emitStatus();
    return true;
  }

  async setHoldEnabled(pressed) {
    const next = Boolean(pressed);
    if (next === this.holdEnabled) return { ok: true };

    if (next) {
      if (!this.arbitrator.isSourceActive(INPUT_SOURCES.SENSORES)) {
        this.statusText = "Selecciona la pestaña Sensores primero.";
        this._emitStatus();
        return { ok: false, reason: this.statusText };
      }
      if (!this.manager.isActive()) {
        this.statusText = "Activa los sensores (o el simulador en DEMO) primero.";
        this._emitStatus();
        return { ok: false, reason: this.statusText };
      }
      if (this.arbitrator.twinSync.isRealMode() && this.manager.isSimulatorActive()) {
        this.stop("SIMULADOR_NO_PERMITIDO_EN_REAL");
        return { ok: false, reason: "El simulador no está permitido en modo REAL." };
      }
      if (!this.orientationCalibration?.valid) {
        this.calibrateNeutral();
      }
      if (!this.lastOrientationNeutral) {
        this.statusText = "Coloca el dispositivo en posición neutral antes de mantener habilitación.";
        this._emitStatus();
        return { ok: false, reason: this.statusText };
      }

      this.holdEnabled = true;
      this.candidate = null;
      this.requireNeutralAfterAction = false;
      this.statusText = "Habilitación mantenida ACTIVA · Inclina o sacude";
      this._emitStatus();
      return { ok: true };
    }

    // Al soltar deadman switch -> 0 ms PARAR (5)
    const wasMoving =
      Boolean(this.activeCranePulse) ||
      CONTINUOUS_SET.has(this.activeCommandCode);
    this.holdEnabled = false;
    this._clearPulseTimer();
    this.activeCranePulse = null;
    this.candidate = null;
    this.requireNeutralAfterAction = false;
    this.activeCommandCode = COMMAND_CODES.PARAR;
    this.lastDispatchedGestureId = "PARAR";
    this.statusText = "Habilitación liberada -> PARAR (5)";
    this._emitStatus();

    if (wasMoving && this.arbitrator.isSourceActive(INPUT_SOURCES.SENSORES)) {
      await this.arbitrator.dispatchFromSource(INPUT_SOURCES.SENSORES, COMMAND_CODES.PARAR, {
        origin: CONFIG.ORIGENES.SENSORES,
        label: "PARAR (Deadman liberado 0 ms)"
      });
    }
    return { ok: true };
  }

  async stop(reason = "SENSORES_DETENIDOS") {
    const hadMotion = this.holdEnabled && CONTINUOUS_SET.has(this.activeCommandCode);
    this.holdEnabled = false;
    this.lastOrientationNeutral = false;
    this._clearPulseTimer();
    this.activeCranePulse = null;
    this.candidate = null;
    this.requireNeutralAfterAction = false;
    this.activeCommandCode = null;
    this.lastDispatchedGestureId = null;
    this.manager.stop({ silent: true });
    this.statusText = `Sensores detenidos (${reason})`;
    this._emitStatus();

    if (hadMotion && this.arbitrator.isSourceActive(INPUT_SOURCES.SENSORES)) {
      await this.arbitrator.dispatchFromSource(INPUT_SOURCES.SENSORES, COMMAND_CODES.PARAR, {
        origin: CONFIG.ORIGENES.SENSORES,
        label: `PARAR (${reason})`
      });
    }
  }

  async deactivate(reason = "CAMBIO_FUENTE") {
    if (this.manager.isActive() || this.holdEnabled) {
      await this.stop(reason);
    }
  }

  onEmergencyStop() {
    this.holdEnabled = false;
    this._clearPulseTimer();
    this.activeCranePulse = null;
    this.candidate = null;
    this.requireNeutralAfterAction = true;
    this.activeCommandCode = COMMAND_CODES.PARAR;
    this.lastDispatchedGestureId = "PARAR";
    this.statusText = "PARAR prioritario (habilitación liberada)";
    this._emitStatus();
  }

  _onOrientationSample(sample) {
    if (!this.arbitrator.isSourceActive(INPUT_SOURCES.SENSORES)) return;
    if (this.arbitrator.twinSync.isRealMode() && this.manager.isSimulatorActive()) {
      this.stop("SIMULADOR_BLOQUEADO_EN_REAL");
      return;
    }

    if (!this.orientationCalibration && sample.valid) {
      this.orientationCalibration = createOrientationCalibration(sample);
    }

    const evaluation = evaluateOrientation(
      sample,
      this.orientationCalibration,
      { allowedCodes: this._getAllowedCodes() },
      this.orientationState
    );
    this.orientationState = evaluation.nextState;
    this.lastOrientationNeutral = Boolean(evaluation.isNeutral);

    this.lastTelemetry = {
      ...this.lastTelemetry,
      alphaRel: evaluation.telemetry.alphaRel,
      betaRel: evaluation.telemetry.betaRel,
      gammaRel: evaluation.telemetry.gammaRel,
      gestureId: evaluation.gestureId
    };

    if (!this.holdEnabled) {
      this._emitStatus();
      return;
    }

    if (evaluation.isStale || evaluation.isInvalid) {
      this._handleStaleFault();
      return;
    }

    if (this.activeCranePulse) {
      this.candidate = null;
      this._emitStatus();
      return;
    }

    if (evaluation.isNeutral || evaluation.conflict || evaluation.catalogBlocked) {
      if (evaluation.isNeutral) {
        this.requireNeutralAfterAction = false;
      }
      this.candidate = null;
      if (CONTINUOUS_SET.has(this.activeCommandCode)) {
        this.activeCommandCode = COMMAND_CODES.PARAR;
        this.lastDispatchedGestureId = "PARAR";
        this.arbitrator.dispatchFromSource(INPUT_SOURCES.SENSORES, COMMAND_CODES.PARAR, {
          origin: CONFIG.ORIGENES.SENSORES,
          label: evaluation.conflict ? "PARAR (Conflicto ejes)" : "PARAR (Neutral sensores)"
        });
      }
      this._emitStatus();
      return;
    }

    if (this.requireNeutralAfterAction || !evaluation.commandCode) {
      this._emitStatus();
      return;
    }

    const nowMs = sample.timestampMs;
    if (!this.candidate || this.candidate.gestureId !== evaluation.gestureId) {
      this.candidate = { gestureId: evaluation.gestureId, commandCode: evaluation.commandCode, sinceMs: nowMs };
      this._emitStatus();
      return;
    }

    if (nowMs - this.candidate.sinceMs < DEFAULT_SENSOR_CONFIG.stabilityMs) {
      this._emitStatus();
      return;
    }

    if (this.activeCommandCode === evaluation.commandCode) {
      this._emitStatus();
      return;
    }

    this.activeCommandCode = evaluation.commandCode;
    this.lastDispatchedGestureId = evaluation.gestureId;
    this.arbitrator.dispatchFromSource(INPUT_SOURCES.SENSORES, evaluation.commandCode, {
      origin: CONFIG.ORIGENES.SENSORES,
      label: `Sensores · ${evaluation.gestureId}`,
      commandKey: evaluation.gestureId
    });
    this._emitStatus();
  }

  _onMotionSample(sample) {
    if (!this.arbitrator.isSourceActive(INPUT_SOURCES.SENSORES)) return;

    const shakeEval = evaluateShake(
      sample,
      this.manager.lastOrientationSample,
      { allowedCodes: this._getAllowedCodes() },
      this.shakeState
    );
    this.shakeState = shakeEval.nextState;
    this.lastTelemetry = {
      ...this.lastTelemetry,
      azWorld: shakeEval.azWorld
    };

    if (!this.holdEnabled) {
      this._emitStatus();
      return;
    }

    if (shakeEval.detected && shakeEval.commandCode) {
      this.candidate = null;
      this.requireNeutralAfterAction = true;
      this.activeCommandCode = shakeEval.commandCode;
      this.lastDispatchedGestureId = shakeEval.gestureId;
      this.activeCranePulse = shakeEval.activePulse;

      this.arbitrator.dispatchFromSource(INPUT_SOURCES.SENSORES, shakeEval.commandCode, {
        origin: CONFIG.ORIGENES.SENSORES,
        durationMs: DEFAULT_SENSOR_CONFIG.cranePulseMs,
        label: `Sacudida · ${shakeEval.gestureId} (${DEFAULT_SENSOR_CONFIG.cranePulseMs} ms)`,
        commandKey: shakeEval.gestureId
      });

      this._clearPulseTimer();
      this._pulseTimerId = setTimeout(() => {
        this._pulseTimerId = null;
        this.activeCranePulse = null;
        if (this.holdEnabled && this.arbitrator.isSourceActive(INPUT_SOURCES.SENSORES)) {
          this.activeCommandCode = COMMAND_CODES.PARAR;
          this.lastDispatchedGestureId = "PARAR";
          this.arbitrator.dispatchFromSource(INPUT_SOURCES.SENSORES, COMMAND_CODES.PARAR, {
            origin: CONFIG.ORIGENES.SENSORES,
            label: "PARAR (Fin pulso grúa 500 ms)"
          });
        }
        this._emitStatus();
      }, DEFAULT_SENSOR_CONFIG.cranePulseMs);
    }

    this._emitStatus();
  }

  _handleStaleFault() {
    this.holdEnabled = false;
    this._clearPulseTimer();
    this.activeCranePulse = null;
    this.statusText = "Muestra obsoleta (>1000 ms): desarmado y PARAR (5)";
    if (this.arbitrator.isSourceActive(INPUT_SOURCES.SENSORES)) {
      this.arbitrator.dispatchFromSource(INPUT_SOURCES.SENSORES, COMMAND_CODES.PARAR, {
        origin: CONFIG.ORIGENES.SENSORES,
        label: "PARAR (Watchdog sensor 1000 ms)"
      });
    }
    this._emitStatus();
  }

  _clearPulseTimer() {
    if (this._pulseTimerId !== null) {
      clearTimeout(this._pulseTimerId);
      this._pulseTimerId = null;
    }
  }

  getSnapshot() {
    const mgr = this.manager.getSnapshot();
    return {
      active: mgr.active,
      sourceMode: mgr.sourceMode,
      isSimulator: mgr.sourceMode === SENSOR_SOURCE_MODES.SIMULATOR,
      holdEnabled: this.holdEnabled,
      lastOrientationNeutral: this.lastOrientationNeutral,
      calibrated: Boolean(this.orientationCalibration?.valid),
      statusText: this.statusText,
      telemetry: { ...this.lastTelemetry }
    };
  }

  _emitStatus() {
    this.onStatusUpdate?.(this.getSnapshot());
  }
}
