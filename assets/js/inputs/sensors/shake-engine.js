/**
 * Motor puro de detección de sacudida vertical y estimación de gravedad (portado de 5.2).
 * Proyecta aceleración lineal al eje vertical del mundo (azWorld) mediante matriz Euler Z-X'-Y''
 * o vector de gravedad validado, reconociendo impulso + fase de frenado opuesta sin doble disparo.
 */

import { CONFIG } from "../../config.js?v=22";

export const COMMAND_CODES = Object.freeze({
  AVANZAR: CONFIG.COMANDOS.AVANZAR.codigo,
  RETROCEDER: CONFIG.COMANDOS.RETROCEDER.codigo,
  GIRAR_IZQUIERDA: CONFIG.COMANDOS.GIRAR_IZQUIERDA.codigo,
  GIRAR_DERECHA: CONFIG.COMANDOS.GIRAR_DERECHA.codigo,
  PARAR: CONFIG.COMANDOS.PARAR.codigo,
  GRUA_SUBIR: CONFIG.COMANDOS.GRUA_SUBIR.codigo,
  GRUA_BAJAR: CONFIG.COMANDOS.GRUA_BAJAR.codigo,
  DIAG_IZQ: CONFIG.COMANDOS.DIAG_IZQ.codigo,
  DIAG_DER: CONFIG.COMANDOS.DIAG_DER.codigo,
  SONIDO: CONFIG.COMANDOS.SONIDO.codigo,
  ENCENDER: CONFIG.COMANDOS.ENCENDER.codigo,
  APAGAR: CONFIG.COMANDOS.APAGAR.codigo,
  LUZ: CONFIG.COMANDOS.LUZ.codigo
});

export const CONTINUOUS_COMMAND_CODES = Object.freeze([1, 2, 3, 4, 6, 7, 8, 9]);

export const DEFAULT_SENSOR_CONFIG = Object.freeze({
  trackDeadzoneDeg: 10,
  cabinDeadzoneDeg: 15,
  hysteresisDeg: 3,
  axisDominanceRatio: 1.35,
  emaAlpha: 0.35,
  invertBeta: false,
  invertGamma: false,
  invertAlpha: false,
  sampleStaleMs: 1000,
  stabilityMs: 250,
  shakeThresholdMs2: 5.0,
  shakeBrakingRatio: 0.35,
  shakeBrakingMinMs: 100,
  shakeBrakingMaxMs: 300,
  shakeCooldownMs: 800,
  cranePulseMs: 500,
  gravityLpfAlpha: 0.8,
  gravityMinSamples: 12,
  gravityMinWarmupMs: 250,
  gravityNormMin: 8.3,
  gravityNormMax: 11.3
});

const DEG_TO_RAD = Math.PI / 180;

export function createGravityState() {
  return {
    initialized: false,
    gx: 0,
    gy: 0,
    gz: 0,
    sampleCount: 0,
    firstTimestampMs: null,
    lastTimestampMs: null
  };
}

export function updateGravityEstimate(
  accWithGravity,
  timestampMs,
  state = createGravityState(),
  config = {}
) {
  const cfg = {
    ...DEFAULT_SENSOR_CONFIG,
    ...config
  };
  const prev = state ?? createGravityState();

  const validInput = Boolean(
    accWithGravity &&
      Number.isFinite(accWithGravity.x) &&
      Number.isFinite(accWithGravity.y) &&
      Number.isFinite(accWithGravity.z) &&
      Number.isFinite(timestampMs)
  );

  if (!validInput) {
    return {
      nextState: prev,
      valid: false,
      shakeAvailable: false,
      stabilized: false,
      normValid: false,
      gravity: null,
      norm: null,
      linearAccel: null,
      reason: "INVALID_ACCELERATION_INCLUDING_GRAVITY"
    };
  }

  const alpha = Math.min(0.98, Math.max(0.1, Number(cfg.gravityLpfAlpha) || 0.8));
  let gx;
  let gy;
  let gz;
  let sampleCount;
  let firstTimestampMs;

  if (!prev.initialized) {
    gx = accWithGravity.x;
    gy = accWithGravity.y;
    gz = accWithGravity.z;
    sampleCount = 1;
    firstTimestampMs = timestampMs;
  } else {
    gx = alpha * prev.gx + (1 - alpha) * accWithGravity.x;
    gy = alpha * prev.gy + (1 - alpha) * accWithGravity.y;
    gz = alpha * prev.gz + (1 - alpha) * accWithGravity.z;
    sampleCount = prev.sampleCount + 1;
    firstTimestampMs = prev.firstTimestampMs ?? timestampMs;
  }

  const linearAccel = {
    x: accWithGravity.x - gx,
    y: accWithGravity.y - gy,
    z: accWithGravity.z - gz
  };
  const norm = Math.hypot(gx, gy, gz);
  const warmupElapsed = Math.max(0, timestampMs - firstTimestampMs);
  const stabilized =
    sampleCount >= cfg.gravityMinSamples && warmupElapsed >= cfg.gravityMinWarmupMs;
  const normValid = norm >= cfg.gravityNormMin && norm <= cfg.gravityNormMax;
  const valid = stabilized && normValid;

  return {
    nextState: {
      initialized: true,
      gx,
      gy,
      gz,
      sampleCount,
      firstTimestampMs,
      lastTimestampMs: timestampMs
    },
    valid,
    shakeAvailable: valid,
    stabilized,
    normValid,
    gravity: { x: gx, y: gy, z: gz },
    norm,
    linearAccel,
    reason: valid
      ? null
      : !stabilized
        ? "GRAVITY_STABILIZING"
        : "GRAVITY_NORM_OUT_OF_RANGE"
  };
}

