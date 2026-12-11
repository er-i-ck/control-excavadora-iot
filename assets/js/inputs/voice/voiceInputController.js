/**
 * Controlador de entrada por Voz con IA (voiceInputController.js, portado de 5.3).
 * - Valida estrictamente propuestas JSON (silencio, negación, ambigüedad, multi-orden, SQL, código 10).
 * - Exige confirmación humana explícita antes de despachar cualquier movimiento.
 * - Aplica TTL de 15 s, pulsos acotados 500-1000 ms -> PARAR (5), y aborta/libera micrófono ante STOP.
 */

import { CONFIG, resolveVoiceServiceUrl } from "../../config.js?v=22";
import { INPUT_SOURCES } from "../controlArbitrator.js?v=22";
import { AudioManager } from "./audio-manager.js?v=22";
import { AiClient } from "./ai-client.js?v=22";

export const STOP_COMMAND_CODE = 5;
export const MIN_PULSE_DURATION_MS = 500;
export const MAX_PULSE_DURATION_MS = 1000;
export const PROPOSAL_TTL_MS = 15_000;

export const VOICE_STATES = Object.freeze({
  DESARMADO: "DESARMADO",
  GRABANDO: "GRABANDO",
  INTERPRETANDO: "INTERPRETANDO",
  PROPUESTA: "PROPUESTA",
  CONFIRMADO: "CONFIRMADO",
  ERROR: "ERROR"
});

export const OFFICIAL_COMMAND_CATALOG = Object.freeze({
  1: Object.freeze({ nombre: "AVANZAR", descripcion: "mover hacia adelante", temporal: true }),
  2: Object.freeze({ nombre: "RETROCEDER", descripcion: "mover hacia atrás / reversa", temporal: true }),
  3: Object.freeze({ nombre: "GIRAR_IZQUIERDA", descripcion: "girar cabina a la izquierda", temporal: true }),
  4: Object.freeze({ nombre: "GIRAR_DERECHA", descripcion: "girar cabina a la derecha", temporal: true }),
  5: Object.freeze({ nombre: "PARAR", descripcion: "detener todo", temporal: false }),
  6: Object.freeze({ nombre: "GRUA_SUBIR", descripcion: "subir brazo / levantar pala", temporal: true }),
  7: Object.freeze({ nombre: "GRUA_BAJAR", descripcion: "bajar brazo / descender pala", temporal: true }),
  8: Object.freeze({ nombre: "DIAG_IZQ", descripcion: "giro diferencial izquierda", temporal: true }),
  9: Object.freeze({ nombre: "DIAG_DER", descripcion: "giro diferencial derecha", temporal: true }),
  11: Object.freeze({ nombre: "SONIDO", descripcion: "activar/silenciar sonido", temporal: false }),
  12: Object.freeze({ nombre: "ENCENDER", descripcion: "encender vehículo RC", temporal: false }),
  13: Object.freeze({ nombre: "APAGAR", descripcion: "apagar vehículo RC", temporal: false }),
  14: Object.freeze({ nombre: "LUZ", descripcion: "encender o apagar luz LED", temporal: false })
});

export const TEMPORAL_MOVEMENT_CODES = new Set([1, 2, 3, 4, 6, 7, 8, 9]);
export const DISCRETE_COMMAND_CODES = new Set([11, 12, 13, 14]);

const SILENCE_MARKERS = new Set([
  "",
  "...",
  "..",
  ".",
  "-",
  "[silencio]",
  "(silencio)",
  "silencio",
  "[ruido]",
  "(ruido)",
  "ruido",
  "[inaudible]",
  "(inaudible)"
]);

