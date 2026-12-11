/**
 * Módulo puro de cinemática y especificaciones dimensionales del Gemelo Digital 3D.
 * Sin dependencias de DOM, Three.js ni red; reutilizable en twin-model.js y pruebas Node.js.
 *
 * Sistema de coordenadas diestro (1 unidad = 1 metro):
 *  - +Y: arriba (suelo en y = 0)
 *  - +Z: frente (hacia donde apunta el brazo en pose inicial)
 *  - +X: izquierda (track_left en +0.017 m, cabina en +X, +Z)
 *  - -X: derecha   (track_right en -0.017 m, boom_pivot en -0.007 m)
 */

export const OFFICIAL_CODES = Object.freeze([1, 2, 3, 4, 5, 6, 7, 8, 9, 11, 12, 13, 14]);

export const COMMAND_CODES = Object.freeze({
  AVANZAR: 1,
  RETROCEDER: 2,
  GIRAR_IZQUIERDA: 3,
  GIRAR_DERECHA: 4,
  PARAR: 5,
  GRUA_SUBIR: 6,
  GRUA_BAJAR: 7,
  DIAG_IZQ: 8,
  DIAG_DER: 9,
  SONIDO: 11,
  ENCENDER: 12,
  APAGAR: 13,
  LUZ: 14
});

export const TWIN_DIMENSIONS = Object.freeze({
  SCALE_LABEL: "1:64",
  ENVELOPE_LENGTH: 0.170,
  ENVELOPE_WIDTH: 0.045,
  ENVELOPE_HEIGHT: 0.080,

  TRACK_GAUGE: 0.034,
  TRACK_HALF_GAUGE: 0.017,
  TRACK_LENGTH: 0.072,
  TRACK_WIDTH: 0.011,
  TRACK_HEIGHT: 0.014,

  TURRET_HEIGHT_Y: 0.017,
  TURRET_LENGTH: 0.070,
  TURRET_WIDTH: 0.044,
  TURRET_Z_MIN: -0.040,
  TURRET_Z_MAX: 0.030,

  BOOM_PIVOT_OFFSET: Object.freeze({ x: -0.007, y: 0.015, z: 0.014 }),
  BOOM_LENGTH: 0.074,
  STICK_LENGTH: 0.044,
  BUCKET_REACH: 0.022,
  BUCKET_WIDTH: 0.016,
  BUCKET_BELLY_DEPTH: 0.009,
  BUCKET_OUTER_BACK_Y: 0.0125,
  BUCKET_OUTER_BACK_Z: 0.013,
  BUCKET_TOOTH_LOCAL_Y: -0.0123,
  BUCKET_TOOTH_LOCAL_Z: 0.0188
});

export const PIVOT_SPECS = Object.freeze({
  turret_pivot: Object.freeze({
    axis: "y",
    initialDeg: 0,
    minDeg: -90,
    maxDeg: 90,
    localPos: Object.freeze([0, TWIN_DIMENSIONS.TURRET_HEIGHT_Y, 0])
  }),
  boom_pivot: Object.freeze({
    axis: "x",
    initialDeg: -34,
    minDeg: -58,
    maxDeg: -12,
    localPos: Object.freeze([
      TWIN_DIMENSIONS.BOOM_PIVOT_OFFSET.x,
      TWIN_DIMENSIONS.BOOM_PIVOT_OFFSET.y,
      TWIN_DIMENSIONS.BOOM_PIVOT_OFFSET.z
    ])
  }),
  stick_pivot: Object.freeze({
    axis: "x",
    initialDeg: 70,
    minDeg: 38,
    maxDeg: 108,
    localPos: Object.freeze([0, 0, TWIN_DIMENSIONS.BOOM_LENGTH])
  }),
  bucket_pivot: Object.freeze({
    axis: "x",
    initialDeg: 24,
    minDeg: -30,
    maxDeg: 65,
    localPos: Object.freeze([0, 0, TWIN_DIMENSIONS.STICK_LENGTH])
  })
});

export const COUPLED_ARM_KEYFRAMES = Object.freeze({
  LOW: Object.freeze({ lift: 0.0, boomDeg: -12, stickDeg: 38, bucketDeg: 12 }),
  WORK: Object.freeze({ lift: 0.45, boomDeg: -34, stickDeg: 70, bucketDeg: 24 }),
  HIGH: Object.freeze({ lift: 1.0, boomDeg: -56, stickDeg: 96, bucketDeg: 58 })
});

