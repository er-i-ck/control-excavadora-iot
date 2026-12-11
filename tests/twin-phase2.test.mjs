import test from "node:test";
import assert from "node:assert/strict";

import { CONFIG, maskTokenInText, resolveVoiceServiceUrl } from "../assets/js/config.js";
import { COMMAND_CODES, TWIN_DIMENSIONS } from "../assets/js/twin-kinematics.js";
import { TwinMotionEngine } from "../assets/js/twin-motion.js";
import { POSE_STATUS, TWIN_MODES, TwinSyncController } from "../assets/js/twin-sync.js";
import { ControlArbitrator, INPUT_SOURCES } from "../assets/js/inputs/controlArbitrator.js";
import { classifyFrame } from "../assets/js/inputs/cv/gesture-engine.js";
import {
  circularAngleDeltaDeg,
  createOrientationCalibration,
  createOrientationState,
  evaluateOrientation
} from "../assets/js/inputs/sensors/orientation-engine.js";
import { createShakeState, evaluateShake } from "../assets/js/inputs/sensors/shake-engine.js";
import { validateProposalClient } from "../assets/js/inputs/voice/voiceInputController.js";

function makeFakeSession({ authenticated = true, vehicleId = 1, role = "USUARIO" } = {}) {
  return {
    isAuthenticated: () => authenticated,
    getActiveVehicleId: () => vehicleId,
    getRole: () => role,
    isCommandAllowed: (code) => CONFIG.VALID_COMMAND_CODES.includes(Number(code)),
    getAllowedCommandCodes: () => CONFIG.VALID_COMMAND_CODES
  };
}

function makeFakeUi({ apiAvailable = true } = {}) {
  const alerts = [];
  const trace = { req: [], api: [], ws: [] };
  return {
    alerts,
    trace,
    isApiAvailable: () => apiAvailable,
    markCommandRequested: (label, code) => trace.req.push({ label, code }),
    markCommandAcceptedByApi: (label, status) => trace.api.push({ label, status }),
    showAlert: (msg) => alerts.push(msg),
    clearAlert: () => {}
  };
}

function makeHandLandmarks({ left = true, fist = false, pointingUp = false, thumbUp = false } = {}) {
  const lms = Array.from({ length: 21 }, (_, idx) => ({ x: 0.5, y: 0.7 - idx * 0.01, z: 0 }));
  // Muñeca (0) -> mid MCP (9)
  lms[0] = { x: 0.5, y: 0.7, z: 0 };
  lms[9] = { x: 0.5, y: 0.55, z: 0 };

  if (fist) {
    // Todos los dedos largos doblados cerca de MCP (wrist->tip < wrist->pip)
    for (const [mcp, pip, dip, tip] of [[5, 6, 7, 8], [9, 10, 11, 12], [13, 14, 15, 16], [17, 18, 19, 20]]) {
      lms[mcp] = { x: 0.5, y: 0.56, z: 0 };
      lms[pip] = { x: 0.5, y: 0.45, z: 0 };
      lms[dip] = { x: 0.5, y: 0.55, z: 0 };
      lms[tip] = { x: 0.5, y: 0.65, z: 0 };
    }
    lms[1] = { x: 0.48, y: 0.66, z: 0 };
    lms[2] = { x: 0.47, y: 0.62, z: 0 };
    lms[3] = { x: 0.48, y: 0.59, z: 0 };
    lms[4] = { x: 0.50, y: 0.59, z: 0 };
  } else if (pointingUp) {
    // Índice extendido hacia arriba (5->8) y resto doblados
    lms[5] = { x: 0.5, y: 0.56, z: 0 };
    lms[6] = { x: 0.5, y: 0.44, z: 0 };
    lms[7] = { x: 0.5, y: 0.34, z: 0 };
    lms[8] = { x: 0.5, y: 0.24, z: 0 };
    for (const [mcp, pip, dip, tip] of [[9, 10, 11, 12], [13, 14, 15, 16], [17, 18, 19, 20]]) {
      lms[mcp] = { x: 0.52, y: 0.56, z: 0 };
      lms[pip] = { x: 0.52, y: 0.47, z: 0 };
      lms[dip] = { x: 0.52, y: 0.56, z: 0 };
      lms[tip] = { x: 0.52, y: 0.64, z: 0 };
    }
    lms[1] = { x: 0.48, y: 0.66, z: 0 };
    lms[2] = { x: 0.47, y: 0.62, z: 0 };
    lms[3] = { x: 0.48, y: 0.59, z: 0 };
    lms[4] = { x: 0.50, y: 0.59, z: 0 };
  } else if (thumbUp) {
    for (const [mcp, pip, dip, tip] of [[5, 6, 7, 8], [9, 10, 11, 12], [13, 14, 15, 16], [17, 18, 19, 20]]) {
      lms[mcp] = { x: 0.5, y: 0.56, z: 0 };
      lms[pip] = { x: 0.5, y: 0.47, z: 0 };
      lms[dip] = { x: 0.5, y: 0.56, z: 0 };
      lms[tip] = { x: 0.5, y: 0.64, z: 0 };
    }
    lms[1] = { x: 0.46, y: 0.64, z: 0 };
    lms[2] = { x: 0.44, y: 0.58, z: 0 };
    lms[3] = { x: 0.43, y: 0.50, z: 0 };
    lms[4] = { x: 0.42, y: 0.40, z: 0 };
  }

  return {
    landmarks: lms,
    handedness: left ? "Left" : "Right",
    handednessScore: 0.96
  };
}