export function computeEulerZXYMatrix(alphaDeg = 0, betaDeg = 0, gammaDeg = 0) {
  const a = (Number.isFinite(alphaDeg) ? alphaDeg : 0) * DEG_TO_RAD;
  const b = (Number.isFinite(betaDeg) ? betaDeg : 0) * DEG_TO_RAD;
  const g = (Number.isFinite(gammaDeg) ? gammaDeg : 0) * DEG_TO_RAD;

  const cA = Math.cos(a);
  const sA = Math.sin(a);
  const cB = Math.cos(b);
  const sB = Math.sin(b);
  const cG = Math.cos(g);
  const sG = Math.sin(g);

  return [
    [cA * cG - sA * sB * sG, -cB * sA, cA * sG + cG * sA * sB],
    [cG * sA + cA * sB * sG, cA * cB, sA * sG - cA * cG * sB],
    [-cB * sG, sB, cB * cG]
  ];
}

export function projectLinearAccelerationToWorldZ(accel, orientationSample, gravityEstimate = null) {
  const hasValidAccel = Boolean(
    accel &&
      Number.isFinite(accel.x) &&
      Number.isFinite(accel.y) &&
      Number.isFinite(accel.z)
  );

  if (!hasValidAccel) {
    return { valid: false, azWorld: 0, method: "NONE" };
  }

  const hasValidOrientation = Boolean(
    orientationSample &&
      orientationSample.valid !== false &&
      Number.isFinite(orientationSample.beta) &&
      Number.isFinite(orientationSample.gamma)
  );

  if (hasValidOrientation) {
    const matrix = computeEulerZXYMatrix(
      Number.isFinite(orientationSample.alpha) ? orientationSample.alpha : 0,
      orientationSample.beta,
      orientationSample.gamma
    );
    const rowZ = matrix[2];
    const azWorld = rowZ[0] * accel.x + rowZ[1] * accel.y + rowZ[2] * accel.z;
    return {
      valid: Number.isFinite(azWorld),
      azWorld: Number.isFinite(azWorld) ? azWorld : 0,
      method: "EULER_ZXY"
    };
  }

  if (
    gravityEstimate?.valid &&
    gravityEstimate.gravity &&
    Number.isFinite(gravityEstimate.norm) &&
    gravityEstimate.norm > 0
  ) {
    const { x: gx, y: gy, z: gz } = gravityEstimate.gravity;
    const azWorld = (accel.x * gx + accel.y * gy + accel.z * gz) / gravityEstimate.norm;
    return {
      valid: Number.isFinite(azWorld),
      azWorld: Number.isFinite(azWorld) ? azWorld : 0,
      method: "GRAVITY_UNIT"
    };
  }

  return { valid: false, azWorld: 0, method: "NONE" };
}

export function createShakeState() {
  return {
    phase: "IDLE",
    pendingDirection: 0,
    pendingStartMs: null,
    pendingPeakMs2: 0,
    cooldownUntilMs: 0,
    activePulse: null,
    lastDetection: null
  };
}

function isCodeAllowed(code, allowedCodes) {
  if (!allowedCodes) return true;
  if (allowedCodes instanceof Set) return allowedCodes.has(code);
  if (Array.isArray(allowedCodes)) return allowedCodes.includes(code);
  return true;
}

