/**
 * Script del Validador Independiente (twin-validator.html).
 * Permite verificar visual, dimensional y cinemáticamente el Gemelo Digital 3D en Fase 1.
 */

import { COMMAND_CODES, TWIN_DIMENSIONS } from "./twin-kinematics.js";
import { ExcavatorTwinViewer } from "./twin-model.js";

const COMMAND_NAMES = {
  1: "AVANZAR",
  2: "RETROCEDER",
  3: "GIRAR_IZQUIERDA",
  4: "GIRAR_DERECHA",
  5: "PARAR",
  6: "GRUA_SUBIR",
  7: "GRUA_BAJAR",
  8: "DIAG_IZQ",
  9: "DIAG_DER",
  11: "SONIDO",
  12: "ENCENDER",
  13: "APAGAR",
  14: "LUZ"
};

function fmtErr(actual, target) {
  const err = ((actual - target) / target) * 100;
  const sign = err >= 0 ? "+" : "";
  return `Error: ${sign}${err.toFixed(2)}%`;
}

document.addEventListener("DOMContentLoaded", () => {
  const viewportEl = document.getElementById("twin-viewport");
  const badgeFps = document.getElementById("badge-fps");
  const badgePower = document.getElementById("badge-power");
  const badgeLight = document.getElementById("badge-light");
  const badgeSound = document.getElementById("badge-sound");
  const badgeMotion = document.getElementById("badge-motion");
  const cmdFeedback = document.getElementById("cmd-feedback");

  const dimLength = document.getElementById("dim-length");
  const errLength = document.getElementById("err-length");
  const dimWidth = document.getElementById("dim-width");
  const errWidth = document.getElementById("err-width");
  const dimHeight = document.getElementById("dim-height");
  const errHeight = document.getElementById("err-height");
  const dimMinY = document.getElementById("dim-miny");
  const posChassis = document.getElementById("pos-chassis");
  const clearanceBadge = document.getElementById("clearance-badge");

  const sliderCoupled = document.getElementById("slider-coupled");
  const outCoupled = document.getElementById("out-coupled");
  const sliderTurret = document.getElementById("slider-turret");
  const outTurret = document.getElementById("out-turret");
  const sliderBoom = document.getElementById("slider-boom");
  const outBoom = document.getElementById("out-boom");
  const sliderStick = document.getElementById("slider-stick");
  const outStick = document.getElementById("out-stick");
  const sliderBucket = document.getElementById("slider-bucket");
  const outBucket = document.getElementById("out-bucket");

  let isDraggingSlider = false;

  function renderTelemetry(t) {
    badgeFps.textContent = `${t.fps} FPS`;
    badgePower.textContent = t.powered ? "ENCENDIDA (12)" : "APAGADA (13)";
    badgePower.className = `badge ${t.powered ? "text-bg-success" : "text-bg-danger"}`;

    const lightActive = t.powered && t.lightsOn;
    badgeLight.textContent = lightActive ? "LUZ ON (14)" : "LUZ OFF";
    badgeLight.className = `badge ${lightActive ? "text-bg-warning text-dark" : "text-bg-secondary"}`;

    const soundActive = t.powered && t.soundEnabled;
    badgeSound.textContent = soundActive ? "SONIDO ON (11)" : "SONIDO MUTE";
    badgeSound.className = `badge ${soundActive ? "text-bg-info text-dark" : "text-bg-secondary"}`;

    const motCode = t.activeMotionCode;
    badgeMotion.textContent = `${COMMAND_NAMES[motCode] || motCode} (${motCode})`;
    badgeMotion.className = `badge ${motCode === 5 ? "text-bg-secondary" : "text-bg-primary"}`;

    if (t.envelope) {
      dimLength.textContent = `${t.envelope.lengthZ.toFixed(4)} m`;
      errLength.textContent = fmtErr(t.envelope.lengthZ, TWIN_DIMENSIONS.ENVELOPE_LENGTH);
      dimWidth.textContent = `${t.envelope.widthX.toFixed(4)} m`;
      errWidth.textContent = fmtErr(t.envelope.widthX, TWIN_DIMENSIONS.ENVELOPE_WIDTH);
      dimHeight.textContent = `${t.envelope.heightY.toFixed(4)} m`;
      errHeight.textContent = fmtErr(t.envelope.heightY, TWIN_DIMENSIONS.ENVELOPE_HEIGHT);
      dimMinY.textContent = `${t.envelope.minY.toFixed(4)} m`;
      posChassis.textContent = `X=${t.chassisX.toFixed(3)} Z=${t.chassisZ.toFixed(3)} Yaw=${t.chassisYawDeg.toFixed(1)}°`;

      const okClearance = t.envelope.minY >= 0;
      clearanceBadge.textContent = okClearance ? "Despeje suelo OK (y >= 0.0000 m)" : "Colisión con suelo";
      clearanceBadge.className = `badge ${okClearance ? "text-bg-success" : "text-bg-danger"}`;
    }

    if (!isDraggingSlider) {
      sliderCoupled.value = String(Math.round(t.armLift * 100));
      outCoupled.textContent = `${Math.round(t.armLift * 100)} %`;
      sliderTurret.value = String(Math.round(t.turretDeg));
      outTurret.textContent = `${t.turretDeg.toFixed(1)}°`;
      sliderBoom.value = String(Math.round(t.boomDeg));
      outBoom.textContent = `${t.boomDeg.toFixed(1)}°`;
      sliderStick.value = String(Math.round(t.stickDeg));
      outStick.textContent = `${t.stickDeg.toFixed(1)}°`;
      sliderBucket.value = String(Math.round(t.bucketDeg));
      outBucket.textContent = `${t.bucketDeg.toFixed(1)}°`;
    }
  }

  const viewer = new ExcavatorTwinViewer(viewportEl, {
    onTelemetry: renderTelemetry,
    enableAudio: true
  });
  const initialTel = viewer.mount();
  renderTelemetry(initialTel);
  viewer.start();

  function sendCode(code) {
    const res = viewer.applyCommand(code, { userInteraction: true });
    if (!res.ok) {
      cmdFeedback.textContent = res.reason || `Código ${code} rechazado.`;
      cmdFeedback.className = "small text-warning mb-2";
    } else {
      cmdFeedback.textContent = `Comando aplicado: ${COMMAND_NAMES[code]} (${code})`;
      cmdFeedback.className = "small text-info mb-2";
    }
  }

  // Botones mantenidos (continuos)
  document.querySelectorAll("[data-hold-code]").forEach((btn) => {
    const code = Number(btn.dataset.holdCode);
    const startHold = (ev) => {
      ev.preventDefault();
      btn.classList.add("is-active");
      sendCode(code);
    };
    const endHold = () => {
      if (btn.classList.contains("is-active")) {
        btn.classList.remove("is-active");
        sendCode(COMMAND_CODES.PARAR);
      }
    };
    btn.addEventListener("pointerdown", startHold);
    btn.addEventListener("pointerup", endHold);
    btn.addEventListener("pointercancel", endHold);
    btn.addEventListener("pointerleave", endHold);
  });

  // Botones discretos (11, 12, 13, 14)
  document.querySelectorAll("[data-click-code]").forEach((btn) => {
    btn.addEventListener("click", () => {
      sendCode(Number(btn.dataset.clickCode));
    });
  });

  // STOP prioritario
  document.getElementById("btn-stop-priority")?.addEventListener("click", () => {
    document.querySelectorAll("[data-hold-code].is-active").forEach((b) => b.classList.remove("is-active"));
    sendCode(COMMAND_CODES.PARAR);
  });

  window.addEventListener("keydown", (ev) => {
    if (ev.code === "Space" || ev.code === "Escape") {
      const tag = (ev.target?.tagName || "").toUpperCase();
      if (tag === "INPUT" && ev.target.type !== "range") return;
      ev.preventDefault();
      document.querySelectorAll("[data-hold-code].is-active").forEach((b) => b.classList.remove("is-active"));
      sendCode(COMMAND_CODES.PARAR);
    }
  });

  // Vistas rápidas de cámara
  document.querySelectorAll("[data-cam-preset]").forEach((btn) => {
    btn.addEventListener("click", () => viewer.setCameraPreset(btn.dataset.camPreset));
  });

  // Debug y reset
  document.getElementById("chk-axes")?.addEventListener("change", (e) => {
    viewer.setDebugOptions({ axes: e.target.checked });
  });
  document.getElementById("chk-pivots")?.addEventListener("change", (e) => {
    viewer.setDebugOptions({ pivots: e.target.checked });
  });
  document.getElementById("chk-wireframe")?.addEventListener("change", (e) => {
    viewer.setDebugOptions({ wireframe: e.target.checked });
  });
  document.getElementById("btn-reset-pose")?.addEventListener("click", () => {
    viewer.resetPose();
    cmdFeedback.textContent = "Pose inicial restaurada.";
    cmdFeedback.className = "small text-secondary mb-2";
  });

  // Sliders cinemáticos
  const bindSlider = (el, onInput) => {
    el.addEventListener("pointerdown", () => { isDraggingSlider = true; });
    el.addEventListener("pointerup", () => { isDraggingSlider = false; });
    el.addEventListener("change", () => { isDraggingSlider = false; });
    el.addEventListener("input", () => onInput(Number(el.value)));
  };

  bindSlider(sliderCoupled, (pct) => {
    outCoupled.textContent = `${pct} %`;
    viewer.setCoupledArmLift(pct / 100);
  });
  bindSlider(sliderTurret, (deg) => {
    outTurret.textContent = `${deg.toFixed(1)}°`;
    viewer.setJointAngles({ turretDeg: deg });
  });
  bindSlider(sliderBoom, (deg) => {
    outBoom.textContent = `${deg.toFixed(1)}°`;
    viewer.setJointAngles({ boomDeg: deg });
  });
  bindSlider(sliderStick, (deg) => {
    outStick.textContent = `${deg.toFixed(1)}°`;
    viewer.setJointAngles({ stickDeg: deg });
  });
  bindSlider(sliderBucket, (deg) => {
    outBucket.textContent = `${deg.toFixed(1)}°`;
    viewer.setJointAngles({ bucketDeg: deg });
  });

  window.addEventListener("beforeunload", () => viewer.dispose());
});
