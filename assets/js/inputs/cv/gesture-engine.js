/**
 * Motor puro de reconocimiento de gestos a partir de 21 landmarks de MediaPipe (portado de 5.1).
 * Sin dependencias de DOM ni red; reutilizable en pruebas unitarias y en CONTROL.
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

export const MEDIAPIPE_CONFIG = Object.freeze({
  VERSION: "0.10.14",
  VISION_BUNDLE_URL:
    "https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.14/vision_bundle.mjs",
  WASM_URL: "https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.14/wasm",
  MODEL_URL:
    "https://storage.googleapis.com/mediapipe-models/hand_landmarker/hand_landmarker/float16/1/hand_landmarker.task",
  NUM_HANDS: 2,
  MIN_DETECTION_CONFIDENCE: 0.55,
  MIN_PRESENCE_CONFIDENCE: 0.55,
  MIN_TRACKING_CONFIDENCE: 0.55
});

export const CV_DEFAULT_THRESHOLDS = Object.freeze({
  stabilityMs: 250,
  lossTimeoutMs: 200,
  angularDeadzoneDeg: 6,
  angularHysteresisDeg: 6,
  minIndexVectorNorm: 0.25,
  deadzoneX: 0.22,
  deadzoneY: 0.22,
  hysteresis: 0.06,
  diagonalRatio: 0.65,
  pinchRatioThreshold: 0.42,
  pinchHysteresis: 0.06,
  maxFps: 30
});

export const KNOWN_CATALOG = Object.freeze({
  1: Object.freeze({ code: 1, key: "AVANZAR", label: "Avanzar", continuous: true }),
  2: Object.freeze({ code: 2, key: "RETROCEDER", label: "Retroceder", continuous: true }),
  3: Object.freeze({ code: 3, key: "GIRAR_IZQUIERDA", label: "Girar izquierda", continuous: true }),
  4: Object.freeze({ code: 4, key: "GIRAR_DERECHA", label: "Girar derecha", continuous: true }),
  5: Object.freeze({ code: 5, key: "PARAR", label: "Parar (Detener)", continuous: false }),
  6: Object.freeze({ code: 6, key: "GRUA_SUBIR", label: "Grúa subir", continuous: true }),
  7: Object.freeze({ code: 7, key: "GRUA_BAJAR", label: "Grúa bajar", continuous: true }),
  8: Object.freeze({ code: 8, key: "DIAG_IZQ", label: "Diagonal izquierda", continuous: true }),
  9: Object.freeze({ code: 9, key: "DIAG_DER", label: "Diagonal derecha", continuous: true }),
  11: Object.freeze({ code: 11, key: "SONIDO", label: "Sonido", continuous: false }),
  12: Object.freeze({ code: 12, key: "ENCENDER", label: "Encender", continuous: false }),
  13: Object.freeze({ code: 13, key: "APAGAR", label: "Apagar", continuous: false }),
  14: Object.freeze({ code: 14, key: "LUZ", label: "Luz", continuous: false })
});

export const DEFAULT_GESTURE_CONFIG = Object.freeze({
  angularDeadzoneDeg: CV_DEFAULT_THRESHOLDS.angularDeadzoneDeg,
  angularHysteresisDeg: CV_DEFAULT_THRESHOLDS.angularHysteresisDeg,
  minIndexVectorNorm: CV_DEFAULT_THRESHOLDS.minIndexVectorNorm,
  deadzoneX: CV_DEFAULT_THRESHOLDS.deadzoneX,
  deadzoneY: CV_DEFAULT_THRESHOLDS.deadzoneY,
  hysteresis: CV_DEFAULT_THRESHOLDS.hysteresis,
  diagonalRatio: CV_DEFAULT_THRESHOLDS.diagonalRatio,
  pinchRatioThreshold: CV_DEFAULT_THRESHOLDS.pinchRatioThreshold,
  pinchHysteresis: CV_DEFAULT_THRESHOLDS.pinchHysteresis,
  mirrorMode: true,
  invertHandedness: false,
  minPalmLength: 0.04,
  allowedCodes: null
});

const LEFT_DIRECTIONAL_GESTURES = new Set([
  "AVANZAR",
  "RETROCEDER",
  "GIRAR_IZQUIERDA",
  "GIRAR_DERECHA",
  "DIAG_IZQ",
  "DIAG_DER"
]);

const FINGER_CHAINS = Object.freeze({
  index: [5, 6, 7, 8],
  middle: [9, 10, 11, 12],
  ring: [13, 14, 15, 16],
  pinky: [17, 18, 19, 20]
});

export function clamp(value, min, max) {
  return Math.max(min, Math.min(max, value));
}

export function normalizeAngleDeg(deg) {
  let angle = ((deg + 180) % 360 + 360) % 360 - 180;
  if (angle === -180) {
    angle = 180;
  }
  return angle;
}

export function angleDiffDeg(a, b) {
  return normalizeAngleDeg(a - b);
}

export function dist2D(a, b) {
  return Math.hypot((a?.x ?? 0) - (b?.x ?? 0), (a?.y ?? 0) - (b?.y ?? 0));
}

export function dist3D(a, b) {
  return Math.hypot(
    (a?.x ?? 0) - (b?.x ?? 0),
    (a?.y ?? 0) - (b?.y ?? 0),
    (a?.z ?? 0) - (b?.z ?? 0)
  );
}

export function angleDeg(a, b, c) {
  const bax = (a?.x ?? 0) - (b?.x ?? 0);
  const bay = (a?.y ?? 0) - (b?.y ?? 0);
  const baz = (a?.z ?? 0) - (b?.z ?? 0);

  const bcx = (c?.x ?? 0) - (b?.x ?? 0);
  const bcy = (c?.y ?? 0) - (b?.y ?? 0);
  const bcz = (c?.z ?? 0) - (b?.z ?? 0);

  const magBA = Math.hypot(bax, bay, baz);
  const magBC = Math.hypot(bcx, bcy, bcz);
  if (magBA < 1e-6 || magBC < 1e-6) {
    return 0;
  }

  const dot = bax * bcx + bay * bcy + baz * bcz;
  const cosine = clamp(dot / (magBA * magBC), -1, 1);
  return (Math.acos(cosine) * 180) / Math.PI;
}

export function resolvePhysicalHandedness(rawLabel, { invertHandedness = false } = {}) {
  const normalized = String(rawLabel ?? "").trim().toLowerCase();
  if (normalized !== "left" && normalized !== "right") {
    return "UNKNOWN";
  }
  if (invertHandedness) {
    return normalized === "left" ? "RIGHT" : "LEFT";
  }
  return normalized === "left" ? "LEFT" : "RIGHT";
}

function getEffectiveX(lm, mirrorMode) {
  return mirrorMode ? 1 - lm.x : lm.x;
}

function isCodeAllowed(code, allowedCodes) {
  if (allowedCodes == null) return true;
  if (allowedCodes instanceof Set) return allowedCodes.has(code);
  if (Array.isArray(allowedCodes)) return allowedCodes.includes(code);
  return true;
}

function evaluateLongFinger(landmarks, [mcpIdx, pipIdx, dipIdx, tipIdx]) {
  const wrist = landmarks[0];
  const mcp = landmarks[mcpIdx];
  const pip = landmarks[pipIdx];
  const dip = landmarks[dipIdx];
  const tip = landmarks[tipIdx];

  const pipAngle = angleDeg(mcp, pip, dip);
  const dipAngle = angleDeg(pip, dip, tip);
  const straightAngle = angleDeg(mcp, pip, tip);
  const distWristToTip = dist3D(wrist, tip);
  const distWristToPip = Math.max(dist3D(wrist, pip), 1e-5);
  const extRatio = distWristToTip / distWristToPip;

  const extended = extRatio > 1.08 && straightAngle >= 140 && pipAngle >= 135;
  const curled = !extended && (extRatio < 1.06 || straightAngle < 125 || pipAngle < 120);

  return {
    extended,
    curled,
    pipAngle: Number(pipAngle.toFixed(1)),
    dipAngle: Number(dipAngle.toFixed(1)),
    straightAngle: Number(straightAngle.toFixed(1)),
    extRatio: Number(extRatio.toFixed(3))
  };
}

function evaluateThumb(landmarks, palmLength) {
  const wrist = landmarks[0];
  const cmc = landmarks[1];
  const mcp = landmarks[2];
  const ip = landmarks[3];
  const tip = landmarks[4];
  const indexMcp = landmarks[5];

  const thumbAngle = angleDeg(cmc, mcp, ip);
  const thumbIpAngle = angleDeg(mcp, ip, tip);
  const thumbStraight = angleDeg(cmc, mcp, tip);
  const thumbDy = (tip.y - mcp.y) / palmLength;
  const thumbToIndexMcp = dist3D(tip, indexMcp) / palmLength;
  const distTipFromWrist = dist3D(wrist, tip);
  const distIpFromWrist = dist3D(wrist, ip);

  const extended =
    thumbAngle >= 132 &&
    thumbIpAngle >= 130 &&
    distTipFromWrist > distIpFromWrist * 1.04 &&
    thumbToIndexMcp > 0.34;
  const curled = !extended;

  return {
    extended,
    curled,
    thumbAngle: Number(thumbAngle.toFixed(1)),
    thumbIpAngle: Number(thumbIpAngle.toFixed(1)),
    thumbStraight: Number(thumbStraight.toFixed(1)),
    thumbDy: Number(thumbDy.toFixed(3)),
    thumbToIndexMcp: Number(thumbToIndexMcp.toFixed(3))
  };
}

export function extractHandMetrics(hand, config = {}) {
  const cfg = { ...DEFAULT_GESTURE_CONFIG, ...config };
  const landmarks = hand?.landmarks;
  if (!Array.isArray(landmarks) || landmarks.length < 21) {
    return null;
  }

  const wrist = landmarks[0];
  const midMcp = landmarks[9];
  const dx = getEffectiveX(midMcp, cfg.mirrorMode) - getEffectiveX(wrist, cfg.mirrorMode);
  const dy = midMcp.y - wrist.y;
  const dz = (midMcp.z ?? 0) - (wrist.z ?? 0);

  const palmLength2D = Math.hypot(dx, dy);
  const palmLength = Math.hypot(dx, dy, dz);
  if (palmLength < cfg.minPalmLength) {
    return null;
  }

  const nx = dx / palmLength;
  const ny = dy / palmLength;
  const palmAngleDeg = (Math.atan2(dx, -dy) * 180) / Math.PI;
  const pinchRatio = dist3D(landmarks[4], landmarks[8]) / palmLength;

  const indexMcp = landmarks[5];
  const indexTip = landmarks[8];
  const indexDx = getEffectiveX(indexTip, cfg.mirrorMode) - getEffectiveX(indexMcp, cfg.mirrorMode);
  const indexDy = indexTip.y - indexMcp.y;
  const indexVectorLen2D = Math.hypot(indexDx, indexDy);
  const indexVectorNorm = indexVectorLen2D / palmLength;
  const indexAngleDeg = (Math.atan2(indexDx, -indexDy) * 180) / Math.PI;

  const index = evaluateLongFinger(landmarks, FINGER_CHAINS.index);
  const middle = evaluateLongFinger(landmarks, FINGER_CHAINS.middle);
  const ring = evaluateLongFinger(landmarks, FINGER_CHAINS.ring);
  const pinky = evaluateLongFinger(landmarks, FINGER_CHAINS.pinky);
  const thumb = evaluateThumb(landmarks, palmLength);

  const fourCurled = index.curled && middle.curled && ring.curled && pinky.curled;
  const isThumbUp = fourCurled && thumb.extended && thumb.thumbDy < -0.35;
  const isThumbDown = fourCurled && thumb.extended && thumb.thumbDy > 0.35;
  const isFist = fourCurled && !isThumbUp && !isThumbDown;
  const isOpenPalm = index.extended && middle.extended && ring.extended && pinky.extended;
  const isIndexPointing = index.extended && middle.curled && ring.curled && pinky.curled;

  const physicalRole = resolvePhysicalHandedness(hand.handedness, cfg);

  return {
    physicalRole,
    rawHandedness: hand.handedness ?? "Unknown",
    handednessConfidence:
      typeof hand.handednessScore === "number" ? Number(hand.handednessScore.toFixed(3)) : null,
    palmLength: Number(palmLength.toFixed(4)),
    palmLength2D: Number(palmLength2D.toFixed(4)),
    nx: Number(nx.toFixed(4)),
    ny: Number(ny.toFixed(4)),
    palmAngleDeg: Number(palmAngleDeg.toFixed(2)),
    indexDx: Number(indexDx.toFixed(4)),
    indexDy: Number(indexDy.toFixed(4)),
    indexVectorNorm: Number(indexVectorNorm.toFixed(3)),
    indexAngleDeg: Number(indexAngleDeg.toFixed(2)),
    pinchRatio: Number(pinchRatio.toFixed(3)),
    fingers: { thumb, index, middle, ring, pinky },
    fourCurled,
    isThumbUp,
    isThumbDown,
    isFist,
    isOpenPalm,
    isIndexPointing
  };
}

export function createNeutralCalibration(hands = [], config = {}) {
  const cfg = { ...DEFAULT_GESTURE_CONFIG, ...config };
  const calibration = {
    left: null,
    right: null,
    calibratedAt: Date.now()
  };

  for (const hand of hands) {
    const metrics = extractHandMetrics(hand, cfg);
    if (!metrics) continue;
    const refAngleDeg = metrics.isIndexPointing
      ? metrics.indexAngleDeg
      : metrics.palmLength2D >= cfg.minPalmLength
        ? metrics.palmAngleDeg
        : 0;
    const ref = {
      refNx: metrics.nx,
      refNy: metrics.ny,
      refPalmLength: metrics.palmLength,
      refAngleDeg
    };
    if (metrics.physicalRole === "LEFT" && !calibration.left) {
      calibration.left = ref;
    } else if (metrics.physicalRole === "RIGHT" && !calibration.right) {
      calibration.right = ref;
    }
  }

  return calibration;
}

function buildResult(partial) {
  return {
    gestureId: "NEUTRAL",
    commandCode: null,
    symbol: "NEUTRAL",
    label: "Neutral",
    handRole: "NONE",
    heuristicScore: 0,
    immediateStop: false,
    ambiguous: false,
    trackingLost: false,
    blockedByCatalog: null,
    debugMetrics: {},
    ...partial
  };
}

function buildLeftSectors(allowedCodes) {
  const hasDiagLeft = isCodeAllowed(COMMAND_CODES.DIAG_IZQ, allowedCodes);
  const hasDiagRight = isCodeAllowed(COMMAND_CODES.DIAG_DER, allowedCodes);

  const upMin = hasDiagLeft ? -22.5 : -45;
  const upMax = hasDiagRight ? 22.5 : 45;

  const sectors = [
    {
      code: COMMAND_CODES.AVANZAR,
      key: "AVANZAR",
      centerDeg: 0,
      minDeg: upMin,
      maxDeg: upMax,
      wraps180: false
    },
    {
      code: COMMAND_CODES.RETROCEDER,
      key: "RETROCEDER",
      centerDeg: 180,
      halfWidthDeg: 45,
      wraps180: true
    },
    {
      code: COMMAND_CODES.GIRAR_IZQUIERDA,
      key: "GIRAR_IZQUIERDA",
      centerDeg: -90,
      minDeg: -135,
      maxDeg: hasDiagLeft ? -67.5 : -45,
      wraps180: false
    },
    {
      code: COMMAND_CODES.GIRAR_DERECHA,
      key: "GIRAR_DERECHA",
      centerDeg: 90,
      minDeg: hasDiagRight ? 67.5 : 45,
      maxDeg: 135,
      wraps180: false
    }
  ];

  if (hasDiagLeft) {
    sectors.push({
      code: COMMAND_CODES.DIAG_IZQ,
      key: "DIAG_IZQ",
      centerDeg: -45,
      minDeg: -67.5,
      maxDeg: -22.5,
      wraps180: false
    });
  }

  if (hasDiagRight) {
    sectors.push({
      code: COMMAND_CODES.DIAG_DER,
      key: "DIAG_DER",
      centerDeg: 45,
      minDeg: 22.5,
      maxDeg: 67.5,
      wraps180: false
    });
  }

  return sectors;
}

function isAngleInSector(angleDegValue, sector, marginDeg) {
  if (sector.wraps180) {
    return Math.abs(angleDiffDeg(angleDegValue, 180)) <= sector.halfWidthDeg + marginDeg;
  }
  return (
    angleDegValue >= sector.minDeg - marginDeg &&
    angleDegValue <= sector.maxDeg + marginDeg
  );
}

function classifyLeftHand(metrics, calibration, cfg, previousGestureId) {
  const refAngleDeg = calibration?.left?.refAngleDeg ?? 0;
  const relAngleDeg = normalizeAngleDeg(metrics.indexAngleDeg - refAngleDeg);
  const deadzoneDeg = clamp(Number(cfg.angularDeadzoneDeg ?? 6), 0, 20);
  const hysteresisDeg = clamp(Number(cfg.angularHysteresisDeg ?? 6), 0, 20);

  const baseMetrics = {
    tiltX: Number((metrics.nx - (calibration?.left?.refNx ?? 0)).toFixed(4)),
    tiltY: Number((metrics.ny - (calibration?.left?.refNy ?? 0)).toFixed(4)),
    indexAngleDeg: metrics.indexAngleDeg,
    relAngleDeg: Number(relAngleDeg.toFixed(2)),
    refAngleDeg: Number(refAngleDeg.toFixed(2)),
    indexVectorNorm: metrics.indexVectorNorm,
    angularDeadzoneDeg: deadzoneDeg,
    angularHysteresisDeg: hysteresisDeg
  };

  if (metrics.isOpenPalm) {
    return {
      gestureId: "NEUTRAL",
      commandCode: null,
      symbol: "NEUTRAL",
      label: "Palma abierta (Neutral)",
      heuristicScore: 0.9,
      blockedByCatalog: null,
      ...baseMetrics
    };
  }

  if (!metrics.isIndexPointing) {
    return {
      gestureId: "NEUTRAL",
      commandCode: null,
      symbol: "NEUTRAL",
      label: "Mano izquierda en reposo",
      heuristicScore: 0.75,
      blockedByCatalog: null,
      ...baseMetrics
    };
  }

  if (metrics.indexVectorNorm < cfg.minIndexVectorNorm) {
    return {
      gestureId: "NEUTRAL",
      commandCode: null,
      symbol: "NEUTRAL",
      label: "Índice apuntando hacia cámara (Neutral)",
      heuristicScore: 0.65,
      blockedByCatalog: null,
      ...baseMetrics
    };
  }

  const sectors = buildLeftSectors(cfg.allowedCodes);
  let matchedSector = null;

  if (LEFT_DIRECTIONAL_GESTURES.has(previousGestureId)) {
    const prevSector = sectors.find((s) => s.key === previousGestureId);
    if (prevSector && isAngleInSector(relAngleDeg, prevSector, hysteresisDeg)) {
      matchedSector = prevSector;
    }
  }

  if (!matchedSector) {
    matchedSector =
      sectors.find((sector) => isAngleInSector(relAngleDeg, sector, -deadzoneDeg)) ?? null;
  }

  if (!matchedSector) {
    return {
      gestureId: "NEUTRAL",
      commandCode: null,
      symbol: "NEUTRAL",
      label: "Zona muerta angular (borde de sector)",
      heuristicScore: 0.6,
      blockedByCatalog: null,
      ...baseMetrics
    };
  }

  const selectedCode = matchedSector.code;
  if (!isCodeAllowed(selectedCode, cfg.allowedCodes)) {
    const entry = KNOWN_CATALOG[selectedCode];
    return {
      gestureId: "NEUTRAL",
      commandCode: null,
      symbol: "NEUTRAL",
      label: "Bloqueado por catálogo activo",
      heuristicScore: 0,
      blockedByCatalog: { code: selectedCode, key: entry?.key ?? String(selectedCode) },
      ...baseMetrics
    };
  }

  const catalogEntry = KNOWN_CATALOG[selectedCode];
  const distFromCenter = Math.abs(angleDiffDeg(relAngleDeg, matchedSector.centerDeg));
  const halfSpan = matchedSector.wraps180
    ? matchedSector.halfWidthDeg
    : (matchedSector.maxDeg - matchedSector.minDeg) / 2;
  const centrality = clamp(1 - distFromCenter / Math.max(halfSpan + hysteresisDeg, 1), 0, 1);
  const straightFactor = clamp((metrics.fingers.index.straightAngle - 140) / 40, 0, 1);
  const lengthFactor = clamp((metrics.indexVectorNorm - cfg.minIndexVectorNorm) / 0.55, 0, 1);
  const heuristicScore = Number(
    clamp(0.58 + centrality * 0.22 + straightFactor * 0.1 + lengthFactor * 0.09, 0.58, 0.99).toFixed(3)
  );

  return {
    gestureId: catalogEntry.key,
    commandCode: selectedCode,
    symbol: catalogEntry.key,
    label: catalogEntry.label,
    heuristicScore,
    blockedByCatalog: null,
    ...baseMetrics
  };
}

function classifyRightHand(metrics, cfg, previousGestureId) {
  const { thumb, index, middle, ring, pinky } = metrics.fingers;
  const pinchThreshold =
    previousGestureId === "LUZ"
      ? cfg.pinchRatioThreshold + cfg.pinchHysteresis
      : cfg.pinchRatioThreshold;

  let candidateCode = null;
  let heuristicScore = 0;

  if (metrics.isThumbUp) {
    candidateCode = COMMAND_CODES.GRUA_SUBIR;
    heuristicScore = clamp(0.65 + (Math.abs(thumb.thumbDy) - 0.35) * 0.7, 0.65, 0.99);
  } else if (metrics.isThumbDown) {
    candidateCode = COMMAND_CODES.GRUA_BAJAR;
    heuristicScore = clamp(0.65 + (Math.abs(thumb.thumbDy) - 0.35) * 0.7, 0.65, 0.99);
  } else if (
    metrics.pinchRatio <= pinchThreshold &&
    (middle.extended || ring.extended) &&
    (ring.extended || pinky.extended)
  ) {
    candidateCode = COMMAND_CODES.LUZ;
    heuristicScore = clamp(0.65 + (pinchThreshold - metrics.pinchRatio) * 0.95, 0.65, 0.99);
  } else if (index.extended && middle.extended && ring.curled && pinky.curled) {
    candidateCode = COMMAND_CODES.SONIDO;
    heuristicScore = clamp(
      0.68 + Math.min(index.straightAngle, middle.straightAngle) / 900,
      0.68,
      0.98
    );
  } else if (index.extended && middle.extended && ring.extended && pinky.curled) {
    candidateCode = COMMAND_CODES.ENCENDER;
    heuristicScore = clamp(
      0.68 + Math.min(index.straightAngle, middle.straightAngle, ring.straightAngle) / 900,
      0.68,
      0.98
    );
  } else if (index.extended && middle.extended && ring.extended && pinky.extended && thumb.curled) {
    candidateCode = COMMAND_CODES.APAGAR;
    heuristicScore = clamp(0.66 + pinky.straightAngle / 900, 0.66, 0.97);
  }

  if (candidateCode == null) {
    return {
      gestureId: "NEUTRAL",
      commandCode: null,
      symbol: "NEUTRAL",
      label: "Mano derecha en reposo",
      heuristicScore: 0.75,
      blockedByCatalog: null
    };
  }

  if (!isCodeAllowed(candidateCode, cfg.allowedCodes)) {
    const entry = KNOWN_CATALOG[candidateCode];
    return {
      gestureId: "NEUTRAL",
      commandCode: null,
      symbol: "NEUTRAL",
      label: "Bloqueado por catálogo activo",
      heuristicScore: 0,
      blockedByCatalog: { code: candidateCode, key: entry?.key ?? String(candidateCode) }
    };
  }

  const entry = KNOWN_CATALOG[candidateCode];
  return {
    gestureId: entry.key,
    commandCode: candidateCode,
    symbol: entry.key,
    label: entry.label,
    heuristicScore: Number(heuristicScore.toFixed(3)),
    blockedByCatalog: null
  };
}

export function classifyFrame({
  hands = [],
  calibration = null,
  config = {},
  previousGestureId = null
} = {}) {
  const cfg = { ...DEFAULT_GESTURE_CONFIG, ...config };

  if (!Array.isArray(hands) || hands.length === 0) {
    return buildResult({
      gestureId: "NO_HANDS",
      symbol: "SIN_MANOS",
      label: "Sin manos detectadas",
      trackingLost: true,
      debugMetrics: { handCount: 0 }
    });
  }

  const extracted = hands
    .map((hand) => extractHandMetrics(hand, cfg))
    .filter(Boolean);

  if (extracted.length === 0) {
    return buildResult({
      gestureId: "NO_HANDS",
      symbol: "SIN_MANOS",
      label: "Manos fuera de escala mínima",
      trackingLost: true,
      debugMetrics: { handCount: 0 }
    });
  }

  // Prioridad máxima: ambos puños cerrados -> PARAR (5) inmediato
  const closedFists = extracted.filter((m) => m.isFist);
  if (extracted.length >= 2 && closedFists.length >= 2) {
    const avgPalm =
      closedFists.reduce((acc, item) => acc + item.palmLength, 0) / closedFists.length;
    return buildResult({
      gestureId: "PARAR",
      commandCode: COMMAND_CODES.PARAR,
      symbol: "PARAR",
      label: KNOWN_CATALOG[COMMAND_CODES.PARAR].label,
      handRole: "BOTH",
      heuristicScore: Number(clamp(0.85 + avgPalm * 0.4, 0.85, 0.99).toFixed(3)),
      immediateStop: true,
      ambiguous: false,
      debugMetrics: {
        handCount: extracted.length,
        hands: extracted
      }
    });
  }

  const leftHands = extracted.filter((m) => m.physicalRole === "LEFT");
  const rightHands = extracted.filter((m) => m.physicalRole === "RIGHT");
  const unknownHands = extracted.filter((m) => m.physicalRole === "UNKNOWN");

  if (leftHands.length > 1 || rightHands.length > 1 || unknownHands.length > 0) {
    return buildResult({
      gestureId: "AMBIGUOUS",
      commandCode: null,
      symbol: "AMBIGUO",
      label: "Lateralidad duplicada o desconocida",
      handRole: "BOTH",
      heuristicScore: 0,
      ambiguous: true,
      debugMetrics: {
        reason: "DUPLICATE_OR_UNKNOWN_HANDEDNESS",
        hands: extracted
      }
    });
  }

  const leftDecision = leftHands[0]
    ? classifyLeftHand(leftHands[0], calibration, cfg, previousGestureId)
    : null;
  const rightDecision = rightHands[0]
    ? classifyRightHand(rightHands[0], cfg, previousGestureId)
    : null;

  const leftActive = leftDecision && leftDecision.commandCode != null;
  const rightActive = rightDecision && rightDecision.commandCode != null;

  if (leftActive && rightActive) {
    return buildResult({
      gestureId: "AMBIGUOUS",
      commandCode: null,
      symbol: "CONFLICTO",
      label: `Conflicto simultáneo (${leftDecision.gestureId} + ${rightDecision.gestureId})`,
      handRole: "BOTH",
      heuristicScore: 0,
      ambiguous: true,
      debugMetrics: {
        conflict: {
          left: leftDecision,
          right: rightDecision
        },
        hands: extracted
      }
    });
  }

  if (rightActive) {
    return buildResult({
      gestureId: rightDecision.gestureId,
      commandCode: rightDecision.commandCode,
      symbol: rightDecision.symbol,
      label: rightDecision.label,
      handRole: "RIGHT",
      heuristicScore: rightDecision.heuristicScore,
      blockedByCatalog: rightDecision.blockedByCatalog ?? null,
      debugMetrics: {
        handednessConfidence: rightHands[0].handednessConfidence,
        right: rightHands[0],
        left: leftHands[0] ?? null,
        hands: extracted
      }
    });
  }

  if (leftActive) {
    return buildResult({
      gestureId: leftDecision.gestureId,
      commandCode: leftDecision.commandCode,
      symbol: leftDecision.symbol,
      label: leftDecision.label,
      handRole: "LEFT",
      heuristicScore: leftDecision.heuristicScore,
      blockedByCatalog: leftDecision.blockedByCatalog ?? null,
      debugMetrics: {
        handednessConfidence: leftHands[0].handednessConfidence,
        tiltX: leftDecision.tiltX,
        tiltY: leftDecision.tiltY,
        indexAngleDeg: leftDecision.indexAngleDeg,
        relAngleDeg: leftDecision.relAngleDeg,
        refAngleDeg: leftDecision.refAngleDeg,
        indexVectorNorm: leftDecision.indexVectorNorm,
        angularDeadzoneDeg: leftDecision.angularDeadzoneDeg,
        angularHysteresisDeg: leftDecision.angularHysteresisDeg,
        left: leftHands[0],
        right: rightHands[0] ?? null,
        hands: extracted
      }
    });
  }

  const blocked = leftDecision?.blockedByCatalog ?? rightDecision?.blockedByCatalog ?? null;
  const neutralScore = Math.max(
    leftDecision?.heuristicScore ?? 0,
    rightDecision?.heuristicScore ?? 0
  );

  return buildResult({
    gestureId: "NEUTRAL",
    commandCode: null,
    symbol: blocked ? "BLOQUEADO_CATALOGO" : "NEUTRAL",
    label: blocked ? `Código ${blocked.code} (${blocked.key}) no habilitado en catálogo` : "Neutral",
    handRole: leftHands[0] && rightHands[0] ? "BOTH" : leftHands[0] ? "LEFT" : "RIGHT",
    heuristicScore: neutralScore,
    blockedByCatalog: blocked,
    debugMetrics: {
      handednessConfidence:
        leftHands[0]?.handednessConfidence ?? rightHands[0]?.handednessConfidence ?? null,
      tiltX: leftDecision?.tiltX ?? 0,
      tiltY: leftDecision?.tiltY ?? 0,
      indexAngleDeg: leftDecision?.indexAngleDeg ?? null,
      relAngleDeg: leftDecision?.relAngleDeg ?? null,
      refAngleDeg: leftDecision?.refAngleDeg ?? null,
      indexVectorNorm: leftDecision?.indexVectorNorm ?? null,
      hands: extracted
    }
  });
}