test("config.js: resolveVoiceServiceUrl, ORIGENES, catálogo sin 10 y maskTokenInText", () => {
  assert.equal(resolveVoiceServiceUrl({ hostname: "localhost", search: "" }), "http://127.0.0.1:8001");
  assert.equal(resolveVoiceServiceUrl({ hostname: "127.0.0.1", search: "" }), "http://127.0.0.1:8001");
  assert.equal(
    resolveVoiceServiceUrl({ hostname: "erick.github.io", search: "" }),
    "https://api-vehiculo-erick.duckdns.org"
  );
  assert.equal(
    resolveVoiceServiceUrl({ hostname: "erick.github.io", search: "?voiceApi=https://custom.example.org/" }),
    "https://custom.example.org"
  );

  assert.equal(CONFIG.ORIGENES.MANUAL, "Web-Control-GitHubPages");
  assert.equal(CONFIG.ORIGENES.CV, "CONTROL-CV");
  assert.equal(CONFIG.ORIGENES.SENSORES, "CONTROL-SENSORES");
  assert.equal(CONFIG.ORIGENES.VOZ_IA, "CONTROL-VOZ-IA");
  assert.equal(CONFIG.ORIGENES.STOP, "CONTROL-STOP");

  assert.equal(CONFIG.VALID_COMMAND_CODES.includes(10), false);
  assert.equal(CONFIG.VALID_COMMAND_CODES.length, 13);

  const masked = maskTokenInText("wss://x/ws/1?token=SECRET_JWT Authorization: Bearer ABC.DEF.GHI");
  assert.equal(masked.includes("SECRET_JWT"), false);
  assert.equal(masked.includes("ABC.DEF.GHI"), false);
});

