/**
 * Controlador de Movimientos (movementController.js - v22)
 * Encamina acciones manuales de botones hacia el ControlArbitrator y TwinSyncController.
 */

import { CONFIG } from "./config.js?v=22";
import { apiClient } from "./apiClient.js?v=22";
import { uiState } from "./uiState.js?v=22";
import { sessionStore } from "./sessionStore.js?v=22";

const PULSE_DURATIONS_MS = {
  LUZ: 300,
  SONIDO: 300,
  ENCENDER: 500,
  APAGAR: 3000
};

class MovementController {
  constructor() {
    this.activeCommandKey = null;
    this.lastSentTimestamp = 0;
    this.requestSequence = 0;
    this.onEmergencyStopCallback = null;
    this.onSupportRevokedCallback = null;
    this.externalDispatcher = null;
    this.externalEmergencyStopHandler = null;
  }

  get isDemoRunning() {
    return uiState.isDemoCurrentlyRunning();
  }

  setDemoRunningState(isRunning, badgeText = null) {
    uiState.syncDemoLockState(isRunning, badgeText || (isRunning ? "En ejecución" : "Inactiva"));
  }

  setCommandDispatcher(dispatcherFn) {
    this.externalDispatcher = typeof dispatcherFn === "function" ? dispatcherFn : null;
  }

  setEmergencyStopHandler(stopFn) {
    this.externalEmergencyStopHandler = typeof stopFn === "function" ? stopFn : null;
  }

  onEmergencyStop(callback) {
    this.onEmergencyStopCallback = callback;
  }

  onSupportRevoked(callback) {
    this.onSupportRevokedCallback = callback;
  }

  _isAdminSupportRevokedError(error) {
    if (sessionStore.getRole() !== "ADMIN") return false;
    if (Number(error?.status) !== 403) return false;
    const msg = String(error?.message || error?.data?.detail || "");
    return /soporte/i.test(msg);
  }

  async executeCommand(commandKey, options = { fromJoystick: false, force: false }) {
    const cmdInfo = CONFIG.COMANDOS[commandKey];
    if (!cmdInfo) {
      uiState.showAlert(`Comando no reconocido en catálogo: ${commandKey}`);
      return false;
    }

    if (commandKey === "PARAR") {
      return await this.triggerPriorityStop();
    }

    if (this.isDemoRunning) {
      uiState.showAlert("Hay una secuencia DEMO en ejecución. Presiona DETENER o Parar antes de usar controles manuales.");
      return false;
    }

    const isPulseCommand = Object.prototype.hasOwnProperty.call(PULSE_DURATIONS_MS, commandKey);
    if (!options.fromJoystick && !isPulseCommand && this.activeCommandKey === commandKey) {
      return await this.triggerPriorityStop();
    }

    const now = Date.now();
    if (
      options.fromJoystick &&
      !options.force &&
      this.activeCommandKey === commandKey &&
      now - this.lastSentTimestamp < CONFIG.JOYSTICK_COOLDOWN_MS
    ) {
      return false;
    }

    if (options.fromJoystick && this.activeCommandKey === commandKey) {
      return false;
    }

    if (!isPulseCommand) {
      this.activeCommandKey = commandKey;
      uiState.clearAllButtonStates();
    }

    this.lastSentTimestamp = now;
    const currentSeq = ++this.requestSequence;

    uiState.setButtonState(commandKey, "sending");
    window.dispatchEvent(new CustomEvent("iot-guest-activity"));

    try {
      if (this.externalDispatcher) {
        const result = await this.externalDispatcher(cmdInfo, {
          commandKey,
          fromJoystick: Boolean(options.fromJoystick)
        });
        if (currentSeq !== this.requestSequence && !isPulseCommand) {
          return false;
        }
        if (result?.superseded) {
          return false;
        }
        if (!result?.ok) {
          this.activeCommandKey = null;
          uiState.setButtonState(commandKey, result?.blocked ? "idle" : "error");
          if (result?.reason && !result?.silent) {
            uiState.showAlert(result.reason);
          }
          return false;
        }
      } else {
        const idVehiculo = sessionStore.getActiveVehicleId();
        if (!sessionStore.isAuthenticated() || !idVehiculo) {
          uiState.setButtonState(commandKey, "idle");
          uiState.showAlert("Inicia sesión y selecciona una unidad autorizada antes de operar.");
          return false;
        }
        if (!sessionStore.isCommandAllowed(cmdInfo.codigo)) {
          uiState.setButtonState(commandKey, "idle");
          uiState.showAlert(`El comando ${cmdInfo.etiqueta} no está habilitado para esta unidad o rol.`);
          return false;
        }
        uiState.markCommandRequested(cmdInfo.etiqueta, cmdInfo.codigo);
        const res = await apiClient.enviarMovimiento(cmdInfo.codigo, idVehiculo, CONFIG.ORIGENES.MANUAL);
        if (currentSeq !== this.requestSequence && !isPulseCommand) {
          return false;
        }
        uiState.markCommandAcceptedByApi(cmdInfo.etiqueta, res.status);
      }

      uiState.setButtonState(commandKey, "active");

      if (isPulseCommand) {
        const pulseMs = PULSE_DURATIONS_MS[commandKey] || 400;
        setTimeout(() => {
          uiState.setButtonState(commandKey, "idle");
        }, pulseMs);
      }

      return true;
    } catch (error) {
      if (this._isAdminSupportRevokedError(error)) {
        this.activeCommandKey = null;
        uiState.clearAllButtonStates();
        uiState.setJoystickLabel("Centro · Neutro", false);
        this.onSupportRevokedCallback?.({
          idVehiculo: sessionStore.getActiveVehicleId(),
          mensaje: error.message || "El Modo Soporte de esta unidad fue revocado o expiró."
        });
        return false;
      }
      if (currentSeq === this.requestSequence) {
        this.activeCommandKey = null;
        uiState.setButtonState(commandKey, "error");
        uiState.showAlert(`No se pudo enviar ${cmdInfo.etiqueta}: ${error.message}`);
      }
      return false;
    }
  }