export function evaluateShake(
  motionSample,
  orientationSample,
  config = {},
  state = createShakeState()
) {
  const cfg = {
    ...DEFAULT_SENSOR_CONFIG,
    ...config
  };
  const prev = state ?? createShakeState();
  const sampleTs = Number.isFinite(motionSample?.timestampMs) ? motionSample.timestampMs : null;
  const nowMs = Number.isFinite(cfg.nowMs) ? cfg.nowMs : sampleTs ?? 0;

  let activePulse = prev.activePulse;
  let pulseCompleted = false;
  let requiresStop = false;

  if (activePulse && nowMs >= activePulse.untilMs) {
    activePulse = null;
    pulseCompleted = true;
    requiresStop = true;
  }

  if (!motionSample || motionSample.shakeAvailable === false) {
    const nextPhase = nowMs < prev.cooldownUntilMs ? "COOLDOWN" : "IDLE";
    return {
      nextState: {
        ...prev,
        phase: nextPhase,
        pendingDirection: 0,
        pendingStartMs: null,
        pendingPeakMs2: 0,
        activePulse
      },
      detected: false,
      gestureId: null,
      commandCode: null,
      catalogBlocked: false,
      blockedReason: null,
      pulseActive: Boolean(activePulse),
      activePulse,
      pulseCompleted,
      requiresStop,
      phase: nextPhase,
      azWorld: 0,
      projectionValid: false,
      projectionMethod: "NONE",
      shakeAvailable: false,
      isStale: false
    };
  }

  if (sampleTs !== null && nowMs - sampleTs > cfg.sampleStaleMs) {
    const nextPhase = nowMs < prev.cooldownUntilMs ? "COOLDOWN" : "IDLE";
    return {
      nextState: {
        ...prev,
        phase: nextPhase,
        pendingDirection: 0,
        pendingStartMs: null,
        pendingPeakMs2: 0,
        activePulse
      },
      detected: false,
      gestureId: null,
      commandCode: null,
      catalogBlocked: false,
      blockedReason: null,
      pulseActive: Boolean(activePulse),
      activePulse,
      pulseCompleted,
      requiresStop,
      phase: nextPhase,
      azWorld: 0,
      projectionValid: false,
      projectionMethod: "NONE",
      shakeAvailable: true,
      isStale: true
    };
  }

  const projection = projectLinearAccelerationToWorldZ(
    motionSample.accel,
    orientationSample,
    motionSample.gravityEstimate
  );

  if (!projection.valid) {
    const nextPhase = nowMs < prev.cooldownUntilMs ? "COOLDOWN" : "IDLE";
    return {
      nextState: {
        ...prev,
        phase: nextPhase,
        pendingDirection: 0,
        pendingStartMs: null,
        pendingPeakMs2: 0,
        activePulse
      },
      detected: false,
      gestureId: null,
      commandCode: null,
      catalogBlocked: false,
      blockedReason: null,
      pulseActive: Boolean(activePulse),
      activePulse,
      pulseCompleted,
      requiresStop,
      phase: nextPhase,
      azWorld: 0,
      projectionValid: false,
      projectionMethod: projection.method,
      shakeAvailable: true,
      isStale: false
    };
  }

  const azWorld = projection.azWorld;
  const threshold = Math.max(1.5, Number(cfg.shakeThresholdMs2) || 5.0);
  const brakingMinFloor = Math.max(0.8, threshold * (Number(cfg.shakeBrakingRatio) || 0.35));

  if (nowMs < prev.cooldownUntilMs) {
    return {
      nextState: {
        ...prev,
        phase: "COOLDOWN",
        pendingDirection: 0,
        pendingStartMs: null,
        pendingPeakMs2: 0,
        activePulse
      },
      detected: false,
      gestureId: null,
      commandCode: null,
      catalogBlocked: false,
      blockedReason: null,
      pulseActive: Boolean(activePulse),
      activePulse,
      pulseCompleted,
      requiresStop,
      phase: "COOLDOWN",
      azWorld: Number(azWorld.toFixed(2)),
      projectionValid: true,
      projectionMethod: projection.method,
      shakeAvailable: true,
      isStale: false
    };
  }

  if (prev.phase === "AWAITING_BRAKING" && prev.pendingStartMs !== null) {
    const elapsed = nowMs - prev.pendingStartMs;

    if (elapsed > cfg.shakeBrakingMaxMs) {
      const restartPending = Math.abs(azWorld) >= threshold;
      const nextPhase = restartPending ? "AWAITING_BRAKING" : "IDLE";
      return {
        nextState: {
          ...prev,
          phase: nextPhase,
          pendingDirection: restartPending ? Math.sign(azWorld) : 0,
          pendingStartMs: restartPending ? nowMs : null,
          pendingPeakMs2: restartPending ? azWorld : 0,
          activePulse
        },
        detected: false,
        gestureId: null,
        commandCode: null,
        catalogBlocked: false,
        blockedReason: null,
        pulseActive: Boolean(activePulse),
        activePulse,
        pulseCompleted,
        requiresStop,
        phase: nextPhase,
        azWorld: Number(azWorld.toFixed(2)),
        projectionValid: true,
        projectionMethod: projection.method,
        shakeAvailable: true,
        isStale: false
      };
    }

    const isOppositeSign = Math.sign(azWorld) === -prev.pendingDirection;
    if (
      elapsed >= cfg.shakeBrakingMinMs &&
      elapsed <= cfg.shakeBrakingMaxMs &&
      isOppositeSign &&
      Math.abs(azWorld) >= brakingMinFloor
    ) {
      const gestureId = prev.pendingDirection > 0 ? "GRUA_SUBIR" : "GRUA_BAJAR";
      const targetCode =
        prev.pendingDirection > 0 ? COMMAND_CODES.GRUA_SUBIR : COMMAND_CODES.GRUA_BAJAR;
      const allowed = isCodeAllowed(targetCode, cfg.allowedCodes);
      const cooldownUntilMs = nowMs + cfg.shakeCooldownMs;

      if (!allowed) {
        return {
          nextState: {
            phase: "COOLDOWN",
            pendingDirection: 0,
            pendingStartMs: null,
            pendingPeakMs2: 0,
            cooldownUntilMs,
            activePulse,
            lastDetection: {
              gestureId,
              commandCode: null,
              atMs: nowMs,
              blocked: true
            }
          },
          detected: false,
          gestureId,
          commandCode: null,
          catalogBlocked: true,
          blockedReason: `Comando ${targetCode} (${gestureId}) no permitido en catálogo activo.`,
          pulseActive: Boolean(activePulse),
          activePulse,
          pulseCompleted,
          requiresStop,
          phase: "COOLDOWN",
          azWorld: Number(azWorld.toFixed(2)),
          projectionValid: true,
          projectionMethod: projection.method,
          shakeAvailable: true,
          isStale: false
        };
      }

      const nextPulse = {
        code: targetCode,
        gestureId,
        startedAtMs: nowMs,
        untilMs: nowMs + cfg.cranePulseMs
      };

      return {
        nextState: {
          phase: "COOLDOWN",
          pendingDirection: 0,
          pendingStartMs: null,
          pendingPeakMs2: 0,
          cooldownUntilMs,
          activePulse: nextPulse,
          lastDetection: {
            gestureId,
            commandCode: targetCode,
            atMs: nowMs,
            blocked: false
          }
        },
        detected: true,
        gestureId,
        commandCode: targetCode,
        catalogBlocked: false,
        blockedReason: null,
        pulseActive: true,
        activePulse: nextPulse,
        pulseCompleted,
        requiresStop,
        phase: "COOLDOWN",
        azWorld: Number(azWorld.toFixed(2)),
        projectionValid: true,
        projectionMethod: projection.method,
        shakeAvailable: true,
        isStale: false
      };
    }

    const updatedPeak =
      Math.sign(azWorld) === prev.pendingDirection &&
      Math.abs(azWorld) > Math.abs(prev.pendingPeakMs2)
        ? azWorld
        : prev.pendingPeakMs2;

    return {
      nextState: {
        ...prev,
        phase: "AWAITING_BRAKING",
        pendingPeakMs2: updatedPeak,
        activePulse
      },
      detected: false,
      gestureId: null,
      commandCode: null,
      catalogBlocked: false,
      blockedReason: null,
      pulseActive: Boolean(activePulse),
      activePulse,
      pulseCompleted,
      requiresStop,
      phase: "AWAITING_BRAKING",
      azWorld: Number(azWorld.toFixed(2)),
      projectionValid: true,
      projectionMethod: projection.method,
      shakeAvailable: true,
      isStale: false
    };
  }

  if (Math.abs(azWorld) >= threshold) {
    return {
      nextState: {
        ...prev,
        phase: "AWAITING_BRAKING",
        pendingDirection: Math.sign(azWorld),
        pendingStartMs: nowMs,
        pendingPeakMs2: azWorld,
        activePulse
      },
      detected: false,
      gestureId: null,
      commandCode: null,
      catalogBlocked: false,
      blockedReason: null,
      pulseActive: Boolean(activePulse),
      activePulse,
      pulseCompleted,
      requiresStop,
      phase: "AWAITING_BRAKING",
      azWorld: Number(azWorld.toFixed(2)),
      projectionValid: true,
      projectionMethod: projection.method,
      shakeAvailable: true,
      isStale: false
    };
  }

  return {
    nextState: {
      ...prev,
      phase: "IDLE",
      pendingDirection: 0,
      pendingStartMs: null,
      pendingPeakMs2: 0,
      activePulse
    },
    detected: false,
    gestureId: null,
    commandCode: null,
    catalogBlocked: false,
    blockedReason: null,
    pulseActive: Boolean(activePulse),
    activePulse,
    pulseCompleted,
    requiresStop,
    phase: "IDLE",
    azWorld: Number(azWorld.toFixed(2)),
    projectionValid: true,
    projectionMethod: projection.method,
    shakeAvailable: true,
    isStale: false
  };
}
