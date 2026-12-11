/**
 * Punto de Entrada Integrado: GEMELO DIGITAL 3D + 4 FUENTES + MONITOREO + ADMINISTRACIÓN (main.js - v22)
 */

import { CONFIG } from "./config.js?v=22";
import { apiClient } from "./apiClient.js?v=22";
import { wsClient } from "./wsClient.js?v=22";
import { uiState } from "./uiState.js?v=22";
import { movementController } from "./movementController.js?v=22";
import { JoystickComponent } from "./joystick.js?v=22";
import { demoController } from "./demoController.js?v=22";
import { navigation } from "./navigation.js?v=22";
import { monitorController } from "./monitorController.js?v=22";
import { sessionStore } from "./sessionStore.js?v=22";
import { adminController } from "./adminController.js?v=22";
import { TwinMotionEngine } from "./twin-motion.js?v=22";
import { TWIN_MODES, TwinSyncController } from "./twin-sync.js?v=22";
import { ControlArbitrator, INPUT_SOURCES, SOURCE_LABELS } from "./inputs/controlArbitrator.js?v=22";
import { CvInputController } from "./inputs/cv/cvInputController.js?v=22";
import { SensorInputController } from "./inputs/sensors/sensorInputController.js?v=22";
import { VoiceInputController, VOICE_STATES } from "./inputs/voice/voiceInputController.js?v=22";

class AppInitializer {
  constructor() {
    this.healthTimer = null;
    this.joystick = null;
    this._supportRevokeInFlight = null;
    this._lastSupportRevoke = { id: null, ts: 0 };
    this._lastTwinUi = { fps: "", coords: "", arm: "", latency: "" };

    this.twinMotion = new TwinMotionEngine({
      enableAudio: true,
      onTelemetry: (telemetry) => this._renderTwinTelemetry(telemetry)
    });

    this.twinSync = new TwinSyncController({
      motionEngine: this.twinMotion,
      apiClient,
      wsClient,
      uiState,
      sessionStore,
      onStatusChange: () => this._renderTwinModeUI(),
      onTelemetryUpdate: () => this._renderSyncTelemetry()
    });

    this.arbitrator = new ControlArbitrator({
      twinSync: this.twinSync,
      demoController,
      onSourceChange: (nextSource) => this._renderInputSourceTabs(nextSource),
      onEmergencyStop: () => {
        movementController.activeCommandKey = null;
        uiState.clearAllButtonStates();
        this._renderTwinModeUI();
      },
      onBlockedCommand: (detail) => {
        uiState.showAlert(`Entrada bloqueada (${detail.sourceId}): la fuente activa es ${detail.activeSource}.`);
      }
    });

    this.cvInput = new CvInputController({
      arbitrator: this.arbitrator,
      sessionStore,
      onStatusUpdate: (snap) => this._renderCvUI(snap)
    });

    this.sensorInput = new SensorInputController({
      arbitrator: this.arbitrator,
      sessionStore,
      onStatusUpdate: (snap) => this._renderSensorsUI(snap)
    });

    this.voiceInput = new VoiceInputController({
      arbitrator: this.arbitrator,
      sessionStore,
      onStatusUpdate: (snap) => this._renderVoiceUI(snap)
    });
  }

