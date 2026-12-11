/**
 * Gestor de sensores del navegador (portado de 5.2: DeviceOrientationEvent, DeviceMotionEvent,
 * screen.orientation, permisos iOS/Android, watchdog 1000 ms, fallback gravedad y simulador DEMO).
 */

import {
  DEFAULT_SENSOR_CONFIG,
  createGravityState,
  updateGravityEstimate
} from "./shake-engine.js?v=22";

export const SENSOR_SOURCE_MODES = Object.freeze({
  INACTIVE: "INACTIVE",
  HARDWARE: "HARDWARE",
  SIMULATOR: "SIMULATOR"
});

function noop() {}

function readScreenAngle() {
  if (typeof window === "undefined") return 0;
  const angle = window.screen?.orientation?.angle ?? window.orientation ?? 0;
  return Number.isFinite(Number(angle)) ? Number(angle) : 0;
}

export class SensorManager {
  constructor({ config = {}, callbacks = {} } = {}) {
    this.config = {
      sampleStaleMs: DEFAULT_SENSOR_CONFIG.sampleStaleMs,
      ...config
    };

    this.callbacks = {
      onOrientationSample: callbacks.onOrientationSample ?? noop,
      onMotionSample: callbacks.onMotionSample ?? noop,
      onStatusChange: callbacks.onStatusChange ?? noop,
      onStale: callbacks.onStale ?? noop,
      onLog: callbacks.onLog ?? noop
    };

    this.sourceMode = SENSOR_SOURCE_MODES.INACTIVE;
    this.active = false;
    this.permissionState = "DESCONOCIDO";
    this.shakeAvailable = false;
    this.usingGravityFallback = false;

    this.lastOrientationSample = null;
    this.lastMotionSample = null;
    this.lastSamplePerfMs = null;
    this.staleNotified = false;
    this.gravityState = createGravityState();
    this.lastGravityEstimate = null;

    this.watchdogTimer = null;
    this.simTimer = null;
    this.simValues = {
      alpha: 0,
      beta: 0,
      gamma: 0,
      screenAngle: 0,
      accel: { x: 0, y: 0, z: 0 }
    };

    this._boundOnOrientation = (ev) => this._handleDeviceOrientation(ev);
    this._boundOnMotion = (ev) => this._handleDeviceMotion(ev);
    this._boundOnScreenOrientation = () => this._handleScreenOrientationChange();
  }

  static getCapabilities() {
    const hasWindow = typeof window !== "undefined";
    const isSecureContext = hasWindow ? Boolean(window.isSecureContext) : false;
    const hasOrientation = hasWindow && "DeviceOrientationEvent" in window;
    const hasMotion = hasWindow && "DeviceMotionEvent" in window;
    const needsOrientationPermission = Boolean(
      hasOrientation && typeof window.DeviceOrientationEvent.requestPermission === "function"
    );
    const needsMotionPermission = Boolean(
      hasMotion && typeof window.DeviceMotionEvent.requestPermission === "function"
    );

    return {
      isSecureContext,
      hasOrientation,
      hasMotion,
      needsIosPermission: needsOrientationPermission || needsMotionPermission
    };
  }

  isActive() {
    return this.active;
  }

  isSimulatorActive() {
    return this.active && this.sourceMode === SENSOR_SOURCE_MODES.SIMULATOR;
  }

  getSnapshot() {
    return {
      active: this.active,
      sourceMode: this.sourceMode,
      isSimulator: this.isSimulatorActive(),
      permissionState: this.permissionState,
      shakeAvailable: this.shakeAvailable,
      usingGravityFallback: this.usingGravityFallback,
      screenAngle: this.isSimulatorActive() ? this.simValues.screenAngle : readScreenAngle(),
      lastOrientationSample: this.lastOrientationSample
        ? { ...this.lastOrientationSample }
        : null,
      lastMotionSample: this.lastMotionSample ? { ...this.lastMotionSample } : null
    };
  }