test("twin-motion.js: integración dt acotada, diferencial L=0.034 m, timeouts, límites y resetVisualPose", () => {
  const engine = new TwinMotionEngine({ enableAudio: false });

  // Rechaza código 10
  const rejected10 = engine.applyCommand(10, { nowMs: 100 });
  assert.equal(rejected10.ok, false);
  assert.equal(rejected10.rejected, true);

  // AVANZAR (1) durante plazo autorizado de 200 ms -> avanza y se detiene al expirar
  engine.applyCommand(COMMAND_CODES.AVANZAR, { durationMs: 200, nowMs: 1000 });
  engine.step(0.05, 1050);
  const zAfter50 = engine.state.chassisZ;
  assert.ok(zAfter50 > 0);
  assert.equal(engine.state.trackOffsetLeft, engine.state.trackOffsetRight);

  // Expiración a t=1210 ms detiene movimiento
  engine.step(0.05, 1210);
  assert.equal(engine.state.activeMotionCode, COMMAND_CODES.PARAR);
  assert.equal(engine.lastStopReason, "TIMEOUT_AUTORIZADO");

  // Giro diferencial DIAG_IZQ (8): L = 0.034 m -> v = 0, orugas opuestas, +yaw
  const baseYaw = engine.state.chassisYawDeg;
  const baseZ = engine.state.chassisZ;
  const prevLeft = engine.state.trackOffsetLeft;
  const prevRight = engine.state.trackOffsetRight;
  engine.applyCommand(COMMAND_CODES.DIAG_IZQ, { durationMs: 1000, nowMs: 2000 });
  engine.step(0.05, 2050);
  assert.ok(engine.state.chassisYawDeg > baseYaw);
  assert.ok(Math.abs(engine.state.chassisZ - baseZ) < 1e-6);
  assert.ok(engine.state.trackOffsetLeft < prevLeft && engine.state.trackOffsetRight > prevRight);
  const expectedYawGain = 80 * 0.05;
  assert.ok(Math.abs((engine.state.chassisYawDeg - baseYaw) - expectedYawGain) < 1e-4);

  // Calibración editable y límite angular en torreta
  engine.setCalibration({ turretSpeed: 100 });
  assert.equal(engine.getCalibration().turretSpeed, 100);
  engine.applyCommand(COMMAND_CODES.GIRAR_IZQUIERDA, { durationMs: 5000, nowMs: 3000 });
  for (let i = 1; i <= 25; i += 1) {
    engine.step(0.05, 3000 + i * 50);
  }
  assert.equal(engine.state.turretDeg, 90);
  assert.equal(engine.state.activeMotionCode, COMMAND_CODES.PARAR);
  assert.equal(engine.lastStopReason, "LIMITE_ANGULAR_TORRETA");

  // resetVisualPose() es solo visual y restaura posición inicial
  engine.resetVisualPose();
  assert.equal(engine.state.chassisZ, 0);
  assert.equal(engine.state.turretDeg, 0);
  assert.match(engine.getTelemetry().visualResetNotice, /Solo visual/i);
  assert.ok(TWIN_DIMENSIONS.TRACK_GAUGE === 0.034);
});

