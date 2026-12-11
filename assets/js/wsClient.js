/**
 * Módulo Cliente WebSocket Seguro Compartido (wsClient.js - v20)
 * Autenticado por token, con cambio limpio de vehículo sin conexiones duplicadas.
 */

import { CONFIG } from "./config.js?v=22";
import { uiState } from "./uiState.js?v=22";
import { sessionStore } from "./sessionStore.js?v=22";

class WsClient {
  constructor() {
    this.socket = null;
    this.currentVehicleId = null;
    this.reconnectTimer = null;
    this.pingTimer = null;
    this.lastPongAtMs = 0;
    this.awaitingPong = false;
    this.manualDisconnect = false;
    this.hasConnectedOnce = false;
    this.reconnectAttempts = 0;
    this.eventListeners = new Set();
    this.reconnectListeners = new Set();
    this.connectedListeners = new Set();
    this.unexpectedCloseListeners = new Set();
    this.authErrorListeners = new Set();
  }

  onMessage(callback) {
    this.eventListeners.add(callback);
  }

  onReconnect(callback) {
    this.reconnectListeners.add(callback);
  }

  onConnected(callback) {
    this.connectedListeners.add(callback);
  }

  onUnexpectedClose(callback) {
    this.unexpectedCloseListeners.add(callback);
  }

  onAuthError(callback) {
    this.authErrorListeners.add(callback);
  }

  isConnected() {
    return Boolean(this.socket && this.socket.readyState === WebSocket.OPEN);
  }

  getCurrentVehicleId() {
    return this.currentVehicleId;
  }

  _startKeepAlive() {
    this._stopKeepAlive();
    this.awaitingPong = false;
    const intervalMs = CONFIG.WS_PING_INTERVAL_MS || 25000;
    this.pingTimer = setInterval(() => {
      if (this.socket && this.socket.readyState === WebSocket.OPEN) {
        if (this.awaitingPong) {
          this._stopKeepAlive();
          try {
            this.socket.close(4000, "PONG_TIMEOUT");
          } catch {
            // ignorar
          }
          return;
        }
        try {
          this.awaitingPong = true;
          this.socket.send("ping");
        } catch {
          this.awaitingPong = false;
          // Si falla el envío, el listener close/error manejará la desconexión
        }
      }
    }, intervalMs);
  }

  _stopKeepAlive() {
    this.awaitingPong = false;
    if (this.pingTimer) {
      clearInterval(this.pingTimer);
      this.pingTimer = null;
    }
  }

  disconnect() {
    this.manualDisconnect = true;
    this._stopKeepAlive();
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    if (this.socket) {
      try {
        this.socket.close(1000, "Cambio de unidad o cierre de sesión");
      } catch {
        // ignore
      }
      this.socket = null;
    }
    this.currentVehicleId = null;
    this.hasConnectedOnce = false;
    this.reconnectAttempts = 0;
    uiState.setWsStatus("OFFLINE");
  }

  switchVehicle(idVehiculo) {
    const targetId = idVehiculo ? Number(idVehiculo) : null;
    if (!targetId || !sessionStore.getToken()) {
      this.disconnect();
      return;
    }
    if (
      this.currentVehicleId === targetId &&
      this.socket &&
      (this.socket.readyState === WebSocket.OPEN || this.socket.readyState === WebSocket.CONNECTING)
    ) {
      return;
    }
    this.disconnect();
    this.connect(targetId);
  }

  connect(idVehiculo = sessionStore.getActiveVehicleId()) {
    const token = sessionStore.getToken();
    const targetId = idVehiculo ? Number(idVehiculo) : null;

    if (!token || !targetId) {
      uiState.setWsStatus("OFFLINE");
      return;
    }

    if (
      this.socket &&
      this.currentVehicleId === targetId &&
      (this.socket.readyState === WebSocket.OPEN || this.socket.readyState === WebSocket.CONNECTING)
    ) {
      return;
    }

    this.manualDisconnect = false;
    this.currentVehicleId = targetId;

    const wsUrl = `${CONFIG.WS_BASE_URL}/${targetId}?token=${encodeURIComponent(token)}`;
    uiState.setWsStatus(this.hasConnectedOnce ? "RECONNECTING" : "CONNECTING");

    let ws;
    try {
      ws = new WebSocket(wsUrl);
      this.socket = ws;
    } catch {
      uiState.setWsStatus("OFFLINE");
      this._scheduleReconnect(targetId);
      return;
    }

    ws.addEventListener("open", () => {
      if (this.socket !== ws) return;
      const wasReconnecting = this.hasConnectedOnce;
      this.hasConnectedOnce = true;
      this.reconnectAttempts = 0;
      uiState.setWsStatus("ONLINE");
      this._startKeepAlive();

      if (this.reconnectTimer) {
        clearTimeout(this.reconnectTimer);
        this.reconnectTimer = null;
      }

      this.connectedListeners.forEach((cb) => cb({ vehicleId: targetId, reconnected: wasReconnecting }));

      if (wasReconnecting) {
        this.reconnectListeners.forEach((cb) => cb(targetId));
      }
    });

    ws.addEventListener("message", (event) => {
      if (this.socket !== ws) return;
      this._handleIncomingMessage(event.data);
    });

    ws.addEventListener("error", () => {
      if (this.socket !== ws) return;
      this._stopKeepAlive();
      uiState.setWsStatus("OFFLINE");
    });

    ws.addEventListener("close", (ev) => {
      if (this.socket !== ws) return;
      this._stopKeepAlive();
      this.socket = null;
      uiState.setWsStatus("OFFLINE");

      if (ev.code === 4401 || ev.code === 4403) {
        if (ev.code === 4403) {
          uiState.showAlert("Canal WSS rechazado (403): no tienes permiso para esta unidad.");
        } else {
          uiState.showAlert("Canal WSS rechazado (401): token inválido o expirado.");
        }
        this.authErrorListeners.forEach((cb) =>
          cb({ status: ev.code === 4403 ? 403 : 401, code: ev.code, reason: ev.reason || "AUTH_CLOSE" })
        );
        return;
      }

      if (this.manualDisconnect) {
        return;
      }

      this.unexpectedCloseListeners.forEach((cb) =>
        cb({ vehicleId: targetId, code: ev.code, reason: ev.reason || "" })
      );
      this._scheduleReconnect(targetId);
    });
  }

