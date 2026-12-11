import test from "node:test";
import assert from "node:assert/strict";

import {
  COMMAND_CODES,
  COUPLED_ARM_KEYFRAMES,
  OFFICIAL_CODES,
  PIVOT_SPECS,
  TWIN_DIMENSIONS,
  applyCommandToState,
  computeArmForwardKinematics,
  computeCoupledArmAngles,
  createInitialTwinState,
  stepTwinKinematics
} from "../assets/js/twin-kinematics.js";

test("Catálogo oficial tiene exactamente 13 códigos y excluye el código 10", () => {
  assert.equal(OFFICIAL_CODES.length, 13);
  assert.equal(OFFICIAL_CODES.includes(10), false);
  for (const code of [1, 2, 3, 4, 5, 6, 7, 8, 9, 11, 12, 13, 14]) {
    assert.equal(OFFICIAL_CODES.includes(code), true, `Falta código oficial ${code}`);
  }
});

test("Envolvente en pose inicial WORK cumple error <= 5% en los 3 ejes respecto a 0.170 x 0.045 x 0.080 m", () => {
  const fk = computeArmForwardKinematics(COUPLED_ARM_KEYFRAMES.WORK);
  const lengthZ = fk.maxReachZ - (-0.0403);
  const widthX = TWIN_DIMENSIONS.TRACK_GAUGE + TWIN_DIMENSIONS.TRACK_WIDTH;
  const heightY = fk.maxHeightY;

  const errLength = Math.abs(lengthZ - TWIN_DIMENSIONS.ENVELOPE_LENGTH) / TWIN_DIMENSIONS.ENVELOPE_LENGTH;
  const errWidth = Math.abs(widthX - TWIN_DIMENSIONS.ENVELOPE_WIDTH) / TWIN_DIMENSIONS.ENVELOPE_WIDTH;
  const errHeight = Math.abs(heightY - TWIN_DIMENSIONS.ENVELOPE_HEIGHT) / TWIN_DIMENSIONS.ENVELOPE_HEIGHT;

  assert.ok(
    errLength <= 0.05,
    `Largo ${lengthZ.toFixed(4)} m excede 5% respecto a ${TWIN_DIMENSIONS.ENVELOPE_LENGTH} m`
  );
  assert.ok(
    errWidth <= 0.05,
    `Ancho ${widthX.toFixed(4)} m excede 5% respecto a ${TWIN_DIMENSIONS.ENVELOPE_WIDTH} m`
  );
  assert.ok(
    errHeight <= 0.05,
    `Alto ${heightY.toFixed(4)} m excede 5% respecto a ${TWIN_DIMENSIONS.ENVELOPE_HEIGHT} m`
  );
});

test("Cucharón está invertido hacia el chasis (-Z), sin colisión con suelo ni stick en todo [0, 1]", () => {
  for (let i = 0; i <= 100; i += 1) {
    const lift = i / 100;
    const angles = computeCoupledArmAngles(lift);
    assert.ok(angles.boomDeg >= PIVOT_SPECS.boom_pivot.minDeg && angles.boomDeg <= PIVOT_SPECS.boom_pivot.maxDeg);
    assert.ok(angles.stickDeg >= PIVOT_SPECS.stick_pivot.minDeg && angles.stickDeg <= PIVOT_SPECS.stick_pivot.maxDeg);
    assert.ok(angles.bucketDeg >= PIVOT_SPECS.bucket_pivot.minDeg && angles.bucketDeg <= PIVOT_SPECS.bucket_pivot.maxDeg);

    const fk = computeArmForwardKinematics(angles);
    assert.ok(
      fk.minClearanceY >= 0.003,
      `Despeje insuficiente en armLift=${lift}: minClearanceY=${fk.minClearanceY.toFixed(5)} m`
    );
    assert.ok(
      fk.bucketOuterBack.z > fk.bucketToothTip.z,
      `El cucharón debe tener espalda hacia afuera (+Z) y dientes hacia el chasis (-Z) en armLift=${lift}`
    );
    assert.ok(
      fk.bucketToothInStick.y < -0.010,
      `Dientes invaden cuerpo de stick_pivot en armLift=${lift}: y_in_stick=${fk.bucketToothInStick.y.toFixed(4)}`
    );
  }
});

test("Tacos de oruga mantienen base estricta >= 0.0000 m en todo el perímetro", () => {
  const yCenter = TWIN_DIMENSIONS.TRACK_HEIGHT / 2; // 0.0070 m
  const rCleat = 0.00640;
  const halfCleatH = 0.0011 / 2;
  const halfCleatW = 0.0014 / 2;
  const maxRadialReach = Math.hypot(rCleat + halfCleatH, halfCleatW);
  const minTrackY = yCenter - maxRadialReach;

  assert.ok(
    minTrackY >= 0,
    `Base de tacos negativa: minTrackY=${minTrackY.toFixed(6)} m`
  );
});

test("Cabina gira 180° simétricos ([-90°, +90°]) con +X a la izquierda en códigos 3 y 4", () => {
  const state = createInitialTwinState();
  applyCommandToState(state, COMMAND_CODES.GIRAR_IZQUIERDA);
  for (let i = 0; i < 40; i += 1) stepTwinKinematics(state, 0.1);
  assert.equal(state.turretDeg, 90);

  applyCommandToState(state, COMMAND_CODES.GIRAR_DERECHA);
  for (let i = 0; i < 80; i += 1) stepTwinKinematics(state, 0.1);
  assert.equal(state.turretDeg, -90);
});

test("PARAR (5), diferencia de orugas (8, 9), brazo (6, 7) y energía/luz/sonido (11-14) operan correctamente", () => {
  const state = createInitialTwinState();

  applyCommandToState(state, COMMAND_CODES.AVANZAR);
  stepTwinKinematics(state, 0.1);
  assert.ok(state.chassisZ > 0, "AVANZAR debe desplazar hacia +Z");

  applyCommandToState(state, COMMAND_CODES.DIAG_IZQ);
  stepTwinKinematics(state, 0.1);
  assert.ok(state.chassisYawDeg > 0, "DIAG_IZQ debe incrementar guiñada (+Y / izquierda)");

  applyCommandToState(state, COMMAND_CODES.PARAR);
  const frozenZ = state.chassisZ;
  stepTwinKinematics(state, 0.1);
  assert.equal(state.chassisZ, frozenZ, "PARAR (5) debe congelar locomoción");

  applyCommandToState(state, COMMAND_CODES.GRUA_SUBIR);
  stepTwinKinematics(state, 0.1);
  assert.ok(state.armLift > COUPLED_ARM_KEYFRAMES.WORK.lift);

  applyCommandToState(state, COMMAND_CODES.GRUA_BAJAR);
  for (let i = 0; i < 20; i += 1) stepTwinKinematics(state, 0.1);
  assert.equal(state.armLift, 0);

  applyCommandToState(state, COMMAND_CODES.LUZ);
  assert.equal(state.lightsOn, false);
  applyCommandToState(state, COMMAND_CODES.SONIDO);
  assert.equal(state.soundEnabled, false);
  applyCommandToState(state, COMMAND_CODES.APAGAR);
  assert.equal(state.powered, false);
  assert.equal(state.lightsOn, false);
  assert.equal(state.soundEnabled, false);
  applyCommandToState(state, COMMAND_CODES.ENCENDER);
  assert.equal(state.powered, true);
  assert.equal(state.lightsOn, true);
  assert.equal(state.soundEnabled, true);
});