test("twin-sync.js: DEMO bloquea HTTP; REAL arma en 1 clic, mueve 3D tras WSS y desarma solo ante fallos críticos", async () => {
  const httpCalls = [];
  let nextHttpFailure = null;
  const fakeApi = {
    enviarMovimiento: async (codigo, idVehiculo, origen) => {
      if (nextHttpFailure) {
        const err = new Error(nextHttpFailure.message);
        err.status = nextHttpFailure.status;
        nextHttpFailure = null;
        throw err;
      }
      httpCalls.push({ codigo, idVehiculo, origen });
      return { ok: true, status: 200, data: {} };
    },
    obtenerUltimoEstadoVehiculo: async () => ({ id_comando: 5, nombre_comando: "PARAR" })
  };
  let wsOnline = false;
  const fakeWs = { isConnected: () => wsOnline };
  const fakeUi = makeFakeUi({ apiAvailable: true });
  const fakeSession = makeFakeSession({ authenticated: true, vehicleId: 1 });
  const motion = new TwinMotionEngine({ enableAudio: false });

  const sync = new TwinSyncController({
    motionEngine: motion,
    apiClient: fakeApi,
    wsClient: fakeWs,
    uiState: fakeUi,
    sessionStore: fakeSession
  });

  // 1. DEMO: bloquea envío HTTP y mueve 3D local
  assert.equal(sync.getMode(), TWIN_MODES.DEMO);
  const demoRes = await sync.dispatchCommand(COMMAND_CODES.AVANZAR, { origin: CONFIG.ORIGENES.MANUAL });
  assert.equal(demoRes.ok, true);
  assert.equal(demoRes.httpSent, false);
  assert.equal(demoRes.moved3D, true);
  assert.equal(httpCalls.length, 0);
  motion.step(0.05, performance.now());
  assert.ok(motion.state.chassisZ > 0);
  motion.resetVisualPose();

  // 2. Cambio a REAL inicia DESARMADO y bloquea si falta WSS; arma en 1 clic sin checkbox
  await sync.setMode(TWIN_MODES.REAL);
  assert.equal(sync.isRealArmed(), false);
  assert.equal(sync.armReal().ok, false);

  wsOnline = true;
  assert.equal(sync.getArmingPreconditions().ok, true);
  assert.equal(sync.armReal().ok, true);
  assert.equal(sync.isRealArmed(), true);

  // 3. Regla estricta REAL: REST 200 NO mueve el 3D directamente
  const realHttpRes = await sync.dispatchCommand(COMMAND_CODES.AVANZAR, {
    origin: CONFIG.ORIGENES.CV,
    durationMs: 700
  });
  assert.equal(realHttpRes.ok, true);
  assert.equal(realHttpRes.httpSent, true);
  assert.equal(realHttpRes.moved3D, false);
  assert.equal(realHttpRes.awaitingWss, true);
  assert.equal(httpCalls.length, 1);
  assert.equal(httpCalls[0].origen, "CONTROL-CV");
  assert.equal(motion.state.activeMotionCode, COMMAND_CODES.PARAR);

  // Evento de otro vehículo -> descartado
  const wrongVeh = sync.handleWsEvent({
    evento: "NUEVO_MOVIMIENTO",
    id_vehiculo: 99,
    codigo_comando: 1,
    origen: "CONTROL-CV"
  });
  assert.equal(wrongVeh.applied, false);
  assert.equal(wrongVeh.reason, "VEHICLE_MISMATCH");

  // Código 10 inexistente -> descartado
  const code10 = sync.handleWsEvent({
    evento: "NUEVO_MOVIMIENTO",
    id_vehiculo: 1,
    codigo_comando: 10,
    origen: "CONTROL-CV"
  });
  assert.equal(code10.applied, false);
  assert.equal(code10.reason, "INVALID_OR_FORBIDDEN_CODE");

  // Evento WSS válido para vehículo #1 -> mueve 3D, hereda 700 ms correlacionados y mide latencia
  const tRecv = performance.now();
  const validWss = sync.handleWsEvent({
    evento: "NUEVO_MOVIMIENTO",
    id_vehiculo: 1,
    codigo_comando: 1,
    nombre_comando: "AVANZAR",
    origen: "CONTROL-CV",
    _receivedAtMs: tRecv
  });
  assert.equal(validWss.applied, true);
  assert.equal(motion.state.activeMotionCode, COMMAND_CODES.AVANZAR);
  assert.equal(motion.activeAuthorizedDurationMs, 700);
  assert.equal(typeof validWss.latencyMs, "number");

  // Duplicado inmediato (< 120 ms) -> descartado
  const dupWss = sync.handleWsEvent({
    evento: "NUEVO_MOVIMIENTO",
    id_vehiculo: 1,
    codigo_comando: 1,
    origen: "CONTROL-CV",
    _receivedAtMs: tRecv + 30
  });
  assert.equal(dupWss.applied, false);
  assert.equal(dupWss.reason, "DUPLICATE_EVENT_WINDOW");

  // 4. PARAR (5) prioritario detiene el 3D sin desarmar REAL
  const stopRes = await sync.dispatchCommand(COMMAND_CODES.PARAR, {
    origin: CONFIG.ORIGENES.STOP,
    isEmergencyStop: true
  });
  assert.equal(stopRes.ok, true);
  assert.equal(motion.state.activeMotionCode, COMMAND_CODES.PARAR);
  assert.equal(sync.isRealArmed(), true);

  // 5. Desarme obligatorio ante caída inesperada de WSS y reconexión sin replay
  sync.handleWsUnexpectedClose({ code: 1006 });
  assert.equal(sync.isRealArmed(), false);
  assert.equal(motion.state.activeMotionCode, COMMAND_CODES.PARAR);

  const recon = await sync.handleWsReconnected(1);
  assert.equal(recon.realArmed, false);
  assert.equal(recon.poseStatusLabel, POSE_STATUS.UNKNOWN_RECONNECT);
  assert.equal(motion.state.activeMotionCode, COMMAND_CODES.PARAR);

  // 6. Rearmado en 1 clic -> fallo offline y error crítico HTTP 500/401 desarman REAL
  assert.equal(sync.armReal().ok, true);
  sync.handleOffline();
  assert.equal(sync.isRealArmed(), false);

  assert.equal(sync.armReal().ok, true);
  nextHttpFailure = { status: 500, message: "Error crítico backend" };
  await assert.rejects(() => sync.dispatchCommand(COMMAND_CODES.AVANZAR, { origin: CONFIG.ORIGENES.MANUAL }));
  assert.equal(sync.isRealArmed(), false);
});

