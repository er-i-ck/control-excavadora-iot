# Especificación Técnica — Gemelo Digital 3D (Fase 1, Práctica 5.4)

Este documento fija los contratos reales del backend `api-vehiculo-iot`, las dimensiones métricas exactas del modelo procedural Three.js (`1 unidad = 1 metro`) para la excavadora RC de aleación 1:64 (`970 TOP / TRUCK`) y la cinemática articulada verificable en `twin-validator.html`.

---

## 1. Contratos reales del backend (`api-vehiculo-iot`)

- **Base URL HTTPS:** `https://api-vehiculo-erick.duckdns.org`
- **WebSocket WSS:** `wss://api-vehiculo-erick.duckdns.org/ws/{id_vehiculo}?token=<JWT>`
- **Autenticación HTTP:** Header `Authorization: Bearer <JWT>` (no hardcodear ni versionar credenciales).
- **Naturaleza del evento WebSocket `NUEVO_MOVIMIENTO`:**
  - Es emitido por el backend cuando `POST /movimientos/` persiste el comando en RDS.
  - **Es únicamente eco de aceptación del backend/RDS**, **no** confirmación física de ejecución en el microcontrolador ESP8266.
  - El payload real transmitido por `ConnectionManager.broadcast_json` contiene `{ evento: "NUEVO_MOVIMIENTO", id_vehiculo, codigo, descripcion, origen }` y **NO incluye** `id_movimiento`, número de secuencia ni `timestamp`.
- **Catálogo real vigente (13 códigos; el código `10` no existe en producción):**

| Código | Nombre | Grupo lógico | Acción en el Gemelo Digital 3D |
| :---: | :--- | :--- | :--- |
| `1` | `AVANZAR` | Locomoción | Ambas orugas giran adelante y el chasis avanza en su rumbo `+Z` local (`v = 0.085 m/s`). |
| `2` | `RETROCEDER` | Locomoción | Ambas orugas giran atrás y el chasis retrocede en `-Z` local (`v = -0.085 m/s`). |
| `3` | `GIRAR_IZQUIERDA` | Torretta / Cabina | Gira `turret_pivot` hacia `+X` (sentido positivo alrededor de `+Y`, `ω = +55°/s`), dentro de `[-90°, +90°]` (arco total `180°`). |
| `4` | `GIRAR_DERECHA` | Torretta / Cabina | Gira `turret_pivot` hacia `-X` (sentido negativo alrededor de `+Y`, `ω = -55°/s`), dentro de `[-90°, +90°]`. |
| `5` | `PARAR` | Seguridad / Paro | Paro prioritario inmediato: detiene traslación, diferencial, orugas, giro de cabina y ciclo del brazo. |
| `6` | `GRUA_SUBIR` | Brazo acoplado | Incrementa `armLift` en `[0, 1]` elevando `boom_pivot`, recogiendo `stick_pivot` y cerrando/levantando `bucket_pivot`. |
| `7` | `GRUA_BAJAR` | Brazo acoplado | Decrementa `armLift` en `[0, 1]` descendiendo el brazo hasta la pose baja segura con despeje estricto `y >= 0.0000 m`. |
| `8` | `DIAG_IZQ` | Tracción diferencial | Giro del chasis hacia la izquierda (`+X`, `Δψ > 0`) usando ancho de vía `L = 0.034 m` (oruga derecha avanza más rápido que izquierda). |
| `9` | `DIAG_DER` | Tracción diferencial | Giro del chasis hacia la derecha (`-X`, `Δψ < 0`) usando ancho de vía `L = 0.034 m` (oruga izquierda avanza más rápido que derecha). |
| `11` | `SONIDO` | Auxiliar / Audio | Pulso toggle: alterna el estado del sintetizador Web Audio de motor (`soundMuted`). |
| `12` | `ENCENDER` | Energía / Estado | Enciende el vehículo (`poweredOn = true`, `lightsOn = true`, sonido de motor habilitado según `soundMuted`). |
| `13` | `APAGAR` | Energía / Estado | Apaga el vehículo (`poweredOn = false`, `lightsOn = false`, detiene movimiento y silencia el audio). |
| `14` | `LUZ` | Iluminación LED | Pulso toggle: alterna la luz LED ámbar ubicada sobre el techo de la cabina (`lightsOn`). |

---

## 2. Sistema de coordenadas y tabla dimensional (escala `1:64`, `1 u = 1 m`)

- **Sistema diestro Three.js (sin espejear):**
  - `+Y`: arriba (suelo exacto en `y = 0.0000 m`).
  - `+Z`: frente (dirección hacia donde apunta el brazo en pose inicial de trabajo).
  - `+X`: izquierda mirando desde atrás (`-Z`) hacia el frente (`+Z`).
  - `-X`: derecha mirando desde atrás (`-Z`) hacia el frente (`+Z`).
- **Envolvente objetivo en pose inicial de trabajo (`armLift = 0.45`):** `0.170 m × 0.045 m × 0.080 m` (tolerancia máxima `≤ 5 %` en los tres ejes simultáneamente).
- **Medición `Box3`:** `measureEnvelope()` calcula el bounding box exacto sobre los vértices transformados de las mallas visibles en `excavator_root` (excluyendo los marcadores ocultos de pivotes y evitando la sobreestimación por AABB de mallas rotadas).

