/**
 * Sincronizador del Gemelo Digital: modos DEMO (solo 3D local) y REAL (WSS autoritativo).
 * - En DEMO: bloquea cualquier POST /movimientos/ a AWS; opera únicamente sobre TwinMotionEngine.
 * - En REAL: desarmado por defecto; POST /movimientos/ NO mueve el 3D directamente;
 *   el gemelo 3D se actualiza únicamente con eventos WSS válidos del vehículo activo.
 */

import { CONFIG, resolverComandoInfo } from "./config.js?v=22";

export const TWIN_MODES = Object.freeze({
  DEMO: "DEMO",
  REAL: "REAL"
});

export const POSE_STATUS = Object.freeze({
  LOCAL_DEMO: "Simulación local (DEMO sin envío a AWS)",
  ESTIMATED_SYNC: "Pose estimada (sin sensores físicos)",
  UNKNOWN_RECONNECT: "Pose estimada / desconocida tras reconexión (sin sensores)",
  DISARMED_STOP: "Desarmado · Paro prioritario aplicado"
});

function nowMs() {
  return typeof performance !== "undefined" && typeof performance.now === "function"
    ? performance.now()
    : Date.now();
}

export class TwinSyncController {
  constructor({
    motionEngine,
    apiClient,
    wsClient,
    uiState,
    sessionStore,
    onStatusChange = null,
    onTelemetryUpdate = null
  }) {
    if (!motionEngine) {
      throw new Error("TwinSyncController requiere un motionEngine.");
    }
    this.motionEngine = motionEngine;
    this.apiClient = apiClient;
    this.wsClient = wsClient;
    this.uiState = uiState;
    this.sessionStore = sessionStore;
    this.onStatusChange = typeof onStatusChange === "function" ? onStatusChange : null;
    this.onTelemetryUpdate = typeof onTelemetryUpdate === "function" ? onTelemetryUpdate : null;

    this.mode = TWIN_MODES.DEMO;
    this.realArmed = false;

    this.poseStatusLabel = POSE_STATUS.LOCAL_DEMO;
    this.lastRequestedSummary = "En espera";
    this.lastHttpSummary = "Bloqueado (modo DEMO)";
    this.lastWssSummary = "Sin suscripción (DEMO)";
    this.lastWssLatencyMs = null;
    this.lastServerStateSnapshot = null;

    this.lastStopAtMs = -Infinity;
    this.lastWsSignature = null;
    this.lastWsSignatureAtMs = -Infinity;
    this.pendingHttpCommands = [];
    this.discardedWsCount = 0;

    this._commandEpoch = 0;
    this._movementInFlight = false;
    this._queuedMovement = null;
  }

  _cancelPendingMovements(reason = "SUPERSEDED") {
    this._commandEpoch += 1;
    if (this._queuedMovement) {
      const prev = this._queuedMovement;
      this._queuedMovement = null;
      prev.resolve({
        ok: false,
        superseded: true,
        mode: TWIN_MODES.REAL,
        httpSent: false,
        moved3D: false,
        code: prev.code,
        reason
      });
    }
    this.apiClient?.abortInFlightMovement?.();
  }

  getMode() {
    return this.mode;
  }

  isRealMode() {
    return this.mode === TWIN_MODES.REAL;
  }

  isRealArmed() {
    return this.isRealMode() && this.realArmed;
  }

  getSnapshot() {
    const pre = this.getArmingPreconditions();
    return {
      mode: this.mode,
      realArmed: this.realArmed,
      canArmReal: pre.ok,
      armingReasons: pre.reasons,
      preconditions: pre.details,
      poseStatusLabel: this.poseStatusLabel,
      lastRequestedSummary: this.lastRequestedSummary,
      lastHttpSummary: this.lastHttpSummary,
      lastWssSummary: this.lastWssSummary,
      lastWssLatencyMs: this.lastWssLatencyMs,
      lastServerStateSnapshot: this.lastServerStateSnapshot,
      discardedWsCount: this.discardedWsCount
    };
  }

