/**
 * Módulo de Joystick Circular Intuitivo (Táctil + Mouse)
 */

import { movementController } from "./movementController.js?v=22";
import { uiState } from "./uiState.js?v=22";

export class JoystickComponent {
  constructor(zoneId = "joystick-zone", knobId = "joystick-knob", { onCommand = null, onStop = null } = {}) {
    this.zone = document.getElementById(zoneId);
    this.knob = document.getElementById(knobId);

    this.isDragging = false;
    this.locked = false;
    this.lockReason = "";
    this.activePointerId = null;
    this.currentDirectionKey = null;
    this.deadZoneRadius = 18;

    this.onCommand = typeof onCommand === "function"
      ? onCommand
      : (key) => movementController.executeCommand(key, { fromJoystick: true, force: false });
    this.onStop = typeof onStop === "function"
      ? onStop
      : () => movementController.triggerPriorityStop();

    if (this.zone && this.knob) {
      this._bindEvents();
    }
  }

  lockInput(reason = "Otra fuente de entrada activa") {
    this.locked = true;
    this.lockReason = reason;
    if (this.zone) {
      this.zone.classList.add("is-locked");
      this.zone.setAttribute("aria-disabled", "true");
    }
    this._resetToCenterAndStop(false);
    uiState.setJoystickLabel("Bloqueado · Otra fuente", false);
  }

  unlockInput() {
    this.locked = false;
    this.lockReason = "";
    if (this.zone) {
      this.zone.classList.remove("is-locked");
      this.zone.setAttribute("aria-disabled", "false");
    }
    uiState.setJoystickLabel("Centro · Neutro", false);
  }

  _bindEvents() {
    this.zone.addEventListener("pointerdown", (e) => this._onPointerDown(e));
    window.addEventListener("pointermove", (e) => this._onPointerMove(e));
    window.addEventListener("pointerup", (e) => this._onPointerUpOrCancel(e));
    window.addEventListener("pointercancel", (e) => this._onPointerUpOrCancel(e));

    window.addEventListener("blur", () => {
      if (this.isDragging) {
        this._resetToCenterAndStop();
      }
    });
  }

  _onPointerDown(event) {
    if (this.locked) {
      uiState.showAlert(this.lockReason || "El joystick está bloqueado mientras otra modalidad está activa.");
      return;
    }
    if (movementController.isDemoRunning) {
      uiState.showAlert("Cancela o espera a que termine la DEMO para usar el joystick.");
      return;
    }

    uiState.clearAlert();
    event.preventDefault();
    this.isDragging = true;
    this.activePointerId = event.pointerId;

    if (this.zone.setPointerCapture) {
      try {
        this.zone.setPointerCapture(event.pointerId);
      } catch {
        // Ignorar si no aplica
      }
    }

    this.zone.classList.add("is-active");
    this.knob.classList.add("is-dragging");
    this._processPointerPosition(event.clientX, event.clientY);
  }

  _onPointerMove(event) {
    if (!this.isDragging || event.pointerId !== this.activePointerId) return;
    event.preventDefault();
    this._processPointerPosition(event.clientX, event.clientY);
  }

  _onPointerUpOrCancel(event) {
    if (!this.isDragging || (this.activePointerId !== null && event.pointerId !== this.activePointerId)) {
      return;
    }
    this._resetToCenterAndStop();
  }

  _processPointerPosition(clientX, clientY) {
    const rect = this.zone.getBoundingClientRect();
    const knobRect = this.knob.getBoundingClientRect();
    const centerX = rect.left + rect.width / 2;
    const centerY = rect.top + rect.height / 2;

    const maxRadius = Math.max(28, (rect.width - knobRect.width) / 2 - 4);

    const dx = clientX - centerX;
    const dy = clientY - centerY;
    const distance = Math.hypot(dx, dy);

    const clampedDist = Math.min(distance, maxRadius);
    const angleRad = Math.atan2(dy, dx);

    const knobX = Math.cos(angleRad) * clampedDist;
    const knobY = Math.sin(angleRad) * clampedDist;

    this.knob.style.transform = `translate(${knobX.toFixed(1)}px, ${knobY.toFixed(1)}px)`;

    if (distance < this.deadZoneRadius) {
      if (this.currentDirectionKey !== null) {
        this.currentDirectionKey = null;
        uiState.setJoystickLabel("Centro · Neutro", false);
        this.onStop();
      }
      return;
    }

    const angleDeg = angleRad * (180 / Math.PI);
    const { key, label } = this._mapAngleToCommand(angleDeg);

    if (key && key !== this.currentDirectionKey) {
      this.currentDirectionKey = key;
      uiState.setJoystickLabel(label, true);
      this.onCommand(key);
    }
  }

  _mapAngleToCommand(angleDeg) {
    // Cinemática real de orugas en joystick izquierdo: arriba/abajo=1/2, izquierda/derecha=8/9
    if (angleDeg >= -135 && angleDeg <= -45) {
      return { key: "AVANZAR", label: "↑ Avanzar" };
    }
    if (angleDeg >= 45 && angleDeg <= 135) {
      return { key: "RETROCEDER", label: "↓ Retroceder" };
    }
    if (angleDeg > -45 && angleDeg < 45) {
      return { key: "DIAG_DER", label: "↷ Orugas Der." };
    }
    return { key: "DIAG_IZQ", label: "↶ Orugas Izq." };
  }

  _resetToCenterAndStop(emitStop = true) {
    this.isDragging = false;
    this.activePointerId = null;
    this.zone?.classList.remove("is-active");
    this.knob?.classList.remove("is-dragging");
    if (this.knob) {
      this.knob.style.transform = "translate(0px, 0px)";
    }

    const hadActiveMovement = this.currentDirectionKey !== null;
    this.currentDirectionKey = null;
    uiState.setJoystickLabel(this.locked ? "Bloqueado · Otra fuente" : "Centro · Neutro", false);

    if (hadActiveMovement && emitStop) {
      this.onStop();
    }
  }
}