  async startFromUserGesture() {
    this.stop({ silent: true });

    const caps = SensorManager.getCapabilities();
    if (!caps.isSecureContext) {
      const msg = "Contexto no seguro: los sensores requieren HTTPS o localhost.";
      this.permissionState = "BLOQUEADO_HTTP";
      this._emitStatus(msg, "error");
      return { ok: false, reason: "INSECURE_CONTEXT", message: msg };
    }

    if (!caps.hasOrientation && !caps.hasMotion) {
      const msg = "Este navegador no expone DeviceOrientationEvent ni DeviceMotionEvent.";
      this.permissionState = "NO_SOPORTADO";
      this._emitStatus(msg, "error");
      return { ok: false, reason: "API_MISSING", message: msg };
    }

    if (caps.needsIosPermission) {
      try {
        const requests = [];
        if (typeof window.DeviceOrientationEvent?.requestPermission === "function") {
          requests.push(window.DeviceOrientationEvent.requestPermission());
        }
        if (typeof window.DeviceMotionEvent?.requestPermission === "function") {
          requests.push(window.DeviceMotionEvent.requestPermission());
        }
        const results = await Promise.all(requests);
        if (results.some((r) => r !== "granted")) {
          this.permissionState = "DENEGADO";
          const msg = "Permiso de sensores denegado en iOS/Safari.";
          this._emitStatus(msg, "warn");
          return { ok: false, reason: "PERMISSION_DENIED", message: msg };
        }
        this.permissionState = "CONCEDIDO_IOS";
      } catch (err) {
        this.permissionState = "ERROR_PERMISO";
        const msg = `Error solicitando permiso de sensores: ${err?.message ?? err}`;
        this._emitStatus(msg, "error");
        return { ok: false, reason: "PERMISSION_ERROR", message: msg };
      }
    } else {
      this.permissionState = "NATIVO_ANDROID_CHROME";
    }

    this.active = true;
    this.sourceMode = SENSOR_SOURCE_MODES.HARDWARE;
    this.shakeAvailable = caps.hasMotion;
    this.usingGravityFallback = false;
    this.gravityState = createGravityState();
    this.lastGravityEstimate = null;
    this.lastSamplePerfMs = performance.now();
    this.staleNotified = false;

    window.addEventListener("deviceorientation", this._boundOnOrientation);
    if (caps.hasMotion) {
      window.addEventListener("devicemotion", this._boundOnMotion);
    }
    if (window.screen?.orientation?.addEventListener) {
      window.screen.orientation.addEventListener("change", this._boundOnScreenOrientation);
    } else {
      window.addEventListener("orientationchange", this._boundOnScreenOrientation);
    }

    this._startWatchdog();
    this._emitStatus(
      `Sensores físicos activados (${this.permissionState}). Esperando muestras...`,
      "success"
    );

    return { ok: true, permissionState: this.permissionState };
  }

  startSimulator(initialValues = {}) {
    this.stop({ silent: true });

    this.simValues = {
      alpha: Number(initialValues.alpha ?? 0),
      beta: Number(initialValues.beta ?? 0),
      gamma: Number(initialValues.gamma ?? 0),
      screenAngle: Number(initialValues.screenAngle ?? 0),
      accel: { x: 0, y: 0, z: 0 }
    };

    this.active = true;
    this.sourceMode = SENSOR_SOURCE_MODES.SIMULATOR;
    this.permissionState = "SIMULADOR_LOCAL_DEMO";
    this.shakeAvailable = true;
    this.usingGravityFallback = false;
    this.lastSamplePerfMs = performance.now();
    this.staleNotified = false;

    this._emitSimulatorFrame();
    this.simTimer = globalThis.setInterval(() => {
      if (this.isSimulatorActive()) {
        this._emitSimulatorFrame();
      }
    }, 100);

    this._emitStatus("Simulador inercial de escritorio activo (solo DEMO).", "warn");
    return { ok: true, simulator: true };
  }

  setSimulatedValues(partial = {}) {
    if (Number.isFinite(partial.alpha)) this.simValues.alpha = Number(partial.alpha);
    if (Number.isFinite(partial.beta)) this.simValues.beta = Number(partial.beta);
    if (Number.isFinite(partial.gamma)) this.simValues.gamma = Number(partial.gamma);
    if (Number.isFinite(partial.screenAngle)) this.simValues.screenAngle = Number(partial.screenAngle);
    if (this.isSimulatorActive()) {
      this._emitSimulatorFrame();
    }
  }

  injectSimulatedShake(direction = "UP") {
    if (!this.isSimulatorActive()) return false;

    const sign = direction === "DOWN" ? -1 : 1;
    const emitAccelZ = (az) => {
      if (!this.isSimulatorActive()) return;
      const nowMs = performance.now();
      this.lastSamplePerfMs = nowMs;
      const sample = {
        accel: { x: 0, y: 0, z: az },
        shakeAvailable: true,
        usingGravityFallback: false,
        gravityEstimate: null,
        timestampMs: nowMs,
        source: SENSOR_SOURCE_MODES.SIMULATOR
      };
      this.lastMotionSample = sample;
      this.callbacks.onMotionSample(sample);
    };

    emitAccelZ(sign * 7.2);
    globalThis.setTimeout(() => emitAccelZ(-sign * 4.6), 150);
    globalThis.setTimeout(() => emitAccelZ(0), 260);
    return true;
  }

  stop({ silent = false } = {}) {
    if (typeof window !== "undefined") {
      window.removeEventListener("deviceorientation", this._boundOnOrientation);
      window.removeEventListener("devicemotion", this._boundOnMotion);
      if (window.screen?.orientation?.removeEventListener) {
        window.screen.orientation.removeEventListener("change", this._boundOnScreenOrientation);
      } else {
        window.removeEventListener("orientationchange", this._boundOnScreenOrientation);
      }
    }

    if (this.watchdogTimer !== null) {
      globalThis.clearInterval(this.watchdogTimer);
      this.watchdogTimer = null;
    }
    if (this.simTimer !== null) {
      globalThis.clearInterval(this.simTimer);
      this.simTimer = null;
    }

    const prevMode = this.sourceMode;
    this.active = false;
    this.sourceMode = SENSOR_SOURCE_MODES.INACTIVE;
    this.shakeAvailable = false;
    this.usingGravityFallback = false;
    this.staleNotified = false;

    if (!silent && prevMode !== SENSOR_SOURCE_MODES.INACTIVE) {
      this._emitStatus("Sensores desactivados.", "info");
    }
  }