  getArmingPreconditions() {
    const authenticated = Boolean(this.sessionStore?.isAuthenticated());
    const vehicleId = this.sessionStore?.getActiveVehicleId();
    const hasVehicle = Boolean(vehicleId && Number(vehicleId) > 0);
    const apiAvailable = Boolean(this.uiState?.isApiAvailable?.());
    const wsConnected = Boolean(this.wsClient?.isConnected?.());
    const isReal = this.isRealMode();

    const reasons = [];
    if (!isReal) reasons.push("Cambia el Gemelo a modo REAL");
    if (!authenticated) reasons.push("Inicia sesión en Administración / Catálogo");
    if (!hasVehicle) reasons.push("Selecciona una unidad autorizada");
    if (!apiAvailable) reasons.push("API AWS no disponible");
    if (!wsConnected) reasons.push("Canal WebSocket WSS desconectado");

    return {
      ok: reasons.length === 0,
      reasons,
      details: {
        isRealMode: isReal,
        authenticated,
        hasVehicle,
        apiAvailable,
        wsConnected
      }
    };
  }

  async setMode(nextMode, { sendStopIfArmed = false } = {}) {
    const normalized = String(nextMode || "").toUpperCase() === TWIN_MODES.REAL
      ? TWIN_MODES.REAL
      : TWIN_MODES.DEMO;

    if (normalized === this.mode) {
      return this.getSnapshot();
    }

    const wasArmed = this.isRealArmed();
    this._cancelPendingMovements("CAMBIO_MODO");
    this.motionEngine.stopImmediate("CAMBIO_MODO");
    this.pendingHttpCommands = [];
    this.realArmed = false;
    this.mode = normalized;

    if (wasArmed && sendStopIfArmed) {
      await this._sendRemotePriorityStop("CAMBIO_A_MODO_DEMO", CONFIG.ORIGENES.STOP);
    }

    if (this.mode === TWIN_MODES.DEMO) {
      this.poseStatusLabel = POSE_STATUS.LOCAL_DEMO;
      this.lastHttpSummary = "Bloqueado en modo DEMO (sin POST AWS)";
      this.lastWssSummary = "Modo DEMO local (sin eco WSS)";
      this.uiState?.clearAlert?.();
    } else {
      this.poseStatusLabel = POSE_STATUS.ESTIMATED_SYNC;
      this.lastHttpSummary = "Desarmado (pulsa Armar REAL para habilitar envíos físicos)";
      this.lastWssSummary = this.wsClient?.isConnected?.()
        ? "WSS en línea (esperando armado)"
        : "WSS desconectado";
    }

    this._emitStatus("MODE_CHANGED");
    this._emitTelemetry();
    return this.getSnapshot();
  }

  armReal() {
    const pre = this.getArmingPreconditions();
    if (!pre.ok) {
      this.uiState?.showAlert?.(`No se puede armar modo REAL: ${pre.reasons[0]}.`);
      this._emitStatus("ARM_BLOCKED");
      return { ok: false, reasons: pre.reasons };
    }

    this.realArmed = true;
    this.poseStatusLabel = POSE_STATUS.ESTIMATED_SYNC;
    this.uiState?.clearAlert?.();
    this._emitStatus("REAL_ARMED");
    this._emitTelemetry();
    return { ok: true, reasons: [] };
  }

  async disarmReal(reason = "DESARME_MANUAL", { sendStop = false } = {}) {
    const hadArmed = this.realArmed;
    this._cancelPendingMovements(reason);
    this.motionEngine.stopImmediate(reason);
    this.realArmed = false;
    this.pendingHttpCommands = [];

    if (this.isRealMode()) {
      this.poseStatusLabel = POSE_STATUS.DISARMED_STOP;
      this.lastHttpSummary = `Desarmado (${reason})`;
    }

    let stopRes = null;
    if (sendStop && hadArmed) {
      stopRes = await this._sendRemotePriorityStop(reason, CONFIG.ORIGENES.STOP);
    }

    this._emitStatus("REAL_DISARMED");
    this._emitTelemetry();
    return { disarmed: true, reason, stopRes };
  }