const SQL_PATH_CODE_REGEX =
  /(\b(select|insert|update|delete|drop|alter|union|exec|execute)\b|--|\/\*|\*\/|;\s*drop|;\s*select|\.\.\/|\/etc\/|c:\\|https?:\/\/|<script|eval\(|os\.system)/i;

const NEGATION_REGEX =
  /(\b(no|nunca|jam[aá]s|tampoco|evita|prohibido|don't|dont|do\s+not|never)\b|deja\s+de|sin\s+mover)/i;

const AMBIGUOUS_PHRASES = [
  "muévete",
  "muevete",
  "moverse",
  "haz algo",
  "has algo",
  "hacer algo",
  "trabaja",
  "actúa",
  "actua",
  "comienza",
  "opera"
];

const MULTI_ORDER_CONNECTOR_REGEX =
  /\b(y\s+luego|y\s+despu[eé]s|despu[eé]s|luego|tambi[eé]n|adem[aá]s|entonces)\b/i;

const ACTION_GROUPS = [
  ["avanzar", /\b(avanza|avanzar|adelante|frente)\b/i],
  ["retroceder", /\b(retrocede|retroceder|atr[aá]s|reversa)\b/i],
  ["girar_cabina", /\b(gira|girar|rota|rotar|vuelta)\b/i],
  [
    "parar",
    /\b(para(?!\s+(?:adelante|atr[aá]s|arriba|abajo|(?:la\s+)?(?:izquierda|derecha)))|parar|det[eé]n|detener|detente|alto|stop)\b/i
  ],
  ["subir", /\b(sube|subir|levanta|levantar|arriba|eleva|elevar)\b/i],
  ["bajar", /\b(baja|bajar|desciende|descender|abajo)\b/i],
  ["diagonal", /\b(diagonal|diagonales|de\s+lado|lateral|lateralmente)\b/i],
  ["sonido", /\b(sonido|bocina|claxon|pito|silencia|silenciar)\b/i],
  ["encender", /\b(enciende|encender|prende|prender)\b/i],
  ["apagar", /\b(apaga|apagar)\b/i],
  ["luz", /\b(luz|luces|led|faro|faros)\b/i]
];

const POWER_TARGET_REGEX = /\b(veh[ií]culo|control|excavadora|gr[uú]a|carro|equipo|rc|sistema)\b/i;
const CLAUSE_CONJUNCTION_REGEX = /(\b(?:y|e)\b|,|;)/i;

function hasMultipleOrders(text) {
  if (MULTI_ORDER_CONNECTOR_REGEX.test(text)) return true;
  if (/\bizquierda\b/i.test(text) && /\bderecha\b/i.test(text)) return true;
  if (/\b(adelante|avanza|avanzar|frente)\b/i.test(text) && /\b(atr[aá]s|retrocede|retroceder|reversa)\b/i.test(text)) {
    return true;
  }
  if (/\b(sube|subir|arriba|levanta|levantar|eleva|elevar)\b/i.test(text) && /\b(baja|bajar|abajo|desciende|descender)\b/i.test(text)) {
    return true;
  }
  const matched = new Set();
  for (const [name, regex] of ACTION_GROUPS) {
    if (regex.test(text)) matched.add(name);
  }
  if (matched.has("encender") && matched.has("apagar")) return true;
  if (
    (matched.has("encender") || matched.has("apagar")) &&
    (matched.has("luz") || matched.has("sonido"))
  ) {
    const dual = POWER_TARGET_REGEX.test(text) && CLAUSE_CONJUNCTION_REGEX.test(text);
    if (!dual) {
      matched.delete("encender");
      matched.delete("apagar");
    }
  }
  return matched.size >= 2;
}

export function validateProposalClient(rawProposal, allowedCodes) {
  const reject = (motivoRechazo, transcripcion = "") => ({
    valido: false,
    transcripcion,
    codigo: null,
    codigoNumerico: null,
    nombreComando: null,
    duracionMs: 0,
    motivoRechazo
  });

  if (!rawProposal || typeof rawProposal !== "object" || Array.isArray(rawProposal)) {
    return reject("La propuesta recibida no es un objeto JSON.");
  }

  const { valido, transcripcion, codigo, duracion_ms: duracionRaw } = rawProposal;
  if (typeof valido !== "boolean") return reject("Campo 'valido' inválido en propuesta JSON.");
  if (typeof transcripcion !== "string") return reject("Campo 'transcripcion' inválido en propuesta JSON.");
  const cleanTranscript = transcripcion.trim();

  if (typeof duracionRaw !== "number" || !Number.isInteger(duracionRaw)) {
    return reject("Campo 'duracion_ms' debe ser un entero.", cleanTranscript);
  }

  if (SQL_PATH_CODE_REGEX.test(cleanTranscript)) {
    return reject("Entrada rechazada por contener patrones de SQL, rutas o código.", cleanTranscript);
  }

  if (!valido) {
    const serverReason =
      typeof rawProposal.motivo_rechazo === "string" && rawProposal.motivo_rechazo.trim()
        ? rawProposal.motivo_rechazo.trim()
        : "La IA determinó que la frase no representa una única orden válida.";
    return reject(serverReason, cleanTranscript);
  }

  if (
    SILENCE_MARKERS.has(cleanTranscript.toLowerCase()) ||
    !/[a-zA-ZáéíóúÁÉÍÓÚñÑ0-9]/.test(cleanTranscript)
  ) {
    return reject("Transcripción vacía o silencio detectado.", cleanTranscript);
  }

  if (NEGATION_REGEX.test(cleanTranscript)) {
    return reject("Orden rechazada por contener una negación.", cleanTranscript);
  }

  const normalizedPhrase = cleanTranscript.replace(/[¡!¿?.,;:]+/g, " ").trim().toLowerCase();
  const actionMatches = ACTION_GROUPS.reduce(
    (acc, [, regex]) => acc + (regex.test(normalizedPhrase) ? 1 : 0),
    0
  );
  if (
    AMBIGUOUS_PHRASES.includes(normalizedPhrase) ||
    (actionMatches === 0 && AMBIGUOUS_PHRASES.some((phrase) => normalizedPhrase.includes(phrase)))
  ) {
    return reject("Orden rechazada por ambigüedad.", cleanTranscript);
  }

  if (hasMultipleOrders(cleanTranscript)) {
    return reject("Orden rechazada por contener múltiples acciones.", cleanTranscript);
  }

  if (typeof codigo !== "string" || !/^\d+$/.test(codigo.trim())) {
    return reject("Propuesta contradictoria: 'valido=true' sin código válido.", cleanTranscript);
  }

  const codeInt = Number.parseInt(codigo.trim(), 10);
  const catalogEntry = OFFICIAL_COMMAND_CATALOG[codeInt];
  if (!catalogEntry) {
    return reject(`Código desconocido (${codeInt}).`, cleanTranscript);
  }

  const allowedSet = new Set(Array.from(allowedCodes || [], (c) => Number(c)));
  if (!allowedSet.has(codeInt)) {
    return reject(`El código ${codeInt} no está autorizado para este vehículo.`, cleanTranscript);
  }

  if (duracionRaw < 0) return reject("Duración negativa rechazada.", cleanTranscript);

  let finalDuration = 0;
  if (codeInt === STOP_COMMAND_CODE) {
    if (duracionRaw !== 0) return reject("PARAR (5) requiere duracion_ms igual a 0.", cleanTranscript);
    finalDuration = 0;
  } else if (TEMPORAL_MOVEMENT_CODES.has(codeInt)) {
    if (duracionRaw < MIN_PULSE_DURATION_MS || duracionRaw > MAX_PULSE_DURATION_MS) {
      return reject(
        `Duración fuera de rango (${duracionRaw} ms); permitido ${MIN_PULSE_DURATION_MS}-${MAX_PULSE_DURATION_MS} ms.`,
        cleanTranscript
      );
    }
    finalDuration = duracionRaw;
  } else if (DISCRETE_COMMAND_CODES.has(codeInt)) {
    if (duracionRaw !== 0 && (duracionRaw < MIN_PULSE_DURATION_MS || duracionRaw > MAX_PULSE_DURATION_MS)) {
      return reject(`Duración inválida para comando discreto (${duracionRaw} ms).`, cleanTranscript);
    }
    finalDuration = 0;
  } else {
    return reject(`Tipo de comando no soportado (${codeInt}).`, cleanTranscript);
  }

  return {
    valido: true,
    transcripcion: cleanTranscript,
    codigo: String(codeInt),
    codigoNumerico: codeInt,
    nombreComando: catalogEntry.nombre,
    duracionMs: finalDuration,
    motivoRechazo: null
  };
}

export class VoiceInputController {
  constructor({ arbitrator, sessionStore = null, onStatusUpdate = null } = {}) {
    this.arbitrator = arbitrator;
    this.sessionStore = sessionStore;
    this.onStatusUpdate = typeof onStatusUpdate === "function" ? onStatusUpdate : null;

    this.aiClient = new AiClient(resolveVoiceServiceUrl());
    this.provider = "gemini";
    this.state = VOICE_STATES.DESARMADO;
    this.habilitado = false;
    this.epoch = 0;
    this.activeProposal = null;
    this.lastError = null;
    this.serviceHealth = null;
    this.timerDisplay = "0.0 / 8.0 s";
    this._pulseTimerId = null;
    this._expiryTimerId = null;
    this.waveCanvas = null;

    this.audioManager = new AudioManager({
      onWaveformFrame: (samples) => this._drawWaveform(samples),
      onTimerTick: (elapsedMs, maxMs) => {
        this.timerDisplay = `${(elapsedMs / 1000).toFixed(1)} / ${(maxMs / 1000).toFixed(1)} s`;
        this._emitStatus();
      },
      onAutoStop: (_reason, stopPromise) => this._handleAudioResultPromise(stopPromise),
      onError: (msg) => {
        this.lastError = msg;
        this.state = VOICE_STATES.ERROR;
        this._emitStatus();
      }
    });
  }

  bindWaveformCanvas(canvasEl) {
    this.waveCanvas = canvasEl;
  }

  setProvider(provider) {
    const clean = String(provider || "").trim().toLowerCase();
    this.provider = clean === "groq" ? "groq" : "gemini";
    this._emitStatus();
  }

  setHabilitado(enabled) {
    const next = Boolean(enabled);
    this.habilitado = next;
    if (!next) {
      this._invalidateEpoch();
      this.audioManager.cancelRecording().catch(() => {});
      this.aiClient.abortPending();
      this.state = VOICE_STATES.DESARMADO;
      this.lastError = null;
    } else if (this.state === VOICE_STATES.ERROR) {
      this.state = VOICE_STATES.DESARMADO;
      this.lastError = null;
    }
    this._emitStatus();
    return this.getSnapshot();
  }

  async checkServiceHealth() {
    this.aiClient.setBaseUrl(resolveVoiceServiceUrl());
    try {
      const payload = await this.aiClient.getHealth();
      this.serviceHealth = { ok: true, payload };
    } catch (err) {
      this.serviceHealth = { ok: false, error: err.message };
    }
    this._emitStatus();
    return this.serviceHealth;
  }

  async startRecording() {
    if (!this.arbitrator.isSourceActive(INPUT_SOURCES.VOZ)) {
      await this.arbitrator.setActiveSource(INPUT_SOURCES.VOZ, { reason: "INICIO_VOZ" });
    }
    if (!this.habilitado) {
      this.lastError = "Activa 'Habilitar Voz IA' antes de grabar.";
      this._emitStatus();
      return { ok: false, reason: this.lastError };
    }
    this._invalidateEpoch();
    this.lastError = null;
    this.state = VOICE_STATES.GRABANDO;
    this._emitStatus();

    try {
      await this.audioManager.startRecording();
      return { ok: true, epoch: this.epoch };
    } catch (err) {
      this.state = VOICE_STATES.ERROR;
      this.lastError = err.message;
      this._emitStatus();
      return { ok: false, reason: err.message };
    }
  }

  async stopRecordingAndInterpret() {
    if (!this.audioManager.isRecording) return null;
    const stopPromise = this.audioManager.stopRecording();
    return this._handleAudioResultPromise(stopPromise);
  }

  async _handleAudioResultPromise(stopPromise) {
    const captureEpoch = this.epoch;
    let res;
    try {
      res = await stopPromise;
    } catch (err) {
      this.state = VOICE_STATES.ERROR;
      this.lastError = err.message;
      this._emitStatus();
      return null;
    }

    if (res?.cancelled || !res?.blob || captureEpoch !== this.epoch || !this.habilitado) {
      this.state = VOICE_STATES.DESARMADO;
      this._emitStatus();
      return null;
    }

    return this._runInterpretation({
      epoch: captureEpoch,
      runCall: (token, vehicleId) =>
        this.aiClient.interpretAudio({
          provider: this.provider,
          vehicleId,
          audioBlob: res.blob,
          durationMs: res.durationMs,
          token
        })
    });
  }

  async interpretTextTest(texto) {
    if (!this.arbitrator.isSourceActive(INPUT_SOURCES.VOZ)) {
      await this.arbitrator.setActiveSource(INPUT_SOURCES.VOZ, { reason: "TEXTO_VOZ_IA" });
    }
    if (!this.habilitado) {
      this.lastError = "Habilita el control por Voz IA antes de interpretar.";
      this._emitStatus();
      return null;
    }
    const clean = String(texto || "").trim();
    if (!clean) {
      this.lastError = "Escribe una frase de prueba antes de enviar.";
      this._emitStatus();
      return null;
    }
    this._invalidateEpoch();
    return this._runInterpretation({
      epoch: this.epoch,
      runCall: (token, vehicleId) =>
        this.aiClient.interpretText({
          provider: this.provider,
          vehicleId,
          textoPrueba: clean,
          token
        })
    });
  }

  async _runInterpretation({ epoch, runCall }) {
    const token = this.sessionStore?.getToken?.();
    const vehicleId = this.sessionStore?.getActiveVehicleId?.() || CONFIG.VEHICULO_ID;
    if (!token) {
      this.state = VOICE_STATES.ERROR;
      this.lastError =
        "El servicio /voice/interpret requiere sesión autenticada (token Bearer). Inicia sesión en Administración o modo Invitado.";
      this._emitStatus();
      return null;
    }

    this.aiClient.setBaseUrl(resolveVoiceServiceUrl());
    this.state = VOICE_STATES.INTERPRETANDO;
    this.lastError = null;
    this._emitStatus();

    try {
      const { proposal, clientLatencyMs } = await runCall(token, vehicleId);
      if (epoch !== this.epoch || !this.habilitado) {
        return null;
      }
      return this._receiveProposal(proposal, epoch, clientLatencyMs);
    } catch (err) {
      if (epoch === this.epoch) {
        this.state = VOICE_STATES.ERROR;
        this.lastError = err.message;
        this._emitStatus();
      }
      return null;
    }
  }

  _getAllowedCodes() {
    if (this.arbitrator.twinSync.isRealMode() && this.sessionStore?.getAllowedCommandCodes) {
      return this.sessionStore.getAllowedCommandCodes();
    }
    return CONFIG.VALID_COMMAND_CODES;
  }

  _receiveProposal(rawProposal, requestEpoch, clientLatencyMs = 0) {
    if (requestEpoch !== this.epoch || !this.habilitado) {
      return { accepted: false, stale: true };
    }

    const validated = validateProposalClient(rawProposal, this._getAllowedCodes());
    if (!validated.valido) {
      this.activeProposal = null;
      this.state = VOICE_STATES.ERROR;
      this.lastError = validated.motivoRechazo;
      this._emitStatus();
      return { accepted: false, validation: validated };
    }

    const createdAt = Date.now();
    this.activeProposal = {
      ...validated,
      proveedor: typeof rawProposal.proveedor === "string" ? rawProposal.proveedor : this.provider,
      latenciaMs: Number.isFinite(rawProposal.latencia_ms) ? Number(rawProposal.latencia_ms) : clientLatencyMs,
      epoch: this.epoch,
      createdAt,
      expiresAt: createdAt + PROPOSAL_TTL_MS,
      confirmed: false
    };

    this._clearTimers();
    this.state = VOICE_STATES.PROPUESTA;
    this.lastError = null;
    this._expiryTimerId = setTimeout(() => {
      if (this.activeProposal && this.activeProposal.epoch === requestEpoch && !this.activeProposal.confirmed) {
        this._invalidateEpoch();
        this.state = VOICE_STATES.DESARMADO;
        this.lastError = "Propuesta expirada tras 15 s sin confirmación.";
        this._emitStatus();
      }
    }, PROPOSAL_TTL_MS);

    this._emitStatus();
    return { accepted: true, proposal: { ...this.activeProposal } };
  }

  discardProposal() {
    this._invalidateEpoch();
    this.state = VOICE_STATES.DESARMADO;
    this.lastError = null;
    this._emitStatus();
  }

  async confirmProposal() {
    if (!this.arbitrator.isSourceActive(INPUT_SOURCES.VOZ)) {
      return { executed: false, reason: "Fuente Voz IA inactiva." };
    }
    if (!this.habilitado || this.state !== VOICE_STATES.PROPUESTA || !this.activeProposal) {
      return { executed: false, reason: "No hay propuesta vigente por confirmar." };
    }
    const proposal = this.activeProposal;
    if (proposal.confirmed || proposal.epoch !== this.epoch || Date.now() > proposal.expiresAt) {
      this._invalidateEpoch();
      this.state = VOICE_STATES.DESARMADO;
      this.lastError = "La propuesta caducó o fue invalidada.";
      this._emitStatus();
      return { executed: false, reason: this.lastError };
    }

    proposal.confirmed = true;
    const confirmedEpoch = this.epoch;
    this._clearTimers();
    this.state = VOICE_STATES.CONFIRMADO;
    this.lastError = null;
    this._emitStatus();

    let dispatchRes;
    try {
      dispatchRes = await this.arbitrator.dispatchFromSource(
        INPUT_SOURCES.VOZ,
        proposal.codigoNumerico,
        {
          origin: CONFIG.ORIGENES.VOZ_IA,
          durationMs: proposal.duracionMs || null,
          label: `Voz IA · ${proposal.nombreComando}`
        }
      );
    } catch (err) {
      if (confirmedEpoch === this.epoch) {
        this.state = VOICE_STATES.ERROR;
        this.lastError = err?.message || "Error despachando comando de voz.";
        this._emitStatus();
      }
      return { executed: false, reason: this.lastError };
    }

    if (confirmedEpoch !== this.epoch) {
      return { executed: false, stale: true };
    }

    if (dispatchRes?.blocked) {
      this.state = VOICE_STATES.ERROR;
      this.lastError = dispatchRes.reason || "Comando bloqueado.";
      this._emitStatus();
      return { executed: false, reason: this.lastError };
    }

    const shouldPulseStop =
      TEMPORAL_MOVEMENT_CODES.has(proposal.codigoNumerico) && proposal.duracionMs > 0;

    if (shouldPulseStop) {
      this._pulseTimerId = setTimeout(async () => {
        if (confirmedEpoch !== this.epoch) return;
        if (this.arbitrator.twinSync.isRealMode() && this.arbitrator.isSourceActive(INPUT_SOURCES.VOZ)) {
          await this.arbitrator.dispatchFromSource(INPUT_SOURCES.VOZ, STOP_COMMAND_CODE, {
            origin: CONFIG.ORIGENES.VOZ_IA,
            label: "PARAR (Fin pulso voz IA)"
          }).catch(() => {});
        }
        if (confirmedEpoch === this.epoch) {
          this.activeProposal = null;
          this.state = VOICE_STATES.DESARMADO;
          this._pulseTimerId = null;
          this._emitStatus();
        }
      }, proposal.duracionMs);
    } else {
      this.activeProposal = null;
      this.state = VOICE_STATES.DESARMADO;
      this._emitStatus();
    }

    return { executed: true, dispatchRes };
  }

  hasActiveMotion() {
    return this.state === VOICE_STATES.CONFIRMADO || this._pulseTimerId !== null;
  }

  async deactivate(reason = "CAMBIO_FUENTE", { suppressStop = false } = {}) {
    const wasConfirmedRemote =
      (this.state === VOICE_STATES.CONFIRMADO || this._pulseTimerId !== null) &&
      this.arbitrator.twinSync.isRealMode();
    this.habilitado = false;
    this._invalidateEpoch();
    await this.audioManager.cancelRecording().catch(() => {});
    this.aiClient.abortPending();
    this.state = VOICE_STATES.DESARMADO;
    this.lastError = null;
    if (!suppressStop && wasConfirmedRemote && this.arbitrator.isSourceActive(INPUT_SOURCES.VOZ)) {
      await this.arbitrator.dispatchFromSource(INPUT_SOURCES.VOZ, STOP_COMMAND_CODE, {
        origin: CONFIG.ORIGENES.STOP,
        label: `PARAR (${reason})`
      }).catch(() => {});
    }
    this._emitStatus();
  }

  onEmergencyStop() {
    this._invalidateEpoch();
    this.habilitado = false;
    this.audioManager.cancelRecording().catch(() => {});
    this.aiClient.abortPending();
    this.state = VOICE_STATES.DESARMADO;
    this.lastError = null;
    this._emitStatus();
  }

  _clearTimers() {
    if (this._pulseTimerId !== null) {
      clearTimeout(this._pulseTimerId);
      this._pulseTimerId = null;
    }
    if (this._expiryTimerId !== null) {
      clearTimeout(this._expiryTimerId);
      this._expiryTimerId = null;
    }
  }

  _invalidateEpoch() {
    this.epoch += 1;
    this._clearTimers();
    this.activeProposal = null;
    return this.epoch;
  }

  _drawWaveform(samples) {
    if (!this.waveCanvas || !samples?.length) return;
    const ctx = this.waveCanvas.getContext("2d");
    if (!ctx) return;
    const w = this.waveCanvas.width;
    const h = this.waveCanvas.height;
    ctx.fillStyle = "#0b1120";
    ctx.fillRect(0, 0, w, h);
    ctx.lineWidth = 2;
    ctx.strokeStyle = "#38bdf8";
    ctx.beginPath();
    const slice = w / samples.length;
    let x = 0;
    for (let i = 0; i < samples.length; i += 1) {
      const v = samples[i] / 128.0;
      const y = (v * h) / 2;
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
      x += slice;
    }
    ctx.lineTo(w, h / 2);
    ctx.stroke();
  }

  getSnapshot() {
    return {
      state: this.state,
      habilitado: this.habilitado,
      isRecording: this.audioManager.isRecording,
      provider: this.provider,
      timerDisplay: this.timerDisplay,
      activeProposal: this.activeProposal ? { ...this.activeProposal } : null,
      lastError: this.lastError,
      serviceHealth: this.serviceHealth
    };
  }

  _emitStatus() {
    this.onStatusUpdate?.(this.getSnapshot());
  }
}