  _emitSimulatorFrame() {
    const nowMs = performance.now();
    this.lastSamplePerfMs = nowMs;

    const orientationSample = {
      alpha: this.simValues.alpha,
      beta: this.simValues.beta,
      gamma: this.simValues.gamma,
      absolute: false,
      screenAngle: this.simValues.screenAngle,
      timestampMs: nowMs,
      valid: true,
      source: SENSOR_SOURCE_MODES.SIMULATOR
    };
    this.lastOrientationSample = orientationSample;
    this.callbacks.onOrientationSample(orientationSample);

    const motionSample = {
      accel: { ...this.simValues.accel },
      shakeAvailable: true,
      usingGravityFallback: false,
      gravityEstimate: null,
      timestampMs: nowMs,
      source: SENSOR_SOURCE_MODES.SIMULATOR
    };
    this.lastMotionSample = motionSample;
    this.callbacks.onMotionSample(motionSample);
  }

  _handleDeviceOrientation(event) {
    if (!this.active || this.sourceMode !== SENSOR_SOURCE_MODES.HARDWARE) return;

    const nowMs = performance.now();
    this.lastSamplePerfMs = nowMs;
    this.staleNotified = false;

    const beta = event.beta;
    const gamma = event.gamma;
    const alpha = event.alpha;
    const valid = Number.isFinite(beta) && Number.isFinite(gamma);

    const sample = {
      alpha: Number.isFinite(alpha) ? alpha : null,
      beta: Number.isFinite(beta) ? beta : null,
      gamma: Number.isFinite(gamma) ? gamma : null,
      absolute: Boolean(event.absolute),
      screenAngle: readScreenAngle(),
      timestampMs: nowMs,
      valid,
      source: SENSOR_SOURCE_MODES.HARDWARE
    };

    this.lastOrientationSample = sample;
    this.callbacks.onOrientationSample(sample);
  }

  _handleDeviceMotion(event) {
    if (!this.active || this.sourceMode !== SENSOR_SOURCE_MODES.HARDWARE) return;

    const nowMs = performance.now();
    this.lastSamplePerfMs = nowMs;
    this.staleNotified = false;

    const rawAccel = event.acceleration;
    const hasLinearAccel = Boolean(
      rawAccel &&
        Number.isFinite(rawAccel.x) &&
        Number.isFinite(rawAccel.y) &&
        Number.isFinite(rawAccel.z)
    );

    if (hasLinearAccel) {
      this.usingGravityFallback = false;
      this.shakeAvailable = true;
      const sample = {
        accel: { x: rawAccel.x, y: rawAccel.y, z: rawAccel.z },
        shakeAvailable: true,
        usingGravityFallback: false,
        gravityEstimate: null,
        timestampMs: nowMs,
        source: SENSOR_SOURCE_MODES.HARDWARE
      };
      this.lastMotionSample = sample;
      this.callbacks.onMotionSample(sample);
      return;
    }

    const accG = event.accelerationIncludingGravity;
    const estimate = updateGravityEstimate(
      accG ? { x: accG.x, y: accG.y, z: accG.z } : null,
      nowMs,
      this.gravityState,
      this.config
    );
    this.gravityState = estimate.nextState;
    this.lastGravityEstimate = estimate;
    this.usingGravityFallback = true;
    this.shakeAvailable = Boolean(estimate.shakeAvailable);

    const sample = {
      accel: estimate.linearAccel,
      shakeAvailable: Boolean(estimate.shakeAvailable),
      usingGravityFallback: true,
      gravityEstimate: estimate,
      timestampMs: nowMs,
      source: SENSOR_SOURCE_MODES.HARDWARE
    };
    this.lastMotionSample = sample;
    this.callbacks.onMotionSample(sample);
  }

  _handleScreenOrientationChange() {
    if (!this.active) return;
    this._emitStatus(`Orientación de pantalla: ${readScreenAngle()}°`, "info");
  }

  _startWatchdog() {
    if (this.watchdogTimer !== null) {
      globalThis.clearInterval(this.watchdogTimer);
    }
    this.watchdogTimer = globalThis.setInterval(() => {
      if (!this.active || this.sourceMode !== SENSOR_SOURCE_MODES.HARDWARE) return;
      if (this.lastSamplePerfMs === null) return;
      const ageMs = performance.now() - this.lastSamplePerfMs;
      if (ageMs > this.config.sampleStaleMs && !this.staleNotified) {
        this.staleNotified = true;
        this.callbacks.onStale({ ageMs, timestampMs: performance.now() });
      }
    }, 250);
  }

  _emitStatus(logMessage, level = "info") {
    this.callbacks.onStatusChange(this.getSnapshot());
    if (logMessage) {
      this.callbacks.onLog(level, logMessage);
    }
  }
}