  /**
   * Despacha un comando proveniente de la fuente activa en el árbitro.
   * - En DEMO: actualiza solo el modelo 3D local; jamás envía HTTP a AWS.
   * - En REAL: envía HTTP POST /movimientos/; NUNCA mueve el modelo 3D por HTTP 200
   *   (solo PARAR (5) detiene el 3D a 0 ms por seguridad; los demás esperan evento WSS).
   */
  async dispatchCommand(rawCode, {
    origin = CONFIG.ORIGENES.MANUAL,
    durationMs = null,
    label = null,
    commandKey = null,
    isEmergencyStop = false
  } = {}) {
    const code = Number(rawCode);
    const cmdInfo = resolverComandoInfo(commandKey ?? code);

    if (!Number.isInteger(code) || !CONFIG.VALID_COMMAND_CODES.includes(code) || !cmdInfo) {
      return {
        ok: false,
        rejected: true,
        reason: `Código ${rawCode} rechazado (no pertenece al catálogo oficial de 13 comandos).`
      };
    }

    const displayLabel = label || cmdInfo.etiqueta;
    const hora = new Date().toLocaleTimeString();

    if (this.mode === TWIN_MODES.DEMO) {
      this.lastRequestedSummary = `${displayLabel} (${code}) [${origin}] · ${hora}`;
      this.lastHttpSummary = "Bloqueado (solo simulador DEMO local)";
      this.poseStatusLabel = POSE_STATUS.LOCAL_DEMO;
      this.uiState?.markCommandRequested?.(`${displayLabel} · DEMO`, code);

      const motionRes = this.motionEngine.applyCommand(code, {
        durationMs,
        userInteraction: true,
        origin,
        reason: isEmergencyStop ? "STOP_DEMO_LOCAL" : "DEMO_LOCAL"
      });

      this._emitTelemetry();
      return {
        ok: Boolean(motionRes.ok),
        mode: TWIN_MODES.DEMO,
        localOnly: true,
        httpSent: false,
        moved3D: Boolean(motionRes.ok),
        code
      };
    }

    // ===== MODO REAL =====
    const vehicleId = this.sessionStore?.getActiveVehicleId?.();

    if (code === CONFIG.COMANDOS.PARAR.codigo) {
      this.lastStopAtMs = nowMs();
      this._cancelPendingMovements("PARAR_PRIORITARIO_REAL");
      this.pendingHttpCommands = [];
      this.motionEngine.stopImmediate("PARAR_PRIORITARIO_REAL");
      this.lastRequestedSummary = `PARAR (5) [${origin}] · ${hora}`;

      if (!this.sessionStore?.isAuthenticated?.() || !vehicleId) {
        this.lastHttpSummary = "PARAR aplicado en 3D (sin sesión/vehículo para HTTP)";
        this._emitStatus("LOCAL_STOP_ONLY");
        this._emitTelemetry();
        return { ok: true, mode: TWIN_MODES.REAL, localStopOnly: true, httpSent: false, moved3D: true, code };
      }

      this.uiState?.markCommandRequested?.("PARAR (0 ms)", code);
      const stopResult = await this._sendRemotePriorityStop("PARAR_PRIORITARIO", origin);
      this._emitStatus("PRIORITY_STOP");
      this._emitTelemetry();
      return {
        ok: Boolean(stopResult?.ok),
        mode: TWIN_MODES.REAL,
        httpSent: true,
        moved3D: true, // PARAR detiene 0 ms sin esperar eco
        code,
        httpStatus: stopResult?.status || 0
      };
    }

    const pre = this.getArmingPreconditions();
    if (!this.realArmed || !pre.ok) {
      const reason = !this.realArmed
        ? "Modo REAL desarmado: habilita el armado manual antes de enviar comandos físicos."
        : pre.reasons[0];
      this.uiState?.showAlert?.(reason);
      return {
        ok: false,
        blocked: true,
        mode: TWIN_MODES.REAL,
        httpSent: false,
        moved3D: false,
        reason
      };
    }

    if (!this.sessionStore?.isCommandAllowed?.(code)) {
      const reason = `El comando ${displayLabel} (${code}) no está habilitado para esta unidad o rol.`;
      this.uiState?.showAlert?.(reason);
      return {
        ok: false,
        blocked: true,
        mode: TWIN_MODES.REAL,
        httpSent: false,
        moved3D: false,
        reason
      };
    }

    const entry = {
      code,
      vehicleId,
      origin,
      durationMs,
      displayLabel,
      hora,
      epoch: this._commandEpoch
    };

    if (this._movementInFlight) {
      this.apiClient?.abortInFlightMovement?.();
      if (this._queuedMovement) {
        const replaced = this._queuedMovement;
        this._queuedMovement = null;
        replaced.resolve({
          ok: false,
          superseded: true,
          mode: TWIN_MODES.REAL,
          httpSent: false,
          moved3D: false,
          code: replaced.code,
          reason: "REPLACED_IN_QUEUE"
        });
      }
      return new Promise((resolve, reject) => {
        this._queuedMovement = { ...entry, resolve, reject };
      });
    }

    return this._executeMovementReal(entry);
  }