  _scheduleReconnect(idVehiculo) {
    if (this.reconnectTimer || this.manualDisconnect || !sessionStore.getToken()) return;
    this.reconnectAttempts += 1;
    const delay = Math.min(
      CONFIG.WS_RECONNECT_BASE_MS * Math.pow(1.4, this.reconnectAttempts - 1),
      CONFIG.WS_RECONNECT_MAX_MS
    );

    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      if (this.manualDisconnect || Number(sessionStore.getActiveVehicleId()) !== Number(idVehiculo)) return;
      uiState.setWsStatus("RECONNECTING");
      this.connect(idVehiculo);
    }, Math.round(delay));
  }

  _handleIncomingMessage(rawText) {
    let payload;
    try {
      payload = JSON.parse(rawText);
    } catch {
      return;
    }

    if (payload.evento === "ERROR_AUTH") {
      const msg = payload.mensaje || "Acceso WSS no autorizado.";
      uiState.showAlert(msg);
      this.authErrorListeners.forEach((cb) => cb({ status: 401, code: 4401, reason: msg }));
      this.disconnect();
      return;
    }

    const evento = String(payload.evento || "EVENTO").trim().toUpperCase();
    if (evento === "PONG") {
      this.awaitingPong = false;
      this.lastPongAtMs = Date.now();
      return;
    }

    const activeId = Number(this.currentVehicleId || sessionStore.getActiveVehicleId());
    const enrichedPayload = {
      ...payload,
      _receivedAtMs: typeof performance !== "undefined" ? performance.now() : Date.now(),
      _vehicleId: Number(payload.id_vehiculo || activeId || 0)
    };

    if (evento === "SOPORTE_REVOCADO") {
      const targetId = Number(payload.id_vehiculo || activeId || 0);
      uiState.markWsEventReceived(`SOPORTE_REVOCADO (Vehículo #${targetId || "—"})`);
      if (
        sessionStore.getRole() === "ADMIN" &&
        (!targetId || Number(this.currentVehicleId) === targetId)
      ) {
        this.disconnect();
      }
      this.eventListeners.forEach((cb) => cb(enrichedPayload));
      return;
    }

    if (payload.id_vehiculo && activeId && Number(payload.id_vehiculo) !== activeId) {
      return;
    }

    if (evento === "ESTADO_ACTUAL") {
      uiState.markWsEventReceived(`ESTADO_ACTUAL (Vehículo #${payload.id_vehiculo || activeId})`);
    } else if (evento === "NUEVO_MOVIMIENTO") {
      uiState.markWsEventReceived(
        `NUEVO_MOVIMIENTO · Cmd: ${payload.nombre_comando || payload.id_comando} (#${payload.id_vehiculo})`
      );
    } else if (evento === "MOVIMIENTO_DEMO") {
      const cmdLabel = payload.comando || `Comando #${payload.id_comando}`;
      uiState.markWsEventReceived(`DEMO PASO: ${cmdLabel} (${payload.duracion_ms || 0} ms)`);
      uiState.syncDemoLockState(true, `Paso: ${cmdLabel}`, "warning text-dark");
    } else if (evento === "INICIO_DEMO") {
      uiState.markWsEventReceived(`INICIO_DEMO (Vehículo #${payload.id_vehiculo || activeId})`);
      uiState.syncDemoLockState(true, "En ejecución (WSS)", "warning text-dark");
    } else if (evento === "FIN_DEMO" || evento === "DEMO_FINALIZADA") {
      uiState.markWsEventReceived(`${evento} (Vehículo #${payload.id_vehiculo || activeId})`);
      uiState.syncDemoLockState(false, "Finalizada", "success");
    } else if (evento === "DEMO_CANCELADA") {
      uiState.markWsEventReceived(`DEMO_CANCELADA (Vehículo #${payload.id_vehiculo || activeId})`);
      uiState.syncDemoLockState(false, "Cancelada", "secondary");
    }

    this.eventListeners.forEach((cb) => cb(enrichedPayload));
  }
}

export const wsClient = new WsClient();