export const TWIN_SPEEDS = Object.freeze({
  LINEAR_SPEED_MPS: 0.055,
  DIFF_TRACK_SPEED_MPS: 0.024,
  TURRET_SPEED_DPS: 65,
  ARM_COUPLED_SPEED_UPS: 0.48
});

export function clamp(value, min, max) {
  return Math.max(min, Math.min(max, value));
}

export function degToRad(deg) {
  return (deg * Math.PI) / 180;
}

export function radToDeg(rad) {
  return (rad * 180) / Math.PI;
}

function lerp(a, b, t) {
  return a + (b - a) * t;
}

export function isOfficialCommandCode(code) {
  return OFFICIAL_CODES.includes(Number(code));
}

/**
 * Calcula los ángulos acoplados (en grados) de boom, stick y bucket para armLift ∈ [0, 1].
 */
export function computeCoupledArmAngles(armLift = COUPLED_ARM_KEYFRAMES.WORK.lift) {
  const u = clamp(Number(armLift) || 0, 0, 1);
  const { LOW, WORK, HIGH } = COUPLED_ARM_KEYFRAMES;

  if (u <= WORK.lift) {
    const t = WORK.lift > 0 ? u / WORK.lift : 0;
    return {
      armLift: u,
      boomDeg: lerp(LOW.boomDeg, WORK.boomDeg, t),
      stickDeg: lerp(LOW.stickDeg, WORK.stickDeg, t),
      bucketDeg: lerp(LOW.bucketDeg, WORK.bucketDeg, t)
    };
  }

  const span = 1 - WORK.lift;
  const t = span > 0 ? (u - WORK.lift) / span : 1;
  return {
    armLift: u,
    boomDeg: lerp(WORK.boomDeg, HIGH.boomDeg, t),
    stickDeg: lerp(WORK.stickDeg, HIGH.stickDeg, t),
    bucketDeg: lerp(WORK.bucketDeg, HIGH.bucketDeg, t)
  };
}

/**
 * Cinemática directa en el plano sagital local (Z, Y) de la torreta para validar altura > 0.
 * En Three.js con rotación alrededor de +X:
 *   y' = y * cos(θ) - z * sin(θ)
 *   z' = y * sin(θ) + z * cos(θ)
 */