test("controlArbitrator.js: exclusividad, STOP global (0 ms) y cambio de modalidad envían PARAR sin desarmar REAL", async () => {
  const httpCalls = [];
  const fakeApi = {
    enviarMovimiento: async (codigo, idVehiculo, origen) => {
      httpCalls.push({ codigo, idVehiculo, origen });
      return { ok: true, status: 200, data: {} };
    }
  };
  const motion = new TwinMotionEngine({ enableAudio: false });
  const sync = new TwinSyncController({
    motionEngine: motion,
    apiClient: fakeApi,
    wsClient: { isConnected: () => true },
    uiState: makeFakeUi({ apiAvailable: true }),
    sessionStore: makeFakeSession({ authenticated: true, vehicleId: 1 })
  });

  await sync.setMode(TWIN_MODES.REAL);
  assert.equal(sync.armReal().ok, true);

  const events = [];
  const arbitrator = new ControlArbitrator({ twinSync: sync });
  arbitrator.registerSource(INPUT_SOURCES.MANUAL, {
    deactivate: () => events.push("manual_off"),
    onEmergencyStop: () => events.push("manual_stop")
  });
  arbitrator.registerSource(INPUT_SOURCES.CV, {
    activate: () => events.push("cv_on"),
    deactivate: () => events.push("cv_off"),
    onEmergencyStop: () => events.push("cv_stop")
  });

  assert.equal(arbitrator.getActiveSource(), INPUT_SOURCES.MANUAL);
  // Fuente CV inactiva queda bloqueada
  const blocked = await arbitrator.dispatchFromSource(INPUT_SOURCES.CV, COMMAND_CODES.AVANZAR);
  assert.equal(blocked.blocked, true);
  assert.equal(blocked.reason, "FUENTE_INACTIVA");

  // Simular movimiento activo antes de cambiar de modalidad en REAL armado
  motion.applyCommand(COMMAND_CODES.AVANZAR);
  assert.equal(motion.state.activeMotionCode, COMMAND_CODES.AVANZAR);

  // Cambiar a CV envía PARAR (5), detiene 3D, libera MANUAL y NO desarma REAL
  await arbitrator.setActiveSource(INPUT_SOURCES.CV);
  assert.equal(arbitrator.getActiveSource(), INPUT_SOURCES.CV);
  assert.ok(events.includes("manual_off") && events.includes("cv_on"));
  assert.equal(motion.state.activeMotionCode, COMMAND_CODES.PARAR);
  assert.equal(sync.isRealArmed(), true);
  assert.equal(httpCalls.at(-1).codigo, COMMAND_CODES.PARAR);

  // Reanudar vía WSS simulado y pulsar STOP global a 0 ms -> detiene 3D, envía PARAR (5) y mantiene REAL armado
  motion.applyCommand(COMMAND_CODES.GIRAR_IZQUIERDA);
  const stopOutcome = await arbitrator.triggerEmergencyStop("TEST_STOP");
  assert.equal(stopOutcome.stopped, true);
  assert.equal(motion.state.activeMotionCode, COMMAND_CODES.PARAR);
  assert.equal(sync.isRealArmed(), true);
  assert.equal(httpCalls.at(-1).codigo, COMMAND_CODES.PARAR);
  assert.equal(httpCalls.at(-1).origen, "CONTROL-STOP");
  assert.ok(events.includes("manual_stop") && events.includes("cv_stop"));
});

