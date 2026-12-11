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
  }

  isActive() {
    return Boolean(this.stream && this.stream.getVideoTracks().some((t) => t.readyState === "live"));
  }

  async start(videoEl, canvasEl, { onTrackEnded = null } = {}) {
    if (!navigator.mediaDevices?.getUserMedia) {
      throw new Error("Este navegador o contexto no soporta navigator.mediaDevices.getUserMedia.");
    }

    this.stop();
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

    this.stream = stream;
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

    await new Promise((resolve, reject) => {
      if (videoEl.readyState >= 1 && videoEl.videoWidth > 0) {
        resolve();
        return;
      }

      const onLoaded = () => {
        cleanup();
        resolve();
      };
      const onError = () => {
        cleanup();
        reject(new Error("No se pudieron cargar los metadatos del flujo de video."));
      };
      const cleanup = () => {
        videoEl.removeEventListener("loadedmetadata", onLoaded);
        videoEl.removeEventListener("error", onError);
      };

      videoEl.addEventListener("loadedmetadata", onLoaded);
      videoEl.addEventListener("error", onError);
    });

    await videoEl.play();

    const width = videoEl.videoWidth || 640;
    const height = videoEl.videoHeight || 480;
    if (canvasEl) {
      canvasEl.width = width;
      canvasEl.height = height;
    }

    return { width, height };
  }

  stop() {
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