export function computeArmForwardKinematics({ boomDeg, stickDeg, bucketDeg }) {
  const boomRootY = TWIN_DIMENSIONS.TURRET_HEIGHT_Y + TWIN_DIMENSIONS.BOOM_PIVOT_OFFSET.y;
  const boomRootZ = TWIN_DIMENSIONS.BOOM_PIVOT_OFFSET.z;

  const thBoom = degToRad(boomDeg);
  const thStick = degToRad(boomDeg + stickDeg);
  const thBucket = degToRad(boomDeg + stickDeg + bucketDeg);
  const thBucketLocal = degToRad(bucketDeg);

  const stickPivotY = boomRootY - TWIN_DIMENSIONS.BOOM_LENGTH * Math.sin(thBoom);
  const stickPivotZ = boomRootZ + TWIN_DIMENSIONS.BOOM_LENGTH * Math.cos(thBoom);

  const bucketPivotY = stickPivotY - TWIN_DIMENSIONS.STICK_LENGTH * Math.sin(thStick);
  const bucketPivotZ = stickPivotZ + TWIN_DIMENSIONS.STICK_LENGTH * Math.cos(thStick);

  // Espalda curva exterior del cucharón (cara orientada hacia +Z mundo)
  const backLocalY = TWIN_DIMENSIONS.BUCKET_OUTER_BACK_Y;
  const backLocalZ = TWIN_DIMENSIONS.BUCKET_OUTER_BACK_Z;
  const bucketOuterBack = {
    y: bucketPivotY + backLocalY * Math.cos(thBucket) - backLocalZ * Math.sin(thBucket),
    z: bucketPivotZ + backLocalY * Math.sin(thBucket) + backLocalZ * Math.cos(thBucket)
  };

  // Punta real de los 5 dientes del cucharón invertido (apuntando hacia -Z mundo / chasis)
  const toothLocalY = TWIN_DIMENSIONS.BUCKET_TOOTH_LOCAL_Y;
  const toothLocalZ = TWIN_DIMENSIONS.BUCKET_TOOTH_LOCAL_Z;
  const bucketToothTip = {
    y: bucketPivotY + toothLocalY * Math.cos(thBucket) - toothLocalZ * Math.sin(thBucket),
    z: bucketPivotZ + toothLocalY * Math.sin(thBucket) + toothLocalZ * Math.cos(thBucket)
  };

  const bucketLipY =
    bucketPivotY + (-0.009) * Math.cos(thBucket) - 0.0205 * Math.sin(thBucket);

  const bucketBellyLocalZ = 0.012;
  const bucketBellyLocalY = -TWIN_DIMENSIONS.BUCKET_BELLY_DEPTH;
  const bucketBellyY =
    bucketPivotY + bucketBellyLocalY * Math.cos(thBucket) - bucketBellyLocalZ * Math.sin(thBucket);

  // Punto superior del talón del stick (z=-0.0053, y=+0.0043 con bisel)
  const stickHeelY = stickPivotY + 0.0043 * Math.cos(thStick) - (-0.0053) * Math.sin(thStick);

  // Punto superior del codo de la pluma (z=0.033, y=+0.0142)
  const boomElbowY = boomRootY + 0.0142 * Math.cos(thBoom) - 0.033 * Math.sin(thBoom);

  // Posición de los dientes en coordenadas locales de stick_pivot para verificar no-intersección
  const bucketToothInStick = {
    y: toothLocalY * Math.cos(thBucketLocal) - toothLocalZ * Math.sin(thBucketLocal),
    z:
      TWIN_DIMENSIONS.STICK_LENGTH +
      toothLocalY * Math.sin(thBucketLocal) +
      toothLocalZ * Math.cos(thBucketLocal)
  };

  const maxReachZ = Math.max(
    stickPivotZ,
    bucketPivotZ,
    bucketOuterBack.z,
    bucketToothTip.z
  );
  const maxHeightY = Math.max(boomElbowY, stickHeelY, bucketOuterBack.y);

  return {
    boomPivot: { y: boomRootY, z: boomRootZ },
    stickPivot: { y: stickPivotY, z: stickPivotZ },
    bucketPivot: { y: bucketPivotY, z: bucketPivotZ },
    bucketOuterBack,
    bucketToothTip,
    bucketTip: bucketToothTip,
    bucketLipY,
    bucketBellyY,
    stickHeelY,
    boomElbowY,
    bucketToothInStick,
    maxReachZ,
    maxHeightY,
    minClearanceY: Math.min(
      stickPivotY,
      bucketPivotY,
      bucketToothTip.y,
      bucketLipY,
      bucketOuterBack.y
    )
  };
}

export function createInitialTwinState() {
  const initialArm = computeCoupledArmAngles(COUPLED_ARM_KEYFRAMES.WORK.lift);
  return {
    chassisX: 0,
    chassisZ: 0,
    chassisYawDeg: 0,
    trackOffsetLeft: 0,
    trackOffsetRight: 0,

    turretDeg: PIVOT_SPECS.turret_pivot.initialDeg,
    boomDeg: initialArm.boomDeg,
    stickDeg: initialArm.stickDeg,
    bucketDeg: initialArm.bucketDeg,
    armLift: initialArm.armLift,
    armCoupled: true,

    powered: true,
    lightsOn: true,
    soundEnabled: true,
    activeMotionCode: COMMAND_CODES.PARAR
  };
}

/**
 * Aplica cualquiera de los 13 códigos oficiales sobre el estado del gemelo (puro).
 */
export function applyCommandToState(state, rawCode) {
  const code = Number(rawCode);
  if (!isOfficialCommandCode(code)) {
    return { ok: false, reason: `Código ${rawCode} no existe en el catálogo oficial.` };
  }

  if (code === COMMAND_CODES.PARAR) {
    state.activeMotionCode = COMMAND_CODES.PARAR;
    return { ok: true, code };
  }

  if (code === COMMAND_CODES.ENCENDER) {
    state.powered = true;
    state.lightsOn = true;
    state.soundEnabled = true;
    return { ok: true, code };
  }

  if (code === COMMAND_CODES.APAGAR) {
    state.powered = false;
    state.lightsOn = false;
    state.soundEnabled = false;
    state.activeMotionCode = COMMAND_CODES.PARAR;
    return { ok: true, code };
  }

  if (code === COMMAND_CODES.LUZ) {
    if (!state.powered) {
      return { ok: false, reason: "Vehículo apagado (13): enciéndelo (12) para operar la luz." };
    }
    state.lightsOn = !state.lightsOn;
    return { ok: true, code };
  }

  if (code === COMMAND_CODES.SONIDO) {
    if (!state.powered) {
      return { ok: false, reason: "Vehículo apagado (13): enciéndelo (12) para operar el sonido." };
    }
    state.soundEnabled = !state.soundEnabled;
    return { ok: true, code };
  }

  if (!state.powered) {
    return { ok: false, reason: "Vehículo apagado (13): enciéndelo (12) antes de mover." };
  }

  state.activeMotionCode = code;
  return { ok: true, code };
}

