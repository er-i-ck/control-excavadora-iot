/**
 * Árbitro Único de Entradas y STOP Global (controlArbitrator.js).
 * Garantiza que únicamente UNA modalidad de entrada esté activa a la vez
 * (Manual | CV Gestos | Sensores | Voz IA) y provee parada global prioritaria a 0 ms.
 */

import { CONFIG } from "../config.js?v=22";

export const INPUT_SOURCES = Object.freeze({
  MANUAL: "manual",
  CV: "cv",
  SENSORES: "sensors",
  VOZ: "voice"
});

export const SOURCE_ORIGINS = Object.freeze({
  [INPUT_SOURCES.MANUAL]: CONFIG.ORIGENES.MANUAL,
  [INPUT_SOURCES.CV]: CONFIG.ORIGENES.CV,
  [INPUT_SOURCES.SENSORES]: CONFIG.ORIGENES.SENSORES,
  [INPUT_SOURCES.VOZ]: CONFIG.ORIGENES.VOZ_IA
});

export const SOURCE_LABELS = Object.freeze({
  [INPUT_SOURCES.MANUAL]: "Manual (Joystick + Cruceta)",
  [INPUT_SOURCES.CV]: "Visión Artificial (CV Gestos)",
  [INPUT_SOURCES.SENSORES]: "Sensores Móviles (Orientación / Sacudida)",
  [INPUT_SOURCES.VOZ]: "Voz con IA (Confirmación explícita)"
});

export class ControlArbitrator {
  constructor({
    twinSync,
    joystick = null,
    demoController = null,
    onSourceChange = null,
    onEmergencyStop = null,
    onBlockedCommand = null
  }) {
    if (!twinSync) {
      throw new Error("ControlArbitrator requiere un TwinSyncController.");
    }
    this.twinSync = twinSync;
    this.joystick = joystick;
    this.demoController = demoController;
    this.onSourceChange = typeof onSourceChange === "function" ? onSourceChange : null;
    this.onEmergencyStop = typeof onEmergencyStop === "function" ? onEmergencyStop : null;
    this.onBlockedCommand = typeof onBlockedCommand === "function" ? onBlockedCommand : null;

    this.activeSource = INPUT_SOURCES.MANUAL;
    this.sources = new Map();
    this._lifecycleBound = false;
  }

  setJoystick(joystick) {
    this.joystick = joystick;
    this._syncJoystickLock();
  }

  setDemoController(demoController) {
    this.demoController = demoController;
  }

  registerSource(sourceId, handler) {
    if (!Object.values(INPUT_SOURCES).includes(sourceId)) {
      throw new Error(`Fuente de entrada no reconocida: ${sourceId}`);
    }
    this.sources.set(sourceId, handler || {});
  }

  getActiveSource() {
    return this.activeSource;
  }

  isSourceActive(sourceId) {
    return this.activeSource === sourceId;
  }

  async setActiveSource(nextSource, { reason = "CAMBIO_FUENTE" } = {}) {
    if (!Object.values(INPUT_SOURCES).includes(nextSource)) {
      return { ok: false, reason: `Fuente desconocida: ${nextSource}` };
    }

    const prevSource = this.activeSource;
    if (prevSource === nextSource) {
      this._syncJoystickLock();
      return { ok: true, activeSource: this.activeSource, changed: false };
    }

    // 1. Detener movimiento en curso antes de ceder el control
    await this._haltBeforeSwitch(reason);

    // 2. Desactivar y liberar recursos de todas las demás fuentes
    for (const [id, handler] of this.sources.entries()) {
      if (id !== nextSource && typeof handler?.deactivate === "function") {
        try {
          await handler.deactivate(reason);
        } catch {
          // Ignorar errores al liberar hardware previo
        }
      }
    }

    this.activeSource = nextSource;
    this._syncJoystickLock();

    const nextHandler = this.sources.get(nextSource);
    if (typeof nextHandler?.activate === "function") {
      try {
        await nextHandler.activate();
      } catch {
        // El controlador individual reportará su propio estado
      }
    }

    this.onSourceChange?.(nextSource, prevSource, SOURCE_LABELS[nextSource]);
    return { ok: true, activeSource: nextSource, previousSource: prevSource, changed: true };
  }