  async _executeMovementReal(entry) {
    const { code, vehicleId, origin, durationMs, displayLabel, hora, epoch } = entry;
    this._movementInFlight = true;

    this.lastRequestedSummary = `${displayLabel} (${code}) [${origin}] · ${hora}`;
    this.lastHttpSummary = "Enviando POST /movimientos/...";
    this.uiState?.markCommandRequested?.(displayLabel, code);
    this._emitTelemetry();

    const sentAtMs = nowMs();
    this._enqueuePendingCorrelation({ code, origin, durationMs, sentAtMs });

    try {
      const res = await this.apiClient.enviarMovimiento(code, vehicleId, origin);
      if (epoch !== this._commandEpoch) {
        return {
          ok: false,
          superseded: true,
          mode: TWIN_MODES.REAL,
          httpSent: true,
          moved3D: false,
          code,
          reason: "SUPERSEDED_DURING_HTTP"
        };
      }
      this.lastHttpSummary = `HTTP ${res.status} aceptado (eco pendiente WSS) · ${hora}`;
      this.uiState?.markCommandAcceptedByApi?.(`${displayLabel} (esperando WSS)`, res.status);
      this._emitTelemetry();
      // Regla estricta: HTTP 200 NO mueve el modelo 3D. Espera evento WSS válido.
      return {
        ok: true,
        mode: TWIN_MODES.REAL,
        httpSent: true,
        httpStatus: res.status,
        moved3D: false,
        awaitingWss: true,
        code
      };
    } catch (error) {
      if (error?.abortedByNewerCommand || error?.name === "MovementSupersededError") {
        return {
          ok: false,
          superseded: true,
          mode: TWIN_MODES.REAL,
          httpSent: false,
          moved3D: false,
          code,
          reason: "ABORTED_BY_NEWER_COMMAND"
        };
      }
      const status = Number(error?.status || 0);
      this.lastHttpSummary = `Fallo HTTP ${status || "RED"}: ${error?.message || "Error"}`;
      this._emitTelemetry();

      if (status === 401 || status === 403 || status === 0 || status >= 500) {
        await this.disarmReal(`HTTP_${status || "RED"}`, { sendStop: false });
      }
      throw error;
    } finally {
      this._movementInFlight = false;
      if (this._queuedMovement) {
        const next = this._queuedMovement;
        this._queuedMovement = null;
        if (next.epoch === this._commandEpoch && this.isRealArmed()) {
          this._executeMovementReal(next).then(next.resolve, next.reject);
        } else {
          next.resolve({
            ok: false,
            superseded: true,
            mode: TWIN_MODES.REAL,
            httpSent: false,
            moved3D: false,
            code: next.code,
            reason: "CANCELLED_BEFORE_SEND"
          });
        }
      }
    }
  }