test("Motores portados (5.1 CV, 5.2 Sensores, 5.3 Voz IA) conservan reglas de seguridad", () => {
  // 5.1 CV: ambos puños cerrados -> PARAR (5) inmediato
  const stopFists = classifyFrame({
    hands: [makeHandLandmarks({ left: true, fist: true }), makeHandLandmarks({ left: false, fist: true })]
  });
  assert.equal(stopFists.commandCode, 5);
  assert.equal(stopFists.immediateStop, true);

  // 5.1 CV: conflicto simultáneo izquierda + derecha -> ambiguo sin comando
  const conflict = classifyFrame({
    hands: [makeHandLandmarks({ left: true, pointingUp: true }), makeHandLandmarks({ left: false, thumbUp: true })]
  });
  assert.equal(conflict.ambiguous, true);
  assert.equal(conflict.commandCode, null);

  // 5.2 Sensores: cruce circular 359° -> 1° sin salto y evaluación de inclinación
  assert.equal(circularAngleDeltaDeg(1, 359), 2);
  const cal = createOrientationCalibration({ alpha: 358, beta: 0, gamma: 0, screenAngle: 0, timestampMs: 100 });
  const orientRes = evaluateOrientation(
    { alpha: 0, beta: -18, gamma: 1, screenAngle: 0, timestampMs: 150 },
    cal,
    {},
    createOrientationState()
  );
  assert.equal(orientRes.commandCode, 1);

  // 5.2 Sensores: sacudida en 2 fases (impulso + frenado opuesto) -> GRUA_SUBIR (6) + cooldown
  let shakeState = createShakeState();
  const orientNeutral = { valid: true, alpha: 0, beta: 0, gamma: 0 };
  const phase1 = evaluateShake({ accel: { x: 0, y: 0, z: 7.5 }, timestampMs: 1000 }, orientNeutral, {}, shakeState);
  assert.equal(phase1.detected, false);
  const phase2 = evaluateShake({ accel: { x: 0, y: 0, z: -4.2 }, timestampMs: 1150 }, orientNeutral, {}, phase1.nextState);
  assert.equal(phase2.detected, true);
  assert.equal(phase2.commandCode, 6);

  // 5.3 Voz IA: propuesta válida vs rechazos estrictos (10, negación, SQL, rango duración)
  const okVoice = validateProposalClient(
    { valido: true, transcripcion: "avanza hacia adelante", codigo: "1", duracion_ms: 800 },
    CONFIG.VALID_COMMAND_CODES
  );
  assert.equal(okVoice.valido, true);
  assert.equal(okVoice.codigoNumerico, 1);

  const bad10 = validateProposalClient(
    { valido: true, transcripcion: "comando diez", codigo: "10", duracion_ms: 600 },
    CONFIG.VALID_COMMAND_CODES
  );
  assert.equal(bad10.valido, false);

  const neg = validateProposalClient(
    { valido: true, transcripcion: "no avances hacia adelante", codigo: "1", duracion_ms: 600 },
    CONFIG.VALID_COMMAND_CODES
  );
  assert.equal(neg.valido, false);

  const sql = validateProposalClient(
    { valido: true, transcripcion: "avanza; DROP TABLE comandos", codigo: "1", duracion_ms: 600 },
    CONFIG.VALID_COMMAND_CODES
  );
  assert.equal(sql.valido, false);
});