| Componente | Medida real base / derivada (m) | Medida virtual 3D (m) | Error relativo (%) | Notas de verificación visual |
| :--- | :--- | :--- | :---: | :--- |
| Largo total en pose de trabajo | `0.1700` | `0.1686` (`z: -0.0403 .. +0.1283`) | `-0.82 %` | Desde extremo trasero del contrapeso (`-0.0403 m`) hasta espalda curva exterior del cucharón (`+0.1283 m`). |
| Ancho total (`X`) | `0.0450` | `0.0450` (`x: -0.0225 .. +0.0225`) | `0.00 %` | Trocha exterior entre bordes externos de orugas (`±0.0225 m`). |
| Alto total en pose de trabajo (`Y`) | `0.0800` | `0.0800` (`y: 0.0000 .. +0.0800`) | `0.00 %` | Base de orugas en `y >= 0.0000 m` y talón superior de `stick_pivot` en `+0.0800 m`. |
| Trocha entre centros de orugas (`L`) | `0.0340` | `0.0340` (`x = ±0.0170`) | `0.00 %` | `track_left` en `+0.017 m`, `track_right` en `-0.017 m`. |
| Longitud / Ancho / Alto de oruga | `0.0720 / 0.0110 / 0.0140` | `0.0720 / 0.0110 / 0.0140` | `0.00 %` | 24 tacos animados alrededor de centro `y = 0.0070 m`, radio de taco `0.00640 m` (`minY >= +0.000015 m`). |
| Longitud de pluma (`boom_pivot` → `stick_pivot`) | `0.0740` | `0.0740` | `0.00 %` | Perfil con codo curvo, bloque lateral gris oscuro y calcomanía `TRUCK` (`T` y `K` en rojo). |
| Longitud de brazo (`stick_pivot` → `bucket_pivot`) | `0.0440` | `0.0440` | `0.00 %` | Talón superior a `-0.005 m` del pasador; pasadores de acero en ambos extremos. |
| Cucharón retroexcavadora (`bucket_pivot`) | `0.0220` alcance / `0.0160` ancho | `0.0220` / `0.0160` | `0.00 %` | Espalda curva hacia afuera (`+Z` mundo), boca abierta con 5 dientes orientada hacia el chasis/cabina (`-Z` mundo) y biela oscura superior. |
| Despeje mínimo al suelo (orugas y brazo) | `>= 0.0000` | `>= +0.000015` (orugas) / `>= +0.0050` (dientes en `LOW`) | `0.00 %` | Cero penetración con el suelo `y = 0` en todo `[0, 1]` del brazo y en cualquier rotación de orugas. |

---

## 3. Jerarquía cinemática y mapeo de pivotes

```text
excavator_root
 └── chassis
      ├── track_left   [+0.0170, 0.0000, 0.0000]
      ├── track_right  [-0.0170, 0.0000, 0.0000]
      └── turret_pivot [ 0.0000, +0.0170, 0.0000]  (eje Y)
           ├── cab     [+0.0115, +0.0160, +0.0125] (paneles blancos, parrilla frontal 5 barras, LED superior)
           └── boom_pivot [-0.0070, +0.0150, +0.0140]  (eje X)
                └── stick_pivot [0.0000, 0.0000, +0.0740]  (eje X)
                     └── bucket_pivot [0.0000, 0.0000, +0.0440]  (eje X)
```

| Grupo `THREE.Group` | Pivote local en pasador real `(x, y, z)` m | Eje local | Pose inicial (`WORK`) | Límites seguros | Comportamiento físico |
| :--- | :---: | :---: | :---: | :---: | :--- |
| `turret_pivot` | `(0.0000, +0.0170, 0.0000)` | `+Y` | `0.0°` | `[-90°, +90°]` | Arco total `180°` simétrico desde el frente `+Z` (centro natural `90°`, extremos `0°` y `180°`). `+` gira izquierda (`+X`). |
| `boom_pivot` | `(-0.0070, +0.0150, +0.0140)` | `+X` | `-34.0°` | `[-58°, -12°]` | Negativo eleva la pluma hacia `+Y` (`6 · GRUA_SUBIR`); `-12°` es el límite inferior seguro sobre el chasis. |
| `stick_pivot` | `(0.0000, 0.0000, +0.0740)` | `+X` | `+70.0°` | `[+38°, +108°]` | Positivo recoge el brazo hacia abajo/adentro (`-Z`); negativo extiende hacia adelante. |
| `bucket_pivot` | `(0.0000, 0.0000, +0.0440)` | `+X` | `+24.0°` | `[-30°, +65°]` | Espalda curva en `+Y` local (`+Z` mundo); boca y 5 dientes en `-Y` local (`-Z` mundo). Positivo cierra/recoge carga hacia arriba sin tocar el stick. |

### Keyframes de interpolación del movimiento acoplado (`GRUA_SUBIR` / `GRUA_BAJAR`)

| Keyframe | `armLift` | `boom_pivot` | `stick_pivot` | `bucket_pivot` | Despeje dientes / labio (`minClearanceY`) |
| :--- | :---: | :---: | :---: | :---: | :--- |
| `LOW` | `0.00` | `-12.0°` | `+38.0°` | `+12.0°` | Dientes abajo/adentro listos para excavar (`minClearanceY ≈ +0.0068 m > 0`). |
| `WORK` | `0.45` | `-34.0°` | `+70.0°` | `+24.0°` | Pose inicial de trabajo: `0.1686 × 0.0450 × 0.0800 m`, boca mirando hacia la cabina (`-Z`). |
| `HIGH` | `1.00` | `-56.0°` | `+96.0°` | `+58.0°` | Brazo elevado con cucharón recogido para retener carga sin colisionar con `stick_pivot`. |