  async triggerPriorityStop() {
    this.activeCommandKey = null;
    const stopSeq = ++this.requestSequence;

    uiState.clearAllButtonStates();
    uiState.setButtonState("PARAR", "sending");
    uiState.setJoystickLabel("Centro · Neutro", false);

    if (this.isDemoRunning && this.onEmergencyStopCallback) {
      this.onEmergencyStopCallback();
    }

    try {
      if (this.externalEmergencyStopHandler) {
        await this.externalEmergencyStopHandler("BOTON_STOP_MANUAL");
      } else {
        const idVehiculo = sessionStore.getActiveVehicleId();
        if (!sessionStore.isAuthenticated() || !idVehiculo) {
          uiState.setButtonState("PARAR", "idle");
          return false;
        }
        const stopCmd = CONFIG.COMANDOS.PARAR;
        uiState.markCommandRequested(stopCmd.etiqueta, stopCmd.codigo);
        const res = await apiClient.enviarMovimiento(stopCmd.codigo, idVehiculo, CONFIG.ORIGENES.STOP);
        if (stopSeq === this.requestSequence) {
          uiState.markCommandAcceptedByApi(stopCmd.etiqueta, res.status);
        }
      }

      uiState.setButtonState("PARAR", "active");
      setTimeout(() => {
        uiState.setButtonState("PARAR", "idle");
      }, 350);
      return true;
    } catch (error) {
      if (this._isAdminSupportRevokedError(error)) {
        this.activeCommandKey = null;
        uiState.clearAllButtonStates();
        uiState.setJoystickLabel("Centro · Neutro", false);
        this.onSupportRevokedCallback?.({
          idVehiculo: sessionStore.getActiveVehicleId(),
          mensaje: error.message || "El Modo Soporte de esta unidad fue revocado o expiró."
        });
        return false;
      }
      uiState.setButtonState("PARAR", "error");
      uiState.showAlert(`Error al enviar paro prioritario: ${error.message}`);
      return false;
    }
  }
}

export const movementController = new MovementController();