/**
 * Avanza la simulación cinemática determinista dtSec segundos.
 * - 1/2: traslación en el frente local del chasis (+Z/-Z) + avance igual de ambas orugas.
 * - 3/4: rotación de turret_pivot en [-90°, +90°].
 * - 6/7: elevación/descenso acoplado del brazo manteniendo despeje y > 0.
 * - 8/9: giro diferencial de chasis (L = 0.034 m, ω = (v_R - v_L) / L).
 */
export function stepTwinKinematics(state, dtSec) {
  const dt = clamp(Number(dtSec) || 0, 0, 0.1);
  if (dt <= 0 || !state.powered) {
    return state;
  }

  const code = state.activeMotionCode;
  const yawRad = degToRad(state.chassisYawDeg);
  const fwdX = Math.sin(yawRad);
  const fwdZ = Math.cos(yawRad);

  if (code === COMMAND_CODES.AVANZAR || code === COMMAND_CODES.RETROCEDER) {
    const dir = code === COMMAND_CODES.AVANZAR ? 1 : -1;
    const ds = dir * TWIN_SPEEDS.LINEAR_SPEED_MPS * dt;
    state.chassisX += fwdX * ds;
    state.chassisZ += fwdZ * ds;
    state.trackOffsetLeft += ds;
    state.trackOffsetRight += ds;
  } else if (code === COMMAND_CODES.DIAG_IZQ || code === COMMAND_CODES.DIAG_DER) {
    // Giro diferencial: en sistema diestro (+X izq, -X der, +Z frente):
    // v_L = -dir * v, v_R = +dir * v -> ω = (v_R - v_L) / L?
    // Verificación diestra: girar a la IZQUIERDA (+rotation.y) requiere avanzar oruga DERECHA (+v)
    // y retroceder oruga IZQUIERDA (-v).
    const sign = code === COMMAND_CODES.DIAG_IZQ ? 1 : -1;
    const vLeft = -sign * TWIN_SPEEDS.DIFF_TRACK_SPEED_MPS;
    const vRight = sign * TWIN_SPEEDS.DIFF_TRACK_SPEED_MPS;
    const omegaRad = (vRight - vLeft) / TWIN_DIMENSIONS.TRACK_GAUGE;
    state.chassisYawDeg += radToDeg(omegaRad * dt);
    state.trackOffsetLeft += vLeft * dt;
    state.trackOffsetRight += vRight * dt;
  } else if (code === COMMAND_CODES.GIRAR_IZQUIERDA || code === COMMAND_CODES.GIRAR_DERECHA) {
    const sign = code === COMMAND_CODES.GIRAR_IZQUIERDA ? 1 : -1;
    state.turretDeg = clamp(
      state.turretDeg + sign * TWIN_SPEEDS.TURRET_SPEED_DPS * dt,
      PIVOT_SPECS.turret_pivot.minDeg,
      PIVOT_SPECS.turret_pivot.maxDeg
    );
  } else if (code === COMMAND_CODES.GRUA_SUBIR || code === COMMAND_CODES.GRUA_BAJAR) {
    const sign = code === COMMAND_CODES.GRUA_SUBIR ? 1 : -1;
    const nextLift = clamp(state.armLift + sign * TWIN_SPEEDS.ARM_COUPLED_SPEED_UPS * dt, 0, 1);
    const angles = computeCoupledArmAngles(nextLift);
    state.armCoupled = true;
    state.armLift = angles.armLift;
    state.boomDeg = angles.boomDeg;
    state.stickDeg = angles.stickDeg;
    state.bucketDeg = angles.bucketDeg;
  }

  return state;
}