  /**
   * Procesa eventos entrantes del WebSocket en tiempo real.
   * Solo mueve el gemelo 3D cuando está en modo REAL, filtrado por vehículo activo y catálogo válido.
   */
  handleWsEvent(payload) {
    if (!payload || typeof payload !== "object") {
      return { applied: false, reason: "INVALID_PAYLOAD" };
    }

    const evento = String(payload.evento || "").trim().toUpperCase();
    if (!evento || evento === "PONG" || evento === "INICIO_DEMO") {
      return { applied: false, reason: "NON_MOTION_EVENT" };
    }

    if (evento === "SOPORTE_REVOCADO") {
      if (this.sessionStore?.getRole?.() === "ADMIN") {
        this.disarmReal("SOPORTE_REVOCADO", { sendStop: false });
      }
      return { applied: false, reason: "SOPORTE_REVOCADO" };
    }

    if (this.mode !== TWIN_MODES.REAL) {
      return { applied: false, reason: "IGNORED_IN_DEMO_MODE" };
    }

    const activeVehicleId = Number(this.sessionStore?.getActiveVehicleId?.() || 0);
    const eventVehicleId = Number(payload._vehicleId || payload.id_vehiculo || 0);
    if (activeVehicleId && eventVehicleId && eventVehicleId !== activeVehicleId) {
      this.discardedWsCount += 1;
      return { applied: false, reason: "VEHICLE_MISMATCH" };
    }

    const hora = new Date().toLocaleTimeString();

    if (evento === "ESTADO_ACTUAL") {
      this.lastServerStateSnapshot = payload.estado || null;
      this.lastWssSummary = `ESTADO_ACTUAL (solo informativo, sin replay) · ${hora}`;
      this._emitTelemetry();
      return { applied: false, reason: "STATE_SNAPSHOT_NO_REPLAY" };
    }

    if (evento === "FIN_DEMO" || evento === "DEMO_FINALIZADA" || evento === "DEMO_CANCELADA") {
      const receivedAtMs = Number.isFinite(payload._receivedAtMs) ? payload._receivedAtMs : nowMs();
      this.motionEngine.applyCommand(CONFIG.COMANDOS.PARAR.codigo, {
        wssReceivedAtMs: receivedAtMs,
        origin: evento,
        reason: evento
      });
      this.lastWssSummary = `${evento} → PARAR local · ${hora}`;
      this.lastWssLatencyMs = this.motionEngine.getTelemetry().lastWssToRenderLatencyMs;
      this._emitTelemetry();
      return { applied: true, code: 5, evento };
    }

    if (evento !== "NUEVO_MOVIMIENTO" && evento !== "MOVIMIENTO_DEMO") {
      return { applied: false, reason: "UNHANDLED_EVENT" };
    }

    const rawCmd =
      payload.codigo_comando ??
      resolverComandoInfo(payload.nombre_comando ?? payload.comando ?? payload.id_comando)?.codigo ??
      null;
    const code = Number(rawCmd);

    if (!Number.isInteger(code) || !CONFIG.VALID_COMMAND_CODES.includes(code)) {
      this.discardedWsCount += 1;
      this.lastWssSummary = `Descartado ${evento}: código inválido (${rawCmd})`;
      this._emitTelemetry();
      return { applied: false, reason: "INVALID_OR_FORBIDDEN_CODE" };
    }

    const receivedAtMs = Number.isFinite(payload._receivedAtMs) ? payload._receivedAtMs : nowMs();

    // Descartar eventos de movimiento rezagados justo después de un STOP prioritario
    if (code !== CONFIG.COMANDOS.PARAR.codigo && receivedAtMs - this.lastStopAtMs < 250) {
      this.discardedWsCount += 1;
      this.lastWssSummary = `Descartado ${evento} (#${code}): obsoleto tras PARAR reciente`;
      this._emitTelemetry();
      return { applied: false, reason: "STALE_AFTER_STOP" };
    }

    // Ventana de deduplicación ante falta de id_movimiento/secuencia/timestamp en backend
    const originLabel = String(payload.origen || evento).trim();
    const signature = `${eventVehicleId || activeVehicleId}:${evento}:${code}:${originLabel}`;
    if (
      code !== CONFIG.COMANDOS.PARAR.codigo &&
      this.lastWsSignature === signature &&
      receivedAtMs - this.lastWsSignatureAtMs < 120
    ) {
      this.discardedWsCount += 1;
      return { applied: false, reason: "DUPLICATE_EVENT_WINDOW" };
    }
    this.lastWsSignature = signature;
    this.lastWsSignatureAtMs = receivedAtMs;

    let durationMs = null;
    if (evento === "MOVIMIENTO_DEMO" && Number(payload.duracion_ms) > 0) {
      durationMs = Number(payload.duracion_ms);
    } else {
      const correlated = this._consumePendingCorrelation(code, receivedAtMs);
      if (correlated?.durationMs) {
        durationMs = correlated.durationMs;
      }
    }

    const motionRes = this.motionEngine.applyCommand(code, {
      durationMs,
      wssReceivedAtMs: receivedAtMs,
      origin: originLabel,
      reason: evento
    });

    const cmdInfo = resolverComandoInfo(code);
    this.lastWssLatencyMs = this.motionEngine.getTelemetry().lastWssToRenderLatencyMs;
    this.poseStatusLabel = POSE_STATUS.ESTIMATED_SYNC;
    this.lastWssSummary = `${evento} (eco RDS) · ${cmdInfo?.etiqueta || code} [${originLabel}] · ${hora}`;
    this._emitTelemetry();

    return {
      applied: Boolean(motionRes.ok),
      code,
      evento,
      latencyMs: this.lastWssLatencyMs
    };
  }

  handleWsUnexpectedClose(detail = {}) {
    if (this.mode !== TWIN_MODES.REAL) return;
    const wasArmed = this.realArmed;
    this._cancelPendingMovements("WSS_DESCONECTADO");
    this.motionEngine.stopImmediate("WSS_DESCONECTADO");
    this.realArmed = false;
    this.pendingHttpCommands = [];
    this.poseStatusLabel = POSE_STATUS.DISARMED_STOP;
    this.lastWssSummary = `WSS perdido (${detail.code || "cierre inesperado"})`;
    if (wasArmed) {
      this.uiState?.showAlert?.("Conexión WSS perdida: el modo REAL fue desarmado y el gemelo detenido por seguridad.");
    }
    this._emitStatus("WS_UNEXPECTED_CLOSE");
    this._emitTelemetry();
  }