  async start() {
    navigation.init();
    adminController.init();
    demoController.setRealArmedGuard(() => this.twinSync.isRealArmed());
    this.arbitrator.bindLifecycleHooks();

    if (typeof document !== "undefined") {
      document.addEventListener("visibilitychange", () => {
        if (document.hidden) {
          this.twinMotion.stop();
          this.twinMotion.viewer?.audio?.sync(false);
        } else if (navigation.currentView === "control") {
          this.twinMotion.resize();
          this.twinMotion.start();
        }
      });
    }

    if (typeof window !== "undefined") {
      window.addEventListener("pagehide", () => {
        this.twinMotion.dispose();
      });
    }

    adminController.configureCallbacks({
      onSessionReady: () => this.onSessionAuthenticated(),
      onVehicleSelected: (id) => this.selectActiveVehicle(id),
      onDemosUpdated: () => demoController.cargarCatalogoDemos(),
      onLogout: (skipRemote) => this.handleLogout(skipRemote),
      onSupportRevoked: (info) => this.handleSupportRevoked(info)
    });

    sessionStore.onChange((reason) => {
      if (reason === "vehicles") {
        this._renderHeaderVehicleSelector();
      }
      this._renderTwinModeUI();
    });

    wsClient.onMessage((payload) => {
      this.twinSync.handleWsEvent(payload);
      const evento = String(payload?.evento || "").trim().toUpperCase();
      if (evento === "SOPORTE_REVOCADO" && sessionStore.getRole() === "ADMIN") {
        this.handleSupportRevoked({
          idVehiculo: payload.id_vehiculo ? Number(payload.id_vehiculo) : null,
          mensaje: payload.mensaje || "El Modo Soporte de esta unidad fue revocado.",
          feedbackType: payload.cerrado_por_rol === "ADMIN" ? "info" : "warning",
          forceSync: false
        });
      }
    });

    wsClient.onConnected(() => {
      this._renderTwinModeUI();
    });

    wsClient.onUnexpectedClose((detail) => {
      this.twinSync.handleWsUnexpectedClose(detail);
    });

    wsClient.onAuthError((detail) => {
      this.twinSync.handleAuthOrSupportFailure(detail?.reason || "WSS_AUTH_ERROR");
      if (detail?.status === 401) {
        this.handleLogout(true, "Tu sesión WSS expiró. Inicia sesión nuevamente.");
      }
    });

    wsClient.onReconnect((vehicleId) => {
      this.twinSync.handleWsReconnected(vehicleId);
    });

    movementController.onSupportRevoked(({ idVehiculo, mensaje }) => {
      this.twinSync.handleAuthOrSupportFailure("SOPORTE_REVOCADO");
      this.handleSupportRevoked({
        idVehiculo,
        mensaje: mensaje || "El Modo Soporte de esta unidad fue revocado o expiró.",
        feedbackType: "warning",
        forceSync: true
      });
    });

    apiClient.onUnauthorized((msg) => {
      this.twinSync.handleAuthOrSupportFailure("HTTP_401");
      this.handleLogout(true, msg || "Tu sesión expiró. Inicia sesión nuevamente.");
    });

    navigation.onViewChange((vistaActiva) => {
      if (vistaActiva === "monitor" && sessionStore.isAuthenticated()) {
        monitorController.sincronizarTodoPorRest(false);
      }
      if (vistaActiva === "control") {
        if (sessionStore.isAuthenticated()) {
          demoController.cargarCatalogoDemos();
        }
        this.twinMotion.resize();
        this.twinMotion.start();
      } else {
        this.twinMotion.stop();
        if (this.arbitrator.getActiveSource() !== INPUT_SOURCES.MANUAL) {
          this.arbitrator.setActiveSource(INPUT_SOURCES.MANUAL, { reason: "SALIDA_VISTA_CONTROL" });
        }
      }
    });

    this.joystick = new JoystickComponent("joystick-zone", "joystick-knob", {
      onCommand: (key) => movementController.executeCommand(key, { fromJoystick: true, force: false }),
      onStop: () => this.arbitrator.triggerEmergencyStop("JOYSTICK_CENTRO")
    });

    this.arbitrator.setJoystick(this.joystick);
    this.arbitrator.registerSource(INPUT_SOURCES.MANUAL, {
      activate: () => this.joystick?.unlockInput(),
      deactivate: () => this.joystick?.lockInput("Otra fuente de entrada activa"),
      onEmergencyStop: () => this.joystick?._resetToCenterAndStop(false)
    });
    this.arbitrator.registerSource(INPUT_SOURCES.CV, this.cvInput);
    this.arbitrator.registerSource(INPUT_SOURCES.SENSORES, this.sensorInput);
    this.arbitrator.registerSource(INPUT_SOURCES.VOZ, this.voiceInput);

    movementController.setCommandDispatcher((cmdInfo, meta) =>
      this.arbitrator.dispatchFromSource(INPUT_SOURCES.MANUAL, cmdInfo.codigo, {
        origin: CONFIG.ORIGENES.MANUAL,
        label: cmdInfo.etiqueta,
        commandKey: meta.commandKey
      })
    );
    movementController.setEmergencyStopHandler((reason) =>
      this.arbitrator.triggerEmergencyStop(reason || "BOTON_STOP_MANUAL")
    );

    await this._mountTwinViewer();
    this._bindGlobalControls();
    this._bindTwinAndInputControls();
    this._syncMobileCollapsibles();
    this._renderInputSourceTabs(INPUT_SOURCES.MANUAL);
    this._renderTwinModeUI();
    this._renderSyncTelemetry();

    // Diagnóstico real AWS y RDS en paralelo sin requerir sesión previa
    await this.checkInfrastructureHealth();
    this.healthTimer = setInterval(
      () => this.checkInfrastructureHealth(),
      CONFIG.HEALTH_POLL_INTERVAL_MS
    );

    // Restaurar sesión vigente si existe token en sessionStorage
    if (sessionStore.getToken()) {
      try {
        const perfil = await apiClient.obtenerPerfilActual();
        sessionStore.setSession(sessionStore.getToken(), perfil);
        await this.onSessionAuthenticated();
      } catch {
        sessionStore.clearSession();
        await this.renderUnauthenticatedState();
      }
    } else {
      await this.renderUnauthenticatedState();
    }
  }

  async _mountTwinViewer() {
    const viewportEl = document.getElementById("twin-viewport-main");
    if (!viewportEl) return;
    try {
      await this.twinMotion.mount(viewportEl, { enableAudio: true });
    } catch (err) {
      viewportEl.innerHTML = `<div class="p-3 text-warning small">Visor WebGL no disponible en este dispositivo: ${err?.message || err}</div>`;
    }
  }

