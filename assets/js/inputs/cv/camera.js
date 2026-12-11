/**
 * Gestor de cámara web mediante WebRTC/getUserMedia (portado de Práctica 5.1).
 * Procesamiento 100% local: no graba ni envía video/imágenes a ningún servidor.
 */

export class CameraManager {
  constructor() {
    this.stream = null;
    this.videoEl = null;
    this.canvasEl = null;
    this.onTrackEnded = null;
    this._startSeq = 0;
  }

  isActive() {
    return Boolean(this.stream && this.stream.getVideoTracks().some((t) => t.readyState === "live"));
  }

  async start(videoEl, canvasEl, { onTrackEnded = null, timeoutMs = 8000 } = {}) {
    if (!navigator.mediaDevices?.getUserMedia) {
      throw new Error("Este navegador o contexto no soporta navigator.mediaDevices.getUserMedia.");
    }

    this.stop();
    const startToken = ++this._startSeq;
    this.videoEl = videoEl;
    this.canvasEl = canvasEl;
    this.onTrackEnded = onTrackEnded;

    let stream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({
        video: {
          facingMode: "user",
          width: { ideal: 1280 },
          height: { ideal: 720 }
        },
        audio: false
      });
    } catch {
      stream = await navigator.mediaDevices.getUserMedia({
        video: true,
        audio: false
      });
    }

    if (startToken !== this._startSeq) {
      for (const track of stream.getTracks()) {
        try {
          track.stop();
        } catch {
          // ignorar
        }
      }
      throw new Error("Inicio de cámara cancelado.");
    }

    this.stream = stream;
    try {
      videoEl.srcObject = stream;
      videoEl.muted = true;
      videoEl.playsInline = true;

      for (const track of stream.getVideoTracks()) {
        track.onended = () => {
          if (typeof this.onTrackEnded === "function") {
            this.onTrackEnded();
          }
        };
      }

      if (videoEl.readyState < 1) {
        await new Promise((resolve, reject) => {
          let settled = false;
          const cleanup = () => {
            clearTimeout(timerId);
            videoEl.removeEventListener("loadedmetadata", onReady);
            videoEl.removeEventListener("canplay", onReady);
            videoEl.removeEventListener("error", onError);
          };
          const onReady = () => {
            if (settled) return;
            settled = true;
            cleanup();
            resolve();
          };
          const onError = () => {
            if (settled) return;
            settled = true;
            cleanup();
            reject(new Error("No se pudieron cargar los metadatos del flujo de video."));
          };
          const timerId = setTimeout(() => {
            if (settled) return;
            settled = true;
            cleanup();
            reject(new Error("Tiempo de espera agotado al esperar metadatos de cámara."));
          }, timeoutMs);

          videoEl.addEventListener("loadedmetadata", onReady);
          videoEl.addEventListener("canplay", onReady);
          videoEl.addEventListener("error", onError);
          if (videoEl.readyState >= 1) {
            onReady();
          }
        });
      }

      let playTimer = null;
      try {
        await Promise.race([
          videoEl.play(),
          new Promise((_, reject) => {
            playTimer = setTimeout(() => reject(new Error("Tiempo de espera agotado al reproducir cámara.")), timeoutMs);
          })
        ]);
      } finally {
        if (playTimer) clearTimeout(playTimer);
      }

      if (startToken !== this._startSeq) {
        throw new Error("Inicio de cámara cancelado.");
      }

      const width = videoEl.videoWidth || 640;
      const height = videoEl.videoHeight || 480;
      if (canvasEl) {
        canvasEl.width = width;
        canvasEl.height = height;
      }

      return { width, height };
    } catch (err) {
      this.stop();
      throw err;
    }
  }

  stop() {
    this._startSeq += 1;
    if (this.stream) {
      for (const track of this.stream.getTracks()) {
        track.onended = null;
        track.stop();
      }
      this.stream = null;
    }

    if (this.videoEl) {
      try {
        this.videoEl.pause();
      } catch {
        // ignorar
      }
      this.videoEl.srcObject = null;
      this.videoEl = null;
    }

    if (this.canvasEl) {
      const ctx = this.canvasEl.getContext("2d");
      if (ctx) {
        ctx.clearRect(0, 0, this.canvasEl.width, this.canvasEl.height);
      }
      this.canvasEl = null;
    }

    this.onTrackEnded = null;
  }
}