  /**
   * Punto único de despacho para cualquier comando emitido por las 4 fuentes.
   * Rechaza cualquier intento proveniente de una fuente inactiva.
   */
  async dispatchFromSource(sourceId, rawCode, meta = {}) {
    if (sourceId !== this.activeSource && !meta.isGlobalEmergency) {
      const detail = {
        ok: false,
        blocked: true,
        reason: "FUENTE_INACTIVA",
        sourceId,
        activeSource: this.activeSource,
        code: Number(rawCode)
      };
      this.onBlockedCommand?.(detail);
      return detail;
    }

    const origin = meta.origin || SOURCE_ORIGINS[sourceId] || CONFIG.ORIGENES.MANUAL;
    return this.twinSync.dispatchCommand(rawCode, {
      ...meta,
      origin
    });
  }

  /**
   * Paro prioritario global a 0 ms: detiene el modelo 3D, cancela fuentes automatizadas,
   * cancela DEMO RDS si aplica y solicita PARAR (5) en backend si está en REAL.
   */
  async triggerEmergencyStop(reason = "STOP_GLOBAL_0MS") {
    this.joystick?.lockInput?.("Paro de emergencia aplicado");

    // 1. Notificación síncrona 0 ms a todas las fuentes
    for (const handler of this.sources.values()) {
      if (typeof handler?.onEmergencyStop === "function") {
        try {
          handler.onEmergencyStop(reason);
        } catch {
          // No interrumpir propagación a las demás fuentes
        }
      }
    }

    // 2. Cancelar secuencia DEMO en RDS si estaba corriendo en modo REAL
    if (this.twinSync.isRealMode() && this.demoController) {
      try {
        await this.demoController.cancelarDemoActiva?.(true);
      } catch {
        // Continuar igualmente con PARAR (5)
      }
    }

    // 3. Parar 3D inmediato + envío de PARAR (5) con origen CONTROL-STOP si está en REAL
    const stopRes = await this.twinSync.dispatchCommand(CONFIG.COMANDOS.PARAR.codigo, {
      origin: CONFIG.ORIGENES.STOP,
      label: "STOP GLOBAL (0 ms)",
      isEmergencyStop: true
    });

    this._syncJoystickLock();
    this.onEmergencyStop?.(reason, stopRes);
    return { stopped: true, reason, stopRes };
  }

  async _haltBeforeSwitch(reason) {
    this.twinSync.motionEngine.stopImmediate(reason);
    if (this.twinSync.isRealArmed()) {
      await this.twinSync.dispatchCommand(CONFIG.COMANDOS.PARAR.codigo, {
        origin: CONFIG.ORIGENES.STOP,
        label: `PARAR (${reason})`,
        isEmergencyStop: false
      });
    }
  }

  _syncJoystickLock() {
    if (!this.joystick) return;
    if (this.activeSource === INPUT_SOURCES.MANUAL) {
      this.joystick.unlockInput?.();
    } else {
      this.joystick.lockInput?.(`Fuente activa: ${SOURCE_LABELS[this.activeSource] || this.activeSource}`);
    }
  }

  bindLifecycleHooks() {
    if (this._lifecycleBound || typeof window === "undefined") return;
    this._lifecycleBound = true;

    const releaseAutomatedResources = (reason) => {
      this.twinSync.motionEngine.stopImmediate(reason);
      for (const [id, handler] of this.sources.entries()) {
        if (id !== INPUT_SOURCES.MANUAL && typeof handler?.deactivate === "function") {
          Promise.resolve(handler.deactivate(reason)).catch(() => {});
        }
      }
      if (this.twinSync.isRealArmed()) {
        this.twinSync
          .dispatchCommand(CONFIG.COMANDOS.PARAR.codigo, {
            origin: CONFIG.ORIGENES.STOP,
            label: `PARAR (${reason})`,
            isEmergencyStop: false
          })
          .catch(() => {});
      }
    };

    if (typeof document !== "undefined") {
      document.addEventListener("visibilitychange", () => {
        if (document.hidden) {
          releaseAutomatedResources("PESTANA_OCULTA");
        }
      });
    }

    window.addEventListener("pagehide", () => {
      releaseAutomatedResources("PAGEHIDE");
    });

    window.addEventListener("offline", () => {
      this.twinSync.handleOffline();
      for (const [id, handler] of this.sources.entries()) {
        if (id !== INPUT_SOURCES.MANUAL && typeof handler?.deactivate === "function") {
          Promise.resolve(handler.deactivate("RED_OFFLINE")).catch(() => {});
        }
      }
    });
  }
}