  _bindGlobalControls() {
    document.querySelectorAll("[data-command-key]").forEach((btn) => {
      btn.addEventListener("click", (e) => {
        e.preventDefault();
        const commandKey = btn.getAttribute("data-command-key");
        movementController.executeCommand(commandKey, { fromJoystick: false, force: true });
      });
    });

    document.getElementById("btn-refresh-health")?.addEventListener("click", () => {
      this.checkInfrastructureHealth(true);
      if (navigation.currentView === "monitor" && sessionStore.isAuthenticated()) {
        monitorController.sincronizarTodoPorRest(true);
      }
    });

    document.getElementById("btn-header-login")?.addEventListener("click", () => {
      navigation.switchView("admin");
      document.getElementById("login-correo")?.focus();
    });

    document.getElementById("btn-header-logout")?.addEventListener("click", () => {
      if (sessionStore.getRole() === "INVITADO") {
        adminController.finalizarPruebaInvitado(false);
      } else {
        this.handleLogout(false);
      }
    });

    document.getElementById("header-vehicle-select")?.addEventListener("change", (e) => {
      const id = Number(e.target.value);
      if (id) this.selectActiveVehicle(id);
    });

    document.addEventListener("keydown", (e) => {
      if (navigation.currentView !== "control") return;
      if (e.key === "Escape") {
        this.arbitrator.triggerEmergencyStop("TECLA_ESCAPE");
        return;
      }
      if (e.code === "Space" || e.key === " ") {
        const activeTag = (document.activeElement?.tagName || "").toUpperCase();
        if (!["INPUT", "TEXTAREA", "SELECT", "BUTTON"].includes(activeTag)) {
          e.preventDefault();
          this.arbitrator.triggerEmergencyStop("TECLA_ESPACIO");
        }
      }
    });
  }