  handleOffline() {
    this._cancelPendingMovements("RED_OFFLINE");
    this.motionEngine.stopImmediate("RED_OFFLINE");
    if (this.mode === TWIN_MODES.REAL) {
      this.realArmed = false;
      this.pendingHttpCommands = [];
      this.poseStatusLabel = POSE_STATUS.DISARMED_STOP;
      this.lastWssSummary = "Navegador offline · REAL desarmado";
      this.uiState?.showAlert?.("Sin conexión de red (offline): modo REAL desarmado y vehículo detenido localmente.");
    }
    this._emitStatus("OFFLINE");
    this._emitTelemetry();
  }

  handleAuthOrSupportFailure(reason = "AUTH_ERROR") {
    this._cancelPendingMovements(reason);
    this.motionEngine.stopImmediate(reason);
    if (this.mode === TWIN_MODES.REAL) {
      this.realArmed = false;
      this.pendingHttpCommands = [];
      this.poseStatusLabel = POSE_STATUS.DISARMED_STOP;
    }
    this._emitStatus("AUTH_FAILURE");
    this._emitTelemetry();
  }

  /**
   * Al reconectar WSS: solicita estado actual informativo, mantiene modo REAL desarmado
   * y etiqueta la pose como desconocida/estimada sin reproducir órdenes previas.
   */
  async handleWsReconnected(vehicleId = this.sessionStore?.getActiveVehicleId?.()) {
    this._cancelPendingMovements("WSS_RECONECTADO");
    this.motionEngine.stopImmediate("WSS_RECONECTADO");
    this.realArmed = false;
    this.pendingHttpCommands = [];
    this.poseStatusLabel = POSE_STATUS.UNKNOWN_RECONNECT;
    this.lastWssSummary = "WSS reconectado · consultando último estado sin replay";

    if (vehicleId && this.apiClient?.obtenerUltimoEstadoVehiculo && this.sessionStore?.isAuthenticated?.()) {
      try {
        this.lastServerStateSnapshot = await this.apiClient.obtenerUltimoEstadoVehiculo(vehicleId);
      } catch {
        this.lastServerStateSnapshot = null;
      }
    }

    this._emitStatus("WS_RECONNECTED");
    this._emitTelemetry();
    return this.getSnapshot();
  }

  async _sendRemotePriorityStop(reason, origin = CONFIG.ORIGENES.STOP) {
    const vehicleId = this.sessionStore?.getActiveVehicleId?.();
    if (!this.sessionStore?.isAuthenticated?.() || !vehicleId || !this.apiClient) {
      return { ok: false, skipped: true };
    }
    try {
      const res = await this.apiClient.enviarMovimiento(CONFIG.COMANDOS.PARAR.codigo, vehicleId, origin);
      const hora = new Date().toLocaleTimeString();
      this.lastHttpSummary = `HTTP ${res.status} · PARAR (5) [${origin}] · ${hora}`;
      this.uiState?.markCommandAcceptedByApi?.(`PARAR (${reason})`, res.status);
      return { ok: true, status: res.status };
    } catch (error) {
      this.lastHttpSummary = `Error HTTP enviando PARAR (5): ${error?.message || "red"}`;
      return { ok: false, status: Number(error?.status || 0), error };
    }
  }

  _enqueuePendingCorrelation({ code, origin, durationMs, sentAtMs }) {
    const cutoff = sentAtMs - 4000;
    this.pendingHttpCommands = this.pendingHttpCommands.filter((item) => item.sentAtMs >= cutoff);
    this.pendingHttpCommands.push({ code, origin, durationMs, sentAtMs });
  }

  _consumePendingCorrelation(code, now) {
    const cutoff = now - 4000;
    this.pendingHttpCommands = this.pendingHttpCommands.filter((item) => item.sentAtMs >= cutoff);
    const idx = this.pendingHttpCommands.findIndex((item) => item.code === code);
    if (idx === -1) return null;
    const [matched] = this.pendingHttpCommands.splice(idx, 1);
    return matched;
  }

  _emitStatus(reason) {
    this.onStatusChange?.(reason, this.getSnapshot());
  }

  _emitTelemetry() {
    this.onTelemetryUpdate?.(this.getSnapshot());
  }
}