  _bindTwinAndInputControls() {
    document.getElementById("btn-global-stop")?.addEventListener("click", () => {
      this.arbitrator.triggerEmergencyStop("BOTON_STOP_GLOBAL_0MS");
    });

    document.getElementById("btn-twin-mode-demo")?.addEventListener("click", async () => {
      await this.twinSync.setMode(TWIN_MODES.DEMO, { sendStopIfArmed: true });
      this._refreshAllowedCommandsForMode();
    });

    document.getElementById("btn-twin-mode-real")?.addEventListener("click", async () => {
      await this.twinSync.setMode(TWIN_MODES.REAL);
      this._refreshAllowedCommandsForMode();
    });

    document.getElementById("btn-arm-real")?.addEventListener("click", () => {
      this.twinSync.armReal();
    });

    document.getElementById("btn-disarm-real")?.addEventListener("click", () => {
      this.twinSync.disarmReal("DESARME_USUARIO", { sendStop: true });
    });

    document.querySelectorAll("[data-cam-preset]").forEach((btn) => {
      btn.addEventListener("click", () => {
        this.twinMotion.setCameraPreset(btn.getAttribute("data-cam-preset"));
      });
    });

    document.getElementById("btn-twin-reset-camera")?.addEventListener("click", () => {
      this.twinMotion.resetCamera("iso");
    });

    document.getElementById("btn-twin-reset-pose")?.addEventListener("click", () => {
      this.twinMotion.resetVisualPose();
    });

    const syncDebugOpts = () => {
      this.twinMotion.setDebugOptions({
        axes: Boolean(document.getElementById("dbg-axes")?.checked),
        pivots: Boolean(document.getElementById("dbg-pivots")?.checked),
        wireframe: Boolean(document.getElementById("dbg-wireframe")?.checked)
      });
    };
    document.getElementById("dbg-axes")?.addEventListener("change", syncDebugOpts);
    document.getElementById("dbg-pivots")?.addEventListener("change", syncDebugOpts);
    document.getElementById("dbg-wireframe")?.addEventListener("change", syncDebugOpts);

    const bindCalibrationSlider = (id, key, outId, decimals) => {
      const el = document.getElementById(id);
      const out = document.getElementById(outId);
      el?.addEventListener("input", () => {
        const val = Number(el.value);
        if (out) out.textContent = val.toFixed(decimals);
        this.twinMotion.setCalibration({ [key]: val });
      });
    };
    bindCalibrationSlider("cal-linear", "linearSpeed", "out-cal-linear", 3);
    bindCalibrationSlider("cal-turn", "turnSpeed", "out-cal-turn", 0);
    bindCalibrationSlider("cal-turret", "turretSpeed", "out-cal-turret", 0);
    bindCalibrationSlider("cal-arm", "armSpeed", "out-cal-arm", 2);

    // Selector exclusivo de 4 fuentes de entrada
    document.querySelectorAll("[data-input-source]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        const src = btn.getAttribute("data-input-source");
        await this.arbitrator.setActiveSource(src, { reason: `PESTANA_${src.toUpperCase()}` });
      });
    });

    // CV Gestos
    this.cvInput.bindElements({
      videoEl: document.getElementById("cv-video"),
      canvasEl: document.getElementById("cv-canvas")
    });
    document.getElementById("btn-cv-start")?.addEventListener("click", async () => {
      try {
        await this.cvInput.startCamera();
      } catch (err) {
        uiState.showAlert(`No se pudo iniciar cámara CV: ${err?.message || err}`);
      }
    });
    document.getElementById("btn-cv-stop")?.addEventListener("click", () => this.cvInput.stopCamera("BOTON_DETENER"));
    document.getElementById("btn-cv-calibrate")?.addEventListener("click", () => this.cvInput.calibrateNeutral());
    document.getElementById("chk-cv-mirror")?.addEventListener("change", (e) => this.cvInput.setMirrorMode(e.target.checked));
    document.getElementById("chk-cv-invert")?.addEventListener("change", (e) => this.cvInput.setInvertHandedness(e.target.checked));

    // Sensores Móviles + Simulador DEMO
    document.getElementById("btn-sensors-start")?.addEventListener("click", () => this.sensorInput.startHardwareSensors());
    document.getElementById("btn-sensors-stop")?.addEventListener("click", () => this.sensorInput.stop("BOTON_DETENER"));
    document.getElementById("btn-sensors-calibrate")?.addEventListener("click", () => this.sensorInput.calibrateNeutral());

    const holdBtn = document.getElementById("btn-sensors-hold");
    if (holdBtn) {
      const releaseHold = () => this.sensorInput.setHoldEnabled(false);
      holdBtn.addEventListener("pointerdown", (e) => {
        e.preventDefault();
        this.sensorInput.setHoldEnabled(true);
      });
      holdBtn.addEventListener("pointerup", releaseHold);
      holdBtn.addEventListener("pointercancel", releaseHold);
      holdBtn.addEventListener("pointerleave", releaseHold);
      window.addEventListener("blur", releaseHold);
    }

    document.getElementById("btn-sim-start")?.addEventListener("click", () => this.sensorInput.startSimulator());
    const updateSimSliders = () => {
      this.sensorInput.setSimulatedValues({
        beta: Number(document.getElementById("sim-beta")?.value || 0),
        gamma: Number(document.getElementById("sim-gamma")?.value || 0),
        alpha: Number(document.getElementById("sim-alpha")?.value || 0)
      });
    };
    document.getElementById("sim-beta")?.addEventListener("input", updateSimSliders);
    document.getElementById("sim-gamma")?.addEventListener("input", updateSimSliders);
    document.getElementById("sim-alpha")?.addEventListener("input", updateSimSliders);
    document.getElementById("btn-sim-shake-up")?.addEventListener("click", () => this.sensorInput.injectSimulatedShake("UP"));
    document.getElementById("btn-sim-shake-down")?.addEventListener("click", () => this.sensorInput.injectSimulatedShake("DOWN"));

    // Voz IA
    this.voiceInput.bindWaveformCanvas(document.getElementById("voice-waveform"));
    document.getElementById("voice-provider")?.addEventListener("change", (e) => this.voiceInput.setProvider(e.target.value));
    document.getElementById("btn-voice-health")?.addEventListener("click", () => this.voiceInput.checkServiceHealth());
    document.getElementById("chk-voice-enable")?.addEventListener("change", (e) => this.voiceInput.setHabilitado(e.target.checked));
    document.getElementById("btn-voice-record")?.addEventListener("click", () => this.voiceInput.startRecording());
    document.getElementById("btn-voice-stop-rec")?.addEventListener("click", () => this.voiceInput.stopRecordingAndInterpret());
    document.getElementById("btn-voice-test-send")?.addEventListener("click", () => {
      const txt = document.getElementById("voice-test-input")?.value || "";
      this.voiceInput.interpretTextTest(txt);
    });
    document.getElementById("btn-voice-confirm")?.addEventListener("click", () => this.voiceInput.confirmProposal());
    document.getElementById("btn-voice-discard")?.addEventListener("click", () => this.voiceInput.discardProposal());
  }

  _syncMobileCollapsibles() {
    if (typeof window === "undefined" || typeof window.matchMedia !== "function") return;
    const mq = window.matchMedia(
      "(max-width: 900px), (orientation: landscape) and (max-height: 600px), (max-width: 960px) and (max-height: 650px)"
    );
    const applyState = (isMobile) => {
      const telemetryDetails = document.getElementById("telemetry-collapsible");
      const demoDetails = document.getElementById("demo-rds-collapsible");
      if (telemetryDetails) telemetryDetails.open = !isMobile;
      if (demoDetails) demoDetails.open = !isMobile;
      if (navigation.currentView === "control") {
        this.twinMotion.resize();
      }
    };
    applyState(mq.matches);
    mq.addEventListener("change", (ev) => applyState(ev.matches));
  }

  _refreshAllowedCommandsForMode() {
    uiState.applyAllowedCommands(
      sessionStore.getAllowedCommandCodes(),
      sessionStore.getRole() === "INVITADO",
      { twinMode: this.twinSync.getMode() }
    );
  }

  _renderInputSourceTabs(activeSource) {
    document.querySelectorAll("[data-input-source]").forEach((btn) => {
      const src = btn.getAttribute("data-input-source");
      const active = src === activeSource;
      btn.classList.toggle("active", active);
      btn.setAttribute("aria-selected", String(active));
    });

    const panes = {
      [INPUT_SOURCES.MANUAL]: "pane-src-manual",
      [INPUT_SOURCES.CV]: "pane-src-cv",
      [INPUT_SOURCES.SENSORES]: "pane-src-sensors",
      [INPUT_SOURCES.VOZ]: "pane-src-voice"
    };
    Object.entries(panes).forEach(([src, id]) => {
      const el = document.getElementById(id);
      if (el) el.classList.toggle("d-none", src !== activeSource);
    });

    const badge = document.getElementById("badge-active-source");
    if (badge) {
      badge.textContent = `Fuente: ${SOURCE_LABELS[activeSource] || activeSource}`;
    }
  }

  _renderTwinModeUI() {
    const snap = this.twinSync.getSnapshot();
    const isReal = snap.mode === TWIN_MODES.REAL;

    const btnDemo = document.getElementById("btn-twin-mode-demo");
    const btnReal = document.getElementById("btn-twin-mode-real");
    btnDemo?.classList.toggle("active", !isReal);
    btnReal?.classList.toggle("active", isReal);

    const badge = document.getElementById("badge-twin-mode");
    if (badge) {
      if (!isReal) {
        badge.textContent = "DEMO · Sin envío AWS";
        badge.className = "badge bg-warning text-dark badge-xs";
      } else if (snap.realArmed) {
        badge.textContent = "REAL · ARMADO (WSS autoritativo)";
        badge.className = "badge bg-success badge-xs";
      } else {
        badge.textContent = "REAL · DESARMADO";
        badge.className = "badge bg-danger badge-xs";
      }
    }

    document.getElementById("real-safety-panel")?.classList.toggle("d-none", !isReal);

    const setPreBadge = (id, label, ok) => {
      const el = document.getElementById(id);
      if (!el) return;
      el.textContent = `${label}: ${ok ? "OK" : "Falta"}`;
      el.className = `badge badge-xs ${ok ? "bg-success" : "bg-secondary"}`;
    };
    setPreBadge("pre-auth", "Sesión", snap.preconditions.authenticated);
    setPreBadge("pre-vehicle", "Vehículo", snap.preconditions.hasVehicle);
    setPreBadge("pre-api", "API AWS", snap.preconditions.apiAvailable);
    setPreBadge("pre-wss", "WSS", snap.preconditions.wsConnected);

    const btnArm = document.getElementById("btn-arm-real");
    const btnDisarm = document.getElementById("btn-disarm-real");
    if (btnArm) btnArm.disabled = !snap.canArmReal || snap.realArmed;
    if (btnDisarm) btnDisarm.disabled = !snap.realArmed;
    demoController.syncRealArmedState(snap.realArmed);

    // Bloquear visualmente simulador de sensores en modo REAL
    const simBox = document.getElementById("sensors-sim-box");
    const btnSimStart = document.getElementById("btn-sim-start");
    if (simBox) {
      simBox.classList.toggle("opacity-50", isReal);
    }
    if (btnSimStart) {
      btnSimStart.disabled = isReal;
    }
    if (isReal && this.sensorInput.manager.isSimulatorActive()) {
      this.sensorInput.stop("MODO_REAL_ACTIVO");
    }
  }

  _renderSyncTelemetry() {
    const snap = this.twinSync.getSnapshot();
    const poseEl = document.getElementById("trace-pose");
    const poseBadge = document.getElementById("twin-pose-badge");
    const latBadge = document.getElementById("twin-latency-badge");
    const latText = snap.lastWssLatencyMs !== null ? `${snap.lastWssLatencyMs.toFixed(1)} ms` : "— ms";

    if (poseEl) {
      poseEl.innerHTML = `${snap.poseStatusLabel} · <span id="trace-latency">${latText}</span>`;
    }
    if (poseBadge) {
      poseBadge.textContent = snap.poseStatusLabel;
    }
    if (latBadge) {
      latBadge.textContent = `WSS→3D: ${latText}`;
    }
  }

  _renderTwinTelemetry(t) {
    const fpsText = `${t.fps} FPS`;
    if (fpsText !== this._lastTwinUi.fps) {
      const fpsEl = document.getElementById("twin-fps-badge");
      if (fpsEl) fpsEl.textContent = fpsText;
      this._lastTwinUi.fps = fpsText;
    }

    const coordsText = `Chasis (${t.chassisX.toFixed(3)}, ${t.chassisZ.toFixed(3)}) m · Yaw ${t.chassisYawDeg.toFixed(1)}° · Torreta ${t.turretDeg.toFixed(1)}°`;
    if (coordsText !== this._lastTwinUi.coords) {
      const coordsEl = document.getElementById("twin-coords-readout");
      if (coordsEl) coordsEl.textContent = coordsText;
      this._lastTwinUi.coords = coordsText;
    }

    const notice = t.visualResetNotice ? ` · ${t.visualResetNotice}` : "";
    const armText = `Pluma ${t.boomDeg.toFixed(0)}° · Brazo ${t.stickDeg.toFixed(0)}° · Cuch. ${t.bucketDeg.toFixed(0)}° · Luz ${t.lightsOn && t.powered ? "ON" : "OFF"}${notice}`;
    if (armText !== this._lastTwinUi.arm) {
      const armEl = document.getElementById("twin-arm-readout");
      if (armEl) armEl.textContent = armText;
      this._lastTwinUi.arm = armText;
    }

    if (t.lastWssToRenderLatencyMs !== null) {
      const latText = `WSS→3D: ${t.lastWssToRenderLatencyMs.toFixed(1)} ms`;
      if (latText !== this._lastTwinUi.latency) {
        const latBadge = document.getElementById("twin-latency-badge");
        if (latBadge) latBadge.textContent = latText;
        this._lastTwinUi.latency = latText;
      }
    }
  }

  _renderCvUI(snap) {
    const statusEl = document.getElementById("cv-status-text");
    const gestureEl = document.getElementById("cv-detected-gesture");
    if (statusEl) statusEl.textContent = snap.statusText;
    if (gestureEl) gestureEl.textContent = snap.detectedLabel;
  }

  _renderSensorsUI(snap) {
    const statusEl = document.getElementById("sensors-status-text");
    const gestureEl = document.getElementById("sensors-gesture");
    const betaEl = document.getElementById("sensors-beta");
    const gammaEl = document.getElementById("sensors-gamma");
    const alphaEl = document.getElementById("sensors-alpha");
    const azEl = document.getElementById("sensors-az");
    const holdBtn = document.getElementById("btn-sensors-hold");

    if (statusEl) statusEl.textContent = snap.statusText;
    if (gestureEl) gestureEl.textContent = snap.telemetry.gestureId || "INACTIVO";
    if (betaEl) betaEl.textContent = `${Number(snap.telemetry.betaRel || 0).toFixed(1)}°`;
    if (gammaEl) gammaEl.textContent = `${Number(snap.telemetry.gammaRel || 0).toFixed(1)}°`;
    if (alphaEl) alphaEl.textContent = `${Number(snap.telemetry.alphaRel || 0).toFixed(1)}°`;
    if (azEl) azEl.textContent = `${Number(snap.telemetry.azWorld || 0).toFixed(2)}`;
    if (holdBtn) holdBtn.classList.toggle("is-armed", snap.holdEnabled);
  }

  _renderVoiceUI(snap) {
    const badge = document.getElementById("voice-state-badge");
    const chk = document.getElementById("chk-voice-enable");
    const recBtn = document.getElementById("btn-voice-record");
    const stopBtn = document.getElementById("btn-voice-stop-rec");
    const timerEl = document.getElementById("voice-timer");
    const transcriptEl = document.getElementById("voice-proposal-transcript");
    const cmdEl = document.getElementById("voice-proposal-command");
    const durEl = document.getElementById("voice-proposal-duration");
    const errEl = document.getElementById("voice-error-text");
    const confirmBtn = document.getElementById("btn-voice-confirm");
    const discardBtn = document.getElementById("btn-voice-discard");
    const healthBadge = document.getElementById("voice-health-badge");

    if (badge) badge.textContent = snap.state;
    if (chk) chk.checked = snap.habilitado;
    if (recBtn) recBtn.disabled = !snap.habilitado || snap.isRecording;
    if (stopBtn) stopBtn.disabled = !snap.isRecording;
    if (timerEl) timerEl.textContent = snap.timerDisplay;

    if (healthBadge && snap.serviceHealth) {
      healthBadge.textContent = snap.serviceHealth.ok ? "IA OK" : "IA Offline";
      healthBadge.className = `badge badge-xs ${snap.serviceHealth.ok ? "bg-success" : "bg-danger"}`;
    }

    if (snap.activeProposal) {
      if (transcriptEl) transcriptEl.textContent = `"${snap.activeProposal.transcripcion}" (${snap.activeProposal.proveedor})`;
      if (cmdEl) cmdEl.textContent = `${snap.activeProposal.nombreComando} (${snap.activeProposal.codigoNumerico})`;
      if (durEl) durEl.textContent = `${snap.activeProposal.duracionMs} ms`;
    } else {
      if (transcriptEl) transcriptEl.textContent = "Sin transcripción pendiente.";
      if (cmdEl) cmdEl.textContent = "—";
      if (durEl) durEl.textContent = "0 ms";
    }

    if (errEl) {
      errEl.textContent = snap.lastError || "";
      errEl.classList.toggle("d-none", !snap.lastError);
    }

    const canConfirm = snap.state === VOICE_STATES.PROPUESTA && Boolean(snap.activeProposal);
    if (confirmBtn) confirmBtn.disabled = !canConfirm;
    if (discardBtn) discardBtn.disabled = !canConfirm;
  }

  async onSessionAuthenticated() {
    const actor = sessionStore.getActor();
    navigation.updateTabLabels(actor.rol);
    this._updateHeaderSessionUI();

    try {
      const misVehiculos = await apiClient.obtenerMisVehiculos();
      sessionStore.setVehicles(misVehiculos);
    } catch {
      sessionStore.setVehicles([]);
    }

    this._renderHeaderVehicleSelector();
    await this._syncActiveVehicleContext();
    await adminController.syncForSession();

    if (actor.rol === "USUARIO" && sessionStore.getActiveVehicleId()) {
      navigation.switchView("control");
    } else if (actor.rol === "INVITADO") {
      navigation.switchView("control");
    } else {
      navigation.switchView("admin");
    }
  }

  async selectActiveVehicle(idVehiculo) {
    if (this.twinSync.isRealArmed()) {
      await this.twinSync.disarmReal("CAMBIO_VEHICULO", { sendStop: true });
    }
    sessionStore.setActiveVehicleId(idVehiculo);
    const sel = document.getElementById("header-vehicle-select");
    if (sel) sel.value = String(idVehiculo);
    await this._syncActiveVehicleContext();
  }

  async _syncActiveVehicleContext() {
    const activeVeh = sessionStore.getActiveVehicle();
    const activeId = sessionStore.getActiveVehicleId();
    const titleEl = document.getElementById("vehicle-title");
    const subEl = document.getElementById("vehicle-subtitle");

    if (activeVeh && activeId) {
      if (titleEl) titleEl.textContent = `${activeVeh.nombre} · ${activeVeh.codigo_serie}`;
      if (subEl) subEl.textContent = `ID #${activeId} · ${activeVeh.modelo_nombre || "IoT"} · WSS/REST`;

      this._refreshAllowedCommandsForMode();
      wsClient.switchVehicle(activeId);

      await Promise.allSettled([
        monitorController.init().then(() => monitorController.cambiarVehiculo()),
        demoController.init()
      ]);
    } else {
      if (titleEl) titleEl.textContent = CONFIG.VEHICULO_NOMBRE;
      if (subEl) subEl.textContent = "Sin unidad operativa seleccionada";
      wsClient.disconnect();
      this._refreshAllowedCommandsForMode();
      await Promise.allSettled([
        monitorController.sincronizarTodoPorRest(false),
        demoController.cargarCatalogoDemos()
      ]);
    }
    this._renderTwinModeUI();
  }

  async handleSupportRevoked({
    idVehiculo = null,
    mensaje = null,
    feedbackType = "warning",
    forceSync = false
  } = {}) {
    if (!sessionStore.isAuthenticated() || sessionStore.getRole() !== "ADMIN") {
      return;
    }

    const prevActiveId = Number(sessionStore.getActiveVehicleId() || 0);
    const targetId = idVehiculo ? Number(idVehiculo) : prevActiveId;
    const wasActive = Boolean(targetId && prevActiveId === targetId);
    const wasInList = Boolean(
      targetId && sessionStore.getVehicles().some((v) => Number(v.id_vehiculo) === targetId)
    );

    if (!forceSync && !wasActive && !wasInList) return;

    const aviso = mensaje || "El Modo Soporte de esta unidad ha finalizado.";

    if (this._supportRevokeInFlight) {
      await this._supportRevokeInFlight;
      if (!forceSync) return;
      const stillInStore = targetId && sessionStore.getVehicles().some((v) => Number(v.id_vehiculo) === targetId);
      if (!stillInStore) {
        adminController.showFeedback(aviso, feedbackType);
        return;
      }
    }

    if (!forceSync && this._lastSupportRevoke.id === targetId && Date.now() - this._lastSupportRevoke.ts < 1500) {
      return;
    }

    this._lastSupportRevoke = { id: targetId, ts: Date.now() };

    const run = async () => {
      if (wasActive || (targetId && Number(wsClient.currentVehicleId) === targetId)) {
        await this.twinSync.disarmReal("SOPORTE_REVOCADO", { sendStop: false });
        wsClient.disconnect();
        uiState.clearAllButtonStates();
        uiState.setJoystickLabel("Centro · Neutro", false);
      }

      let nuevaLista = null;
      try {
        nuevaLista = await apiClient.obtenerMisVehiculos();
      } catch {
        nuevaLista = sessionStore
          .getVehicles()
          .filter((v) => !targetId || Number(v.id_vehiculo) !== targetId);
      }

      sessionStore.setVehicles(nuevaLista);
      this._renderHeaderVehicleSelector();

      const stillAvailable = targetId
        ? nuevaLista.some((v) => Number(v.id_vehiculo) === targetId)
        : false;
      const newActiveId = Number(sessionStore.getActiveVehicleId() || 0);

      if (!stillAvailable || newActiveId !== prevActiveId) {
        await this._syncActiveVehicleContext();

        if (navigation.currentView === "control") {
          navigation.switchView("admin");
          document.querySelectorAll(".admin-subtab").forEach((btn) => {
            btn.classList.toggle("active", btn.dataset.subtab === "mis-vehiculos");
          });
          document.querySelectorAll(".admin-subpane").forEach((pane) => {
            pane.classList.toggle("d-none", pane.id !== "subtab-mis-vehiculos");
          });
          adminController.currentSubtab = "mis-vehiculos";
          adminController.renderMisVehiculos();
        } else if (navigation.currentView === "admin" && adminController.currentSubtab === "mis-vehiculos") {
          adminController.renderMisVehiculos();
        }
      }

      adminController.showFeedback(aviso, feedbackType);
      if (navigation.currentView !== "admin") {
        uiState.showAlert(aviso);
      }
    };

    this._supportRevokeInFlight = run();
    try {
      await this._supportRevokeInFlight;
    } finally {
      this._supportRevokeInFlight = null;
    }
  }

  async renderUnauthenticatedState() {
    wsClient.disconnect();
    await this.twinSync.disarmReal("SIN_SESION", { sendStop: false });
    navigation.updateTabLabels(null);
    this._updateHeaderSessionUI();
    this._renderHeaderVehicleSelector();

    const titleEl = document.getElementById("vehicle-title");
    const subEl = document.getElementById("vehicle-subtitle");
    if (titleEl) titleEl.textContent = CONFIG.VEHICULO_NOMBRE;
    if (subEl) subEl.textContent = "Inicia sesión para REAL o prueba el Gemelo Digital en DEMO";

    this._refreshAllowedCommandsForMode();
    await adminController.syncForSession();
    navigation.switchView("admin");
    this._renderTwinModeUI();
  }

  async handleLogout(skipRemote = false, feedbackMsg = null) {
    await this.arbitrator.triggerEmergencyStop("LOGOUT");
    wsClient.disconnect();
    if (!skipRemote && sessionStore.getToken()) {
      await apiClient.logout();
    }
    sessionStore.clearSession();
    await this.renderUnauthenticatedState();
    if (feedbackMsg) {
      adminController.showFeedback(feedbackMsg, "warning");
    }
  }

  _updateHeaderSessionUI() {
    const actor = sessionStore.getActor();
    const badge = document.getElementById("header-role-badge");
    const nameEl = document.getElementById("header-user-name");
    const btnLogin = document.getElementById("btn-header-login");
    const btnLogout = document.getElementById("btn-header-logout");

    if (!actor) {
      if (badge) {
        badge.textContent = "SIN SESIÓN";
        badge.className = "badge bg-secondary badge-xs";
      }
      if (nameEl) nameEl.textContent = "Acceso público / Invitado";
      btnLogin?.classList.remove("d-none");
      btnLogout?.classList.add("d-none");
      return;
    }

    const colorMap = {
      ADMIN: "bg-warning text-dark",
      USUARIO: "bg-info text-dark",
      INVITADO: "bg-success"
    };
    if (badge) {
      badge.textContent = actor.rol;
      badge.className = `badge ${colorMap[actor.rol] || "bg-secondary"} badge-xs`;
    }
    if (nameEl) nameEl.textContent = actor.nombre || actor.correo || "Invitado";
    btnLogin?.classList.add("d-none");
    btnLogout?.classList.remove("d-none");
  }

  _renderHeaderVehicleSelector() {
    const sel = document.getElementById("header-vehicle-select");
    if (!sel) return;
    const vehs = sessionStore.getVehicles();
    if (!sessionStore.isAuthenticated() || vehs.length === 0) {
      sel.classList.add("d-none");
      sel.innerHTML = "";
      return;
    }
    const activeId = Number(sessionStore.getActiveVehicleId());
    sel.innerHTML = vehs
      .map((v) => `<option value="${v.id_vehiculo}" ${Number(v.id_vehiculo) === activeId ? "selected" : ""}>#${v.id_vehiculo} · ${v.codigo_serie} (${v.nombre})</option>`)
      .join("");
    sel.classList.remove("d-none");
  }

  async checkInfrastructureHealth(showCheckingState = false) {
    if (showCheckingState) {
      uiState.setAwsStatus("CHECKING");
    }
    const result = await apiClient.verificarInfraestructura();
    uiState.setAwsStatus(result.aws);
    uiState.setRdsStatus(result.rds);
    this._renderTwinModeUI();
  }
}

document.addEventListener("DOMContentLoaded", () => {
  const app = new AppInitializer();
  app.start();
});
