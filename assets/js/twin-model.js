/**
 * Módulo 3D Procedural PBR del Gemelo Digital (Excavadora RC 1:64 · 970 TOP / TRUCK).
 * 100 % procedural en Three.js (MeshStandardMaterial + CanvasTexture), sin .glb/.gltf/.png/.jpg.
 * Escala: 1 unidad Three.js = 1 metro.
 */

import * as THREE from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import {
  COMMAND_CODES,
  COUPLED_ARM_KEYFRAMES,
  PIVOT_SPECS,
  TWIN_DIMENSIONS,
  applyCommandToState,
  clamp,
  computeCoupledArmAngles,
  createInitialTwinState,
  degToRad,
  stepTwinKinematics
} from "./twin-kinematics.js?v=22";

const COLORS = Object.freeze({
  AMBER_BODY: 0xe89c14,
  CAB_WHITE: 0xf1f3f5,
  GRAPHITE_DARK: 0x4a4e54,
  ENGINE_GRAPHITE: 0x3d4249,
  FRAME_DARK: 0x3b3f46,
  BOOM_BLOCK: 0x3a3e45,
  TRACK_RUBBER: 0x1b1e23,
  BLACK_TRIM: 0x16191e,
  GLASS_DARK: 0x12171f,
  BUCKET_PEWTER: 0x7a7e85,
  PIN_STEEL: 0xb8bec6,
  LINK_DARK: 0x2c3037,
  LED_ON: 0xffc300,
  LED_OFF: 0x5c4b14
});

/**
 * Proyecta un perfil 2D definido en (z, y) a una geometría extruida centrada en X = 0.
 * Al rotar -PI/2 sobre Y, el eje X2D pasa a +Z y Y2D permanece en +Y.
 */
function createSagittalExtrude(shape, widthX, bevel = 0.0005) {
  const geom = new THREE.ExtrudeGeometry(shape, {
    depth: Math.max(0.0005, widthX - bevel * 2),
    bevelEnabled: bevel > 0,
    bevelThickness: bevel,
    bevelSize: bevel,
    bevelSegments: 2,
    curveSegments: 16
  });
  geom.translate(0, 0, -(widthX - bevel * 2) / 2);
  geom.rotateY(-Math.PI / 2);
  geom.computeVertexNormals();
  return geom;
}

function makeCanvasTexture(width, height, drawFn, { repeatX = 1, repeatY = 1 } = {}) {
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d");
  drawFn(ctx, width, height);
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  if (repeatX !== 1 || repeatY !== 1) {
    tex.wrapS = THREE.RepeatWrapping;
    tex.wrapT = THREE.RepeatWrapping;
    tex.repeat.set(repeatX, repeatY);
  }
  tex.needsUpdate = true;
  return tex;
}

/**
 * Textura procedural de costado izquierdo (+X):
 * En plano con rotY = +PI/2, u=0 corresponde al frente (+Z) y u=W a la parte trasera (-Z).
 */
function createTurretLeftDecalTexture() {
  return makeCanvasTexture(512, 160, (ctx, w, h) => {
    ctx.fillStyle = "#e89c14";
    ctx.fillRect(0, 0, w, h);

    // 970 + TOP hacia el centro-frente
    ctx.fillStyle = "#121417";
    ctx.font = "900 58px system-ui, -apple-system, sans-serif";
    ctx.textBaseline = "top";
    ctx.fillText("970", 54, 18);

    ctx.font = "800 32px system-ui, -apple-system, sans-serif";
    ctx.fillText("TOP", 82, 82);

    // Triángulo de advertencia amarillo/negro
    const tx = 260;
    const ty = 44;
    ctx.beginPath();
    ctx.moveTo(tx, ty);
    ctx.lineTo(tx + 30, ty + 52);
    ctx.lineTo(tx - 30, ty + 52);
    ctx.closePath();
    ctx.fillStyle = "#121417";
    ctx.fill();
    ctx.beginPath();
    ctx.moveTo(tx, ty + 9);
    ctx.lineTo(tx + 21, ty + 46);
    ctx.lineTo(tx - 21, ty + 46);
    ctx.closePath();
    ctx.fillStyle = "#fbbf24";
    ctx.fill();
    ctx.fillStyle = "#121417";
    ctx.font = "900 22px system-ui, sans-serif";
    ctx.textAlign = "center";
    ctx.fillText("!", tx, ty + 22);
    ctx.textAlign = "left";

    // Columna de 5 ranuras negras atrás (-Z -> derecha del canvas)
    ctx.fillStyle = "#181b20";
    for (let i = 0; i < 5; i += 1) {
      ctx.fillRect(368, 22 + i * 24, 96, 13);
    }
  });
}

/**
 * Textura procedural de costado derecho (-X):
 * En plano con rotY = -PI/2, u=0 corresponde a la parte trasera (-Z) y u=W al frente (+Z).
 */
function createTurretRightDecalTexture() {
  return makeCanvasTexture(512, 160, (ctx, w, h) => {
    ctx.fillStyle = "#e89c14";
    ctx.fillRect(0, 0, w, h);

    // Rejilla negra en la esquina trasera (-Z -> izquierda del canvas)
    ctx.fillStyle = "#181b20";
    ctx.fillRect(28, 26, 86, 108);
    ctx.fillStyle = "#2b3038";
    for (let r = 0; r < 6; r += 1) {
      ctx.fillRect(36, 36 + r * 16, 70, 7);
    }

    // Ranuras horizontales
    ctx.fillStyle = "#181b20";
    for (let i = 0; i < 3; i += 1) {
      ctx.fillRect(142, 42 + i * 26, 78, 12);
    }

    // 970 + TOP hacia el frente
    ctx.fillStyle = "#121417";
    ctx.font = "900 58px system-ui, -apple-system, sans-serif";
    ctx.textBaseline = "top";
    ctx.fillText("970", 280, 18);

    ctx.font = "800 32px system-ui, -apple-system, sans-serif";
    ctx.fillText("TOP", 308, 82);
  });
}

/**
 * Calcomanía procedural TRUCK con T y K en rojo y RUC en negro sobre fondo ámbar.
 */
function createBoomTruckDecalTexture() {
  return makeCanvasTexture(384, 96, (ctx, w, h) => {
    ctx.fillStyle = "#e89c14";
    ctx.fillRect(0, 0, w, h);

    const letters = [
      { ch: "T", color: "#d62828" },
      { ch: "R", color: "#121417" },
      { ch: "U", color: "#121417" },
      { ch: "C", color: "#121417" },
      { ch: "K", color: "#d62828" }
    ];

    ctx.font = "900 62px system-ui, -apple-system, sans-serif";
    ctx.textBaseline = "middle";
    ctx.textAlign = "center";

    const startX = 48;
    const stepX = (w - 96) / 4;
    letters.forEach((item, idx) => {
      ctx.fillStyle = item.color;
      ctx.fillText(item.ch, startX + idx * stepX, h / 2 + 2);
    });
  });
}

function createCabRoofGrilleTexture() {
  return makeCanvasTexture(128, 192, (ctx, w, h) => {
    ctx.fillStyle = "#4a4e54";
    ctx.fillRect(0, 0, w, h);
    ctx.strokeStyle = "#2b2f35";
    ctx.lineWidth = 5;
    for (let y = 16; y < h - 12; y += 16) {
      ctx.beginPath();
      ctx.moveTo(14, y);
      ctx.lineTo(w - 14, y);
      ctx.stroke();
    }
    ctx.strokeStyle = "#62676f";
    ctx.lineWidth = 3;
    ctx.strokeRect(8, 8, w - 16, h - 16);
  });
}

function createEngineVentTexture() {
  return makeCanvasTexture(128, 128, (ctx, w, h) => {
    ctx.fillStyle = "#3d4249";
    ctx.fillRect(0, 0, w, h);
    ctx.fillStyle = "#171a1f";
    for (let y = 12; y < h - 10; y += 14) {
      ctx.fillRect(10, y, w - 20, 7);
    }
  });
}

function createTrackTreadTexture() {
  return makeCanvasTexture(128, 64, (ctx, w, h) => {
    ctx.fillStyle = "#1b1e23";
    ctx.fillRect(0, 0, w, h);
    ctx.fillStyle = "#0e1014";
    ctx.fillRect(0, 0, 38, h);
    ctx.fillRect(64, 0, 38, h);
    ctx.fillStyle = "#2b3038";
    ctx.fillRect(40, 6, 16, h - 12);
    ctx.fillRect(104, 6, 16, h - 12);
  });
}

/**
 * Construye una oruga completa en coordenadas locales (apoyada en y = 0, centrada en x = 0).
 * Incluye banda negra con UV sincronizado, bastidor gris con 4 ranuras en 2 pares, rueda motriz +Z y tacos animados.
 */
function buildTrackAssembly(name, mats, track = (obj) => obj) {
  const group = new THREE.Group();
  group.name = name;

  const length = TWIN_DIMENSIONS.TRACK_LENGTH; // 0.072 m
  const width = TWIN_DIMENSIONS.TRACK_WIDTH;   // 0.011 m
  const height = TWIN_DIMENSIONS.TRACK_HEIGHT; // 0.014 m
  const radius = height / 2;                   // 0.007 m
  const halfStraight = (length - height) / 2;  // 0.029 m

  const yCenter = radius; // 0.0070 m
  const rBelt = 0.0062;
  const rCleat = 0.00640;

  const beltTex = track(createTrackTreadTexture(), "textures");
  beltTex.wrapS = THREE.RepeatWrapping;
  beltTex.wrapT = THREE.RepeatWrapping;
  beltTex.repeat.set(80, 80);
  const beltMat = track(
    new THREE.MeshStandardMaterial({
      color: 0xffffff,
      map: beltTex,
      metalness: 0.08,
      roughness: 0.86
    }),
    "materials"
  );

  // Banda negra externa en perfil estadio (piso neto de la goma en y = +0.0006 m)
  const outerShape = new THREE.Shape();
  outerShape.moveTo(-halfStraight, yCenter - rBelt);
  outerShape.lineTo(halfStraight, yCenter - rBelt);
  outerShape.absarc(halfStraight, yCenter, rBelt, -Math.PI / 2, Math.PI / 2, false);
  outerShape.lineTo(-halfStraight, yCenter + rBelt);
  outerShape.absarc(-halfStraight, yCenter, rBelt, Math.PI / 2, (3 * Math.PI) / 2, false);

  const beltMesh = new THREE.Mesh(
    createSagittalExtrude(outerShape, width - 0.0008, 0.0002),
    beltMat
  );
  beltMesh.castShadow = true;
  beltMesh.receiveShadow = true;
  group.add(beltMesh);

  // Bastidor lateral gris oscuro con 4 ranuras rectangulares verticales en 2 pares
  const frameShape = new THREE.Shape();
  const rInner = radius * 0.72;
  frameShape.moveTo(-halfStraight, yCenter - rInner);
  frameShape.lineTo(halfStraight, yCenter - rInner);
  frameShape.absarc(halfStraight, yCenter, rInner, -Math.PI / 2, Math.PI / 2, false);
  frameShape.lineTo(-halfStraight, yCenter + rInner);
  frameShape.absarc(-halfStraight, yCenter, rInner, Math.PI / 2, (3 * Math.PI) / 2, false);

  const slotCenters = [-0.0135, -0.0085, 0.0085, 0.0135];
  for (const sz of slotCenters) {
    const hole = new THREE.Path();
    const sw = 0.0022;
    const sh = 0.0046;
    hole.moveTo(sz - sw / 2, yCenter - sh / 2);
    hole.lineTo(sz + sw / 2, yCenter - sh / 2);
    hole.lineTo(sz + sw / 2, yCenter + sh / 2);
    hole.lineTo(sz - sw / 2, yCenter + sh / 2);
    hole.closePath();
    frameShape.holes.push(hole);
  }

  const frameMesh = new THREE.Mesh(
    createSagittalExtrude(frameShape, width - 0.0004, 0.0002),
    mats.frameDark
  );
  frameMesh.castShadow = true;
  frameMesh.receiveShadow = true;
  group.add(frameMesh);

  // Rueda motriz circular delantera (+Z) y tensora trasera (-Z)
  const sprocketGeo = new THREE.CylinderGeometry(rInner * 0.88, rInner * 0.88, width - 0.0002, 16);
  sprocketGeo.rotateZ(Math.PI / 2);
  const frontSprocket = new THREE.Mesh(sprocketGeo, mats.graphiteDark);
  frontSprocket.position.set(0, yCenter, halfStraight);
  frontSprocket.castShadow = true;
  group.add(frontSprocket);

  const hubGeo = new THREE.CylinderGeometry(rInner * 0.36, rInner * 0.36, width, 12);
  hubGeo.rotateZ(Math.PI / 2);
  const frontHub = new THREE.Mesh(hubGeo, mats.pinSteel);
  frontHub.position.set(0, yCenter, halfStraight);
  group.add(frontHub);

  const rearIdler = new THREE.Mesh(sprocketGeo, mats.graphiteDark);
  rearIdler.position.set(0, yCenter, -halfStraight);
  rearIdler.castShadow = true;
  group.add(rearIdler);

  // 4 rodillos inferiores visibles
  const rollerGeo = new THREE.CylinderGeometry(0.0021, 0.0021, width - 0.0003, 10);
  rollerGeo.rotateZ(Math.PI / 2);
  for (const rz of [-0.017, -0.006, 0.006, 0.017]) {
    const roller = new THREE.Mesh(rollerGeo, mats.blackTrim);
    roller.position.set(0, 0.0026, rz);
    group.add(roller);
  }

  // Tacos transversales animados sobre el perímetro estadio (base estricta y >= 0.0000 m)
  const straightLen = halfStraight * 2;
  const arcLen = Math.PI * rCleat;
  const perimeter = straightLen * 2 + arcLen * 2;
  const cleatCount = 24;
  const cleatGeo = new THREE.BoxGeometry(width, 0.0011, 0.0014);
  const cleats = [];
  for (let i = 0; i < cleatCount; i += 1) {
    const cleat = new THREE.Mesh(cleatGeo, mats.blackTrim);
    cleat.castShadow = true;
    group.add(cleat);
    cleats.push(cleat);
  }

  function positionCleats(offsetMeters) {
    beltTex.offset.x = ((-offsetMeters / 0.012) % 1 + 1) % 1;
    const step = perimeter / cleatCount;
    for (let i = 0; i < cleatCount; i += 1) {
      let s = (i * step + offsetMeters) % perimeter;
      if (s < 0) s += perimeter;

      let z = 0;
      let y = 0;
      let rx = 0;

      if (s < straightLen) {
        // Parte superior (-Z -> +Z)
        z = -halfStraight + s;
        y = yCenter + rCleat;
        rx = 0;
      } else if (s < straightLen + arcLen) {
        // Semicírculo delantero (+Z)
        const a = (s - straightLen) / rCleat;
        z = halfStraight + rCleat * Math.sin(a);
        y = yCenter + rCleat * Math.cos(a);
        rx = a;
      } else if (s < straightLen * 2 + arcLen) {
        // Parte inferior (+Z -> -Z), cara inferior del taco en y = +0.00005 m
        const d = s - (straightLen + arcLen);
        z = halfStraight - d;
        y = yCenter - rCleat;
        rx = Math.PI;
      } else {
        // Semicírculo trasero (-Z)
        const a = (s - (straightLen * 2 + arcLen)) / rCleat;
        z = -halfStraight - rCleat * Math.sin(a);
        y = yCenter - rCleat * Math.cos(a);
        rx = Math.PI + a;
      }

      cleats[i].position.set(0, y, z);
      cleats[i].rotation.x = rx;
    }
  }

  positionCleats(0);
  return { group, positionCleats };
}

function addPivotPin(parent, x, y, z, width, mats) {
  const pin = new THREE.Mesh(
    new THREE.CylinderGeometry(0.0022, 0.0022, width, 14),
    mats.pinSteel
  );
  pin.rotation.z = Math.PI / 2;
  pin.position.set(x, y, z);
  pin.castShadow = true;
  parent.add(pin);

  const boltHeadGeo = new THREE.CylinderGeometry(0.0014, 0.0014, width + 0.0012, 8);
  boltHeadGeo.rotateZ(Math.PI / 2);
  const bolt = new THREE.Mesh(boltHeadGeo, mats.blackTrim);
  bolt.position.set(x, y, z);
  parent.add(bolt);
}

/**
 * Construye toda la jerarquía articulada de la excavadora 1:64.
 */
export function createExcavatorRig() {
  const disposables = { geometries: [], materials: [], textures: [] };
  const track = (obj, kind) => {
    disposables[kind].push(obj);
    return obj;
  };

  const texLeft = track(createTurretLeftDecalTexture(), "textures");
  const texRight = track(createTurretRightDecalTexture(), "textures");
  const texTruck = track(createBoomTruckDecalTexture(), "textures");
  const texRoof = track(createCabRoofGrilleTexture(), "textures");
  const texVent = track(createEngineVentTexture(), "textures");

  const mats = {
    amberBody: track(
      new THREE.MeshStandardMaterial({ color: COLORS.AMBER_BODY, metalness: 0.25, roughness: 0.4 }),
      "materials"
    ),
    cabWhite: track(
      new THREE.MeshStandardMaterial({ color: COLORS.CAB_WHITE, metalness: 0.08, roughness: 0.35 }),
      "materials"
    ),
    graphiteDark: track(
      new THREE.MeshStandardMaterial({ color: COLORS.GRAPHITE_DARK, metalness: 0.28, roughness: 0.55 }),
      "materials"
    ),
    engineGraphite: track(
      new THREE.MeshStandardMaterial({ color: COLORS.ENGINE_GRAPHITE, metalness: 0.3, roughness: 0.55 }),
      "materials"
    ),
    frameDark: track(
      new THREE.MeshStandardMaterial({ color: COLORS.FRAME_DARK, metalness: 0.35, roughness: 0.52 }),
      "materials"
    ),
    boomBlock: track(
      new THREE.MeshStandardMaterial({ color: COLORS.BOOM_BLOCK, metalness: 0.25, roughness: 0.6 }),
      "materials"
    ),
    trackRubber: track(
      new THREE.MeshStandardMaterial({ color: COLORS.TRACK_RUBBER, metalness: 0.08, roughness: 0.86 }),
      "materials"
    ),
    blackTrim: track(
      new THREE.MeshStandardMaterial({ color: COLORS.BLACK_TRIM, metalness: 0.2, roughness: 0.65 }),
      "materials"
    ),
    glassDark: track(
      new THREE.MeshStandardMaterial({ color: COLORS.GLASS_DARK, metalness: 0.45, roughness: 0.14 }),
      "materials"
    ),
    bucketPewter: track(
      new THREE.MeshStandardMaterial({ color: COLORS.BUCKET_PEWTER, metalness: 0.72, roughness: 0.34 }),
      "materials"
    ),
    pinSteel: track(
      new THREE.MeshStandardMaterial({ color: COLORS.PIN_STEEL, metalness: 0.8, roughness: 0.28 }),
      "materials"
    ),
    linkDark: track(
      new THREE.MeshStandardMaterial({ color: COLORS.LINK_DARK, metalness: 0.35, roughness: 0.5 }),
      "materials"
    ),
    decalLeft: track(
      new THREE.MeshStandardMaterial({ map: texLeft, metalness: 0.2, roughness: 0.45 }),
      "materials"
    ),
    decalRight: track(
      new THREE.MeshStandardMaterial({ map: texRight, metalness: 0.2, roughness: 0.45 }),
      "materials"
    ),
    decalTruck: track(
      new THREE.MeshStandardMaterial({ map: texTruck, metalness: 0.2, roughness: 0.45 }),
      "materials"
    ),
    cabRoof: track(
      new THREE.MeshStandardMaterial({ map: texRoof, metalness: 0.25, roughness: 0.55 }),
      "materials"
    ),
    engineVent: track(
      new THREE.MeshStandardMaterial({ map: texVent, metalness: 0.28, roughness: 0.55 }),
      "materials"
    ),
    ledDome: track(
      new THREE.MeshStandardMaterial({
        color: COLORS.LED_ON,
        emissive: COLORS.LED_ON,
        emissiveIntensity: 1.8,
        transparent: true,
        opacity: 0.92,
        roughness: 0.2,
        metalness: 0.1
      }),
      "materials"
    )
  };

  // 1. Raíz y chasis
  const excavatorRoot = new THREE.Group();
  excavatorRoot.name = "excavator_root";

  const chassis = new THREE.Group();
  chassis.name = "chassis";
  excavatorRoot.add(chassis);

  // Orugas en sistema diestro: izquierda = +X (+0.017), derecha = -X (-0.017)
  const leftTrack = buildTrackAssembly("track_left", mats, track);
  leftTrack.group.position.set(TWIN_DIMENSIONS.TRACK_HALF_GAUGE, 0, 0);
  chassis.add(leftTrack.group);

  const rightTrack = buildTrackAssembly("track_right", mats, track);
  rightTrack.group.position.set(-TWIN_DIMENSIONS.TRACK_HALF_GAUGE, 0, 0);
  chassis.add(rightTrack.group);

  // Puente central H + corona giratoria
  const crossBeam = new THREE.Mesh(new THREE.BoxGeometry(0.028, 0.006, 0.026), mats.frameDark);
  crossBeam.position.set(0, 0.008, 0);
  crossBeam.castShadow = true;
  crossBeam.receiveShadow = true;
  chassis.add(crossBeam);

  const slewRing = new THREE.Mesh(
    new THREE.CylinderGeometry(0.013, 0.014, 0.005, 24),
    mats.graphiteDark
  );
  slewRing.position.set(0, 0.0145, 0);
  slewRing.castShadow = true;
  chassis.add(slewRing);

  // 2. Torreta / Plataforma (pivote en [0, 0.017, 0])
  const turretPivot = new THREE.Group();
  turretPivot.name = "turret_pivot";
  turretPivot.position.set(...PIVOT_SPECS.turret_pivot.localPos);
  chassis.add(turretPivot);

  // Faldón inferior perimetral gris oscuro
  const skirt = new THREE.Mesh(new THREE.BoxGeometry(0.044, 0.005, 0.068), mats.engineGraphite);
  skirt.position.set(0, 0.0025, -0.006);
  skirt.castShadow = true;
  skirt.receiveShadow = true;
  turretPivot.add(skirt);

  // Contrapeso trasero curvo (z neto hasta -0.0403 m con bevel = 0.0005)
  const cwShape = new THREE.Shape();
  cwShape.moveTo(-0.0398, 0.005);
  cwShape.lineTo(-0.006, 0.005);
  cwShape.lineTo(-0.006, 0.022);
  cwShape.lineTo(-0.0348, 0.022);
  cwShape.quadraticCurveTo(-0.0398, 0.022, -0.0398, 0.015);
  cwShape.closePath();

  const counterweight = new THREE.Mesh(createSagittalExtrude(cwShape, 0.043, 0.0005), mats.amberBody);
  counterweight.castShadow = true;
  counterweight.receiveShadow = true;
  turretPivot.add(counterweight);

  // Plataforma delantera derecha (-X, junto al boom)
  const rightDeck = new THREE.Mesh(new THREE.BoxGeometry(0.022, 0.010, 0.036), mats.amberBody);
  rightDeck.position.set(-0.0105, 0.010, 0.011);
  rightDeck.castShadow = true;
  rightDeck.receiveShadow = true;
  turretPivot.add(rightDeck);

  // Base inferior izquierda bajo cabina (+X)
  const leftDeck = new THREE.Mesh(new THREE.BoxGeometry(0.021, 0.006, 0.034), mats.amberBody);
  leftDeck.position.set(0.011, 0.008, 0.011);
  leftDeck.castShadow = true;
  turretPivot.add(leftDeck);

  // Tapa de motor gris grafito + 2 bloques de rejillas de ventilación
  const engineHood = new THREE.Mesh(new THREE.BoxGeometry(0.032, 0.003, 0.026), mats.engineGraphite);
  engineHood.position.set(0, 0.0232, -0.022);
  engineHood.castShadow = true;
  turretPivot.add(engineHood);

  for (const vx of [-0.0085, 0.0085]) {
    const vent = new THREE.Mesh(new THREE.BoxGeometry(0.012, 0.0012, 0.018), mats.engineVent);
    vent.position.set(vx, 0.025, -0.022);
    turretPivot.add(vent);
  }

  // Pasamanos negros moldeados alrededor del borde superior de la plataforma
  const railMat = mats.blackTrim;
  const railRight = new THREE.Mesh(new THREE.BoxGeometry(0.0014, 0.0055, 0.030), railMat);
  railRight.position.set(-0.0205, 0.018, 0.012);
  turretPivot.add(railRight);

  const railRearLeft = new THREE.Mesh(new THREE.BoxGeometry(0.0014, 0.0045, 0.024), railMat);
  railRearLeft.position.set(0.0205, 0.0245, -0.022);
  turretPivot.add(railRearLeft);

  const railRearRight = new THREE.Mesh(new THREE.BoxGeometry(0.0014, 0.0045, 0.024), railMat);
  railRearRight.position.set(-0.0205, 0.0245, -0.022);
  turretPivot.add(railRearRight);

  const railBack = new THREE.Mesh(new THREE.BoxGeometry(0.042, 0.0045, 0.0014), railMat);
  railBack.position.set(0, 0.0245, -0.034);
  turretPivot.add(railBack);

  // Calcomanías laterales 970 TOP (izquierda +X y derecha -X)
  const decalLeftPlane = new THREE.Mesh(new THREE.PlaneGeometry(0.034, 0.011), mats.decalLeft);
  decalLeftPlane.rotation.y = Math.PI / 2;
  decalLeftPlane.position.set(0.0218, 0.0135, -0.022);
  turretPivot.add(decalLeftPlane);

  const decalRightPlane = new THREE.Mesh(new THREE.PlaneGeometry(0.034, 0.011), mats.decalRight);
  decalRightPlane.rotation.y = -Math.PI / 2;
  decalRightPlane.position.set(-0.0218, 0.0135, -0.022);
  turretPivot.add(decalRightPlane);

  // Soportes de pasador del boom sobre la torreta
  for (const bx of [-0.0135, -0.0005]) {
    const ear = new THREE.Mesh(new THREE.BoxGeometry(0.0024, 0.010, 0.010), mats.amberBody);
    ear.position.set(bx, 0.015, 0.010);
    ear.castShadow = true;
    turretPivot.add(ear);
  }

  // 3. Cabina del operador (`cab`) al frente-izquierda (+X, +Z)
  const cab = new THREE.Group();
  cab.name = "cab";
  cab.position.set(0.0115, 0.011, 0.012);
  turretPivot.add(cab);

  // Faldón inferior gris grafito
  const cabSkirt = new THREE.Mesh(new THREE.BoxGeometry(0.0195, 0.0035, 0.031), mats.graphiteDark);
  cabSkirt.position.set(0, 0.0018, 0);
  cabSkirt.castShadow = true;
  cab.add(cabSkirt);

  // Cuerpo blanco de cabina con recorte interior oscuro de cristales
  const cabCoreGlass = new THREE.Mesh(new THREE.BoxGeometry(0.0176, 0.021, 0.0276), mats.glassDark);
  cabCoreGlass.position.set(0, 0.014, 0);
  cab.add(cabCoreGlass);

  // Paneles blancos inferiores y pilares
  const cabLowerWhite = new THREE.Mesh(new THREE.BoxGeometry(0.0192, 0.007, 0.0296), mats.cabWhite);
  cabLowerWhite.position.set(0, 0.007, 0);
  cabLowerWhite.castShadow = true;
  cab.add(cabLowerWhite);

  const cabTopRim = new THREE.Mesh(new THREE.BoxGeometry(0.0192, 0.003, 0.0296), mats.cabWhite);
  cabTopRim.position.set(0, 0.0235, 0);
  cabTopRim.castShadow = true;
  cab.add(cabTopRim);

  for (const [px, pz] of [
    [-0.0088, -0.0138],
    [0.0088, -0.0138],
    [-0.0088, 0.0138],
    [0.0088, 0.0138],
    [0.0088, 0.001],
    [-0.0088, 0.001]
  ]) {
    const pillar = new THREE.Mesh(new THREE.BoxGeometry(0.002, 0.016, 0.0022), mats.cabWhite);
    pillar.position.set(px, 0.0155, pz);
    pillar.castShadow = true;
    cab.add(pillar);
  }

  // Rejillas inferiores blancas/oscuras en lateral exterior de cabina (+X)
  for (let i = 0; i < 3; i += 1) {
    const slot = new THREE.Mesh(new THREE.BoxGeometry(0.0006, 0.0012, 0.008), mats.graphiteDark);
    slot.position.set(0.0096, 0.005 + i * 0.002, -0.005);
    cab.add(slot);
  }

  // Frente (+Z) con parrilla protectora vertical de 5 barras en gris grafito oscuro
  const grilleTop = new THREE.Mesh(new THREE.BoxGeometry(0.017, 0.0016, 0.0016), mats.graphiteDark);
  grilleTop.position.set(0, 0.0225, 0.0155);
  cab.add(grilleTop);
  const grilleBot = new THREE.Mesh(new THREE.BoxGeometry(0.017, 0.0016, 0.0016), mats.graphiteDark);
  grilleBot.position.set(0, 0.0085, 0.0155);
  cab.add(grilleBot);

  for (let i = -2; i <= 2; i += 1) {
    const bar = new THREE.Mesh(new THREE.BoxGeometry(0.0012, 0.0145, 0.0014), mats.graphiteDark);
    bar.position.set(i * 0.0034, 0.0155, 0.0156);
    bar.castShadow = true;
    cab.add(bar);
  }

  // Techo gris grafito con patrón de rejilla
  const cabRoof = new THREE.Mesh(new THREE.BoxGeometry(0.0196, 0.0026, 0.0305), mats.cabRoof);
  cabRoof.position.set(0, 0.0262, 0);
  cabRoof.castShadow = true;
  cab.add(cabRoof);

  // LED superior (domo circular amarillo translúcido en techo de cabina)
  const ledBase = new THREE.Mesh(
    new THREE.CylinderGeometry(0.0034, 0.0038, 0.0014, 16),
    mats.graphiteDark
  );
  ledBase.position.set(0, 0.028, 0.009);
  cab.add(ledBase);

  const ledDome = new THREE.Mesh(
    new THREE.SphereGeometry(0.0031, 16, 12, 0, Math.PI * 2, 0, Math.PI / 2),
    mats.ledDome
  );
  ledDome.name = "cab_led_dome";
  ledDome.position.set(0, 0.0286, 0.009);
  cab.add(ledDome);

  const cabLight = new THREE.PointLight(0xffb703, 0.55, 0.35, 1.8);
  cabLight.position.set(0, 0.033, 0.009);
  cab.add(cabLight);

  // 4. Pluma (`boom_pivot`, longitud real 0.074 m) — sin pistones falsos, con bloque oscuro en codo y calcomanía TRUCK
  const boomPivot = new THREE.Group();
  boomPivot.name = "boom_pivot";
  boomPivot.position.set(...PIVOT_SPECS.boom_pivot.localPos);
  turretPivot.add(boomPivot);

  const boomShape = new THREE.Shape();
  boomShape.moveTo(-0.0055, -0.0050);
  boomShape.lineTo(0.031, 0.0018);
  boomShape.quadraticCurveTo(0.038, 0.0036, 0.046, 0.0015);
  boomShape.lineTo(0.0765, -0.0036);
  boomShape.quadraticCurveTo(0.0795, 0.0, 0.0765, 0.0038);
  boomShape.lineTo(0.043, 0.0138);
  boomShape.quadraticCurveTo(0.033, 0.0158, 0.024, 0.0128);
  boomShape.lineTo(-0.0035, 0.0055);
  boomShape.quadraticCurveTo(-0.0078, 0.0, -0.0055, -0.0050);

  const boomMesh = new THREE.Mesh(createSagittalExtrude(boomShape, 0.0105, 0.0004), mats.amberBody);
  boomMesh.castShadow = true;
  boomMesh.receiveShadow = true;
  boomPivot.add(boomMesh);

  // Pequeño bloque rectangular gris oscuro en lateral superior cerca del codo (unidad real)
  const elbowBlock = new THREE.Mesh(new THREE.BoxGeometry(0.0114, 0.0036, 0.0090), mats.boomBlock);
  elbowBlock.position.set(0, 0.0135, 0.034);
  elbowBlock.rotation.x = -0.14;
  elbowBlock.castShadow = true;
  boomPivot.add(elbowBlock);

  // Calcomanías TRUCK en ambos lados del boom (T y K en rojo)
  const truckDecalLeft = new THREE.Mesh(new THREE.PlaneGeometry(0.025, 0.0062), mats.decalTruck);
  truckDecalLeft.rotation.y = Math.PI / 2;
  truckDecalLeft.rotation.order = "YXZ";
  truckDecalLeft.rotation.z = 0.16;
  truckDecalLeft.position.set(0.0055, 0.0062, 0.019);
  boomPivot.add(truckDecalLeft);

  const truckDecalRight = new THREE.Mesh(new THREE.PlaneGeometry(0.025, 0.0062), mats.decalTruck);
  truckDecalRight.rotation.y = -Math.PI / 2;
  truckDecalRight.rotation.order = "YXZ";
  truckDecalRight.rotation.z = -0.16;
  truckDecalRight.position.set(-0.0055, 0.0062, 0.019);
  boomPivot.add(truckDecalRight);

  addPivotPin(boomPivot, 0, 0, 0, 0.0135, mats);

  // 5. Brazo (`stick_pivot` en [0, 0, 0.074] respecto a boom_pivot, longitud 0.044 m)
  const stickPivot = new THREE.Group();
  stickPivot.name = "stick_pivot";
  stickPivot.position.set(...PIVOT_SPECS.stick_pivot.localPos);
  boomPivot.add(stickPivot);

  const stickShape = new THREE.Shape();
  stickShape.moveTo(-0.0046, -0.0030);
  stickShape.lineTo(0.009, -0.0046);
  stickShape.lineTo(0.0458, -0.0028);
  stickShape.quadraticCurveTo(0.0482, 0, 0.0458, 0.0028);
  stickShape.lineTo(0.009, 0.0054);
  stickShape.lineTo(-0.0047, 0.0040);
  stickShape.quadraticCurveTo(-0.0066, 0.0005, -0.0046, -0.0030);

  const stickMesh = new THREE.Mesh(createSagittalExtrude(stickShape, 0.0084, 0.0003), mats.amberBody);
  stickMesh.castShadow = true;
  stickMesh.receiveShadow = true;
  stickPivot.add(stickMesh);

  addPivotPin(stickPivot, 0, 0, 0, 0.0125, mats);

  // 6. Cucharón retroexcavadora (`bucket_pivot` en [0, 0, 0.044] respecto a stick_pivot)
  // Espalda curva hacia afuera (+Y local -> +Z mundo) y boca abierta con 5 dientes hacia el chasis (-Y local -> -Z mundo)
  const bucketPivot = new THREE.Group();
  bucketPivot.name = "bucket_pivot";
  bucketPivot.position.set(...PIVOT_SPECS.bucket_pivot.localPos);
  stickPivot.add(bucketPivot);

  // Biela / eslabón oscuro articulado hacia la espalda exterior en el pasador del cucharón
  const linkBar = new THREE.Mesh(new THREE.BoxGeometry(0.0096, 0.0032, 0.0125), mats.linkDark);
  linkBar.position.set(0, 0.0038, -0.0052);
  linkBar.rotation.x = 0.28;
  linkBar.castShadow = true;
  bucketPivot.add(linkBar);

  // Orejas superiores del cucharón donde entra el pasador
  for (const lx of [-0.0052, 0.0052]) {
    const lug = new THREE.Mesh(new THREE.BoxGeometry(0.0018, 0.0074, 0.0090), mats.bucketPewter);
    lug.position.set(lx, 0.0012, 0.0015);
    lug.castShadow = true;
    bucketPivot.add(lug);
  }

  // Casco curvo invertido (espalda en +Y local / +Z mundo, labio de corte y boca en -Y local / -Z mundo)
  const shellShape = new THREE.Shape();
  shellShape.moveTo(-0.0020, -0.0010);
  shellShape.quadraticCurveTo(0.0015, 0.0095, 0.0125, 0.0123);
  shellShape.quadraticCurveTo(0.0205, 0.0108, 0.0205, -0.0088);
  shellShape.lineTo(0.0182, -0.0088);
  shellShape.quadraticCurveTo(0.0178, 0.0080, 0.0120, 0.0096);
  shellShape.quadraticCurveTo(0.0028, 0.0072, 0.0002, -0.0010);
  shellShape.closePath();

  const bucketShell = new THREE.Mesh(
    createSagittalExtrude(shellShape, TWIN_DIMENSIONS.BUCKET_WIDTH, 0.0002),
    mats.bucketPewter
  );
  bucketShell.castShadow = true;
  bucketShell.receiveShadow = true;
  bucketPivot.add(bucketShell);

  // Placas laterales del cucharón (boca abierta mirando hacia -Y local / -Z mundo)
  const cheekShape = new THREE.Shape();
  cheekShape.moveTo(-0.0008, -0.0010);
  cheekShape.quadraticCurveTo(0.0022, 0.0078, 0.0120, 0.0105);
  cheekShape.quadraticCurveTo(0.0195, 0.0082, 0.0195, -0.0084);
  cheekShape.lineTo(0.0050, -0.0042);
  cheekShape.closePath();

  const cheekGeo = createSagittalExtrude(cheekShape, 0.0015, 0.0001);
  for (const cx of [-(TWIN_DIMENSIONS.BUCKET_WIDTH / 2 - 0.0008), TWIN_DIMENSIONS.BUCKET_WIDTH / 2 - 0.0008]) {
    const cheek = new THREE.Mesh(cheekGeo, mats.bucketPewter);
    cheek.position.x = cx;
    cheek.castShadow = true;
    bucketPivot.add(cheek);
  }

  // 5 dientes metálicos orientados hacia el chasis/cabina (-Y local -> -Z mundo)
  const toothGeo = new THREE.ConeGeometry(0.0010, 0.0042, 4);
  toothGeo.rotateY(Math.PI / 4);
  for (let i = -2; i <= 2; i += 1) {
    const tooth = new THREE.Mesh(toothGeo, mats.pinSteel);
    tooth.position.set(i * 0.0033, -0.0103, 0.0195);
    tooth.rotation.x = Math.PI + 0.35;
    tooth.castShadow = true;
    bucketPivot.add(tooth);
  }

  addPivotPin(bucketPivot, 0, 0, 0, 0.0125, mats);

  // Marcadores de pivote opcionales (debug en validador)
  const pivotMarkerGroup = new THREE.Group();
  pivotMarkerGroup.name = "pivot_markers";
  const markerMat = track(
    new THREE.MeshBasicMaterial({ color: 0x22d3ee, depthTest: false, transparent: true, opacity: 0.9 }),
    "materials"
  );
  const markerGeo = track(new THREE.SphereGeometry(0.0028, 10, 10), "geometries");
  const attachMarker = (target) => {
    const m = new THREE.Mesh(markerGeo, markerMat);
    m.renderOrder = 10;
    target.add(m);
    return m;
  };
  const pivotMarkers = [
    attachMarker(turretPivot),
    attachMarker(boomPivot),
    attachMarker(stickPivot),
    attachMarker(bucketPivot)
  ];
  const setPivotMarkersVisible = (visible) => {
    pivotMarkers.forEach((m) => {
      m.visible = Boolean(visible);
    });
  };
  setPivotMarkersVisible(false);

  function setJointAngles({ turretDeg, boomDeg, stickDeg, bucketDeg }) {
    if (Number.isFinite(turretDeg)) {
      turretPivot.rotation.y = degToRad(
        clamp(turretDeg, PIVOT_SPECS.turret_pivot.minDeg, PIVOT_SPECS.turret_pivot.maxDeg)
      );
    }
    if (Number.isFinite(boomDeg)) {
      boomPivot.rotation.x = degToRad(
        clamp(boomDeg, PIVOT_SPECS.boom_pivot.minDeg, PIVOT_SPECS.boom_pivot.maxDeg)
      );
    }
    if (Number.isFinite(stickDeg)) {
      stickPivot.rotation.x = degToRad(
        clamp(stickDeg, PIVOT_SPECS.stick_pivot.minDeg, PIVOT_SPECS.stick_pivot.maxDeg)
      );
    }
    if (Number.isFinite(bucketDeg)) {
      bucketPivot.rotation.x = degToRad(
        clamp(bucketDeg, PIVOT_SPECS.bucket_pivot.minDeg, PIVOT_SPECS.bucket_pivot.maxDeg)
      );
    }
  }

  function setPowerLightVisuals(powered, lightsOn) {
    const active = Boolean(powered && lightsOn);
    mats.ledDome.color.setHex(active ? COLORS.LED_ON : COLORS.LED_OFF);
    mats.ledDome.emissive.setHex(active ? COLORS.LED_ON : 0x000000);
    mats.ledDome.emissiveIntensity = active ? 2.2 : 0;
    cabLight.intensity = active ? 0.55 : 0;
  }

  function updateTracks(leftOffsetMeters, rightOffsetMeters) {
    leftTrack.positionCleats(leftOffsetMeters);
    rightTrack.positionCleats(rightOffsetMeters);
  }

  function setWireframe(enabled) {
    const wf = Boolean(enabled);
    for (const mat of disposables.materials) {
      if ("wireframe" in mat) {
        mat.wireframe = wf;
      }
    }
  }

  const measureVertex = new THREE.Vector3();

  function isHierarchyVisible(obj) {
    let curr = obj;
    while (curr) {
      if (!curr.visible) return false;
      curr = curr.parent;
    }
    return true;
  }

  function measureEnvelope() {
    excavatorRoot.updateMatrixWorld(true);
    const box = new THREE.Box3();
    excavatorRoot.traverse((child) => {
      if (!child.isMesh || !child.geometry || !isHierarchyVisible(child)) return;
      const posAttr = child.geometry.attributes?.position;
      if (!posAttr) return;
      for (let i = 0; i < posAttr.count; i += 1) {
        measureVertex.fromBufferAttribute(posAttr, i).applyMatrix4(child.matrixWorld);
        box.expandByPoint(measureVertex);
      }
    });
    const size = new THREE.Vector3();
    box.getSize(size);
    return {
      lengthZ: size.z,
      widthX: size.x,
      heightY: size.y,
      minY: box.min.y,
      maxY: box.max.y,
      minZ: box.min.z,
      maxZ: box.max.z
    };
  }

  function dispose() {
    excavatorRoot.traverse((obj) => {
      if (obj.geometry && typeof obj.geometry.dispose === "function") {
        obj.geometry.dispose();
      }
    });
    disposables.geometries.forEach((g) => g.dispose());
    disposables.materials.forEach((m) => m.dispose());
    disposables.textures.forEach((t) => t.dispose());
  }

  // Inicializar pose nominal de trabajo
  const initPose = computeCoupledArmAngles(COUPLED_ARM_KEYFRAMES.WORK.lift);
  setJointAngles({
    turretDeg: PIVOT_SPECS.turret_pivot.initialDeg,
    boomDeg: initPose.boomDeg,
    stickDeg: initPose.stickDeg,
    bucketDeg: initPose.bucketDeg
  });
  setPowerLightVisuals(true, true);

  return {
    root: excavatorRoot,
    parts: {
      chassis,
      trackLeft: leftTrack.group,
      trackRight: rightTrack.group,
      turretPivot,
      cab,
      boomPivot,
      stickPivot,
      bucketPivot,
      ledDome,
      cabLight
    },
    setJointAngles,
    setPowerLightVisuals,
    updateTracks,
    setPivotMarkersVisible,
    setWireframe,
    measureEnvelope,
    dispose
  };
}

/**
 * Sintetizador WebAudio ligero (sin archivos externos) para código 11/12/13.
 */
class EngineAudioSynth {
  constructor() {
    this.ctx = null;
    this.osc = null;
    this.gain = null;
    this._lastActive = null;
  }

  sync(active) {
    const nextActive = Boolean(active);
    if (this._lastActive === nextActive && (!nextActive || this.ctx?.state !== "suspended")) {
      return;
    }
    this._lastActive = nextActive;

    if (!nextActive) {
      if (this.gain && this.ctx) {
        this.gain.gain.setTargetAtTime(0.0, this.ctx.currentTime, 0.04);
      }
      return;
    }
    try {
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      if (!AudioCtx) return;
      if (!this.ctx) {
        this.ctx = new AudioCtx();
        this.osc = this.ctx.createOscillator();
        const filter = this.ctx.createBiquadFilter();
        this.gain = this.ctx.createGain();
        this.osc.type = "sawtooth";
        this.osc.frequency.value = 54;
        filter.type = "lowpass";
        filter.frequency.value = 180;
        this.gain.gain.value = 0;
        this.osc.connect(filter);
        filter.connect(this.gain);
        this.gain.connect(this.ctx.destination);
        this.osc.start();
      }
      if (this.ctx.state === "suspended") {
        this.ctx.resume().catch(() => {});
      }
      this.gain.gain.setTargetAtTime(0.018, this.ctx.currentTime, 0.06);
    } catch {
      // Ignorar si el navegador bloquea AudioContext antes de gesto de usuario
    }
  }

  dispose() {
    if (this.osc) {
      try {
        this.osc.stop();
      } catch {
        // ignore
      }
      this.osc = null;
    }
    if (this.ctx) {
      this.ctx.close().catch(() => {});
      this.ctx = null;
    }
    this._lastActive = null;
  }
}

/**
 * Visor completo Three.js con iluminación PBR, cuadrícula métrica, OrbitControls y telemetría.
 */
export class ExcavatorTwinViewer {
  constructor(containerEl, { onTelemetry = null, enableAudio = true } = {}) {
    if (!containerEl) {
      throw new Error("ExcavatorTwinViewer requiere un elemento contenedor.");
    }
    this.container = containerEl;
    this.onTelemetry = typeof onTelemetry === "function" ? onTelemetry : null;
    this.enableAudio = Boolean(enableAudio);

    this.state = createInitialTwinState();
    this.rig = null;
    this.scene = null;
    this.camera = null;
    this.renderer = null;
    this.controls = null;
    this.dirLight = null;
    this.axesHelper = null;
    this.audio = this.enableAudio ? new EngineAudioSynth() : null;
    this._audioArmedByUser = false;

    this.rafId = null;
    this.lastFrameMs = 0;
    this.fpsAccum = 0;
    this.fpsFrames = 0;
    this.fpsValue = 60;
    this._resizeObserver = null;
    this._onWindowResize = null;
    this._onOrientationChange = null;
    this._orientationTimer = null;
    this._envDisposables = [];
  }

  mount() {
    const rect = this.container.getBoundingClientRect();
    const width = Math.max(240, Math.round(rect.width || this.container.clientWidth || 640));
    const height = Math.max(200, Math.round(rect.height || this.container.clientHeight || 420));

    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color(0x0b1220);

    this.camera = new THREE.PerspectiveCamera(40, width / height, 0.01, 10);
    this.camera.position.set(0.18, 0.14, 0.21);

    this.renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: "high-performance" });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    this.renderer.setSize(width, height, false);
    this.renderer.domElement.style.width = "100%";
    this.renderer.domElement.style.height = "100%";
    this.renderer.domElement.style.display = "block";
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.08;

    this.container.innerHTML = "";
    this.container.appendChild(this.renderer.domElement);

    this.controls = new OrbitControls(this.camera, this.renderer.domElement);
    this.controls.enableDamping = true;
    this.controls.dampingFactor = 0.07;
    this.controls.target.set(0, 0.036, 0.025);
    this.controls.minDistance = 0.08;
    this.controls.maxDistance = 1.2;
    this.controls.maxPolarAngle = Math.PI * 0.492;

    // Iluminación PBR equilibrada
    const hemi = new THREE.HemisphereLight(0xdbeafe, 0x1e293b, 0.85);
    this.scene.add(hemi);

    this.dirLight = new THREE.DirectionalLight(0xfff7ed, 1.85);
    this.dirLight.position.set(0.25, 0.42, 0.22);
    this.dirLight.castShadow = true;
    this.dirLight.shadow.mapSize.set(1024, 1024);
    this.dirLight.shadow.bias = -0.0005;
    this.dirLight.shadow.camera.near = 0.05;
    this.dirLight.shadow.camera.far = 1.5;
    this.dirLight.shadow.camera.left = -0.25;
    this.dirLight.shadow.camera.right = 0.25;
    this.dirLight.shadow.camera.top = 0.25;
    this.dirLight.shadow.camera.bottom = -0.25;
    this.scene.add(this.dirLight);
    this.scene.add(this.dirLight.target);

    const fillLight = new THREE.DirectionalLight(0x93c5fd, 0.6);
    fillLight.position.set(-0.28, 0.22, -0.20);
    this.scene.add(fillLight);

    this._envDisposables = [];
    // Suelo y cuadrícula métrica (0.10 m principal, 0.01 m secundaria)
    const ground = new THREE.Mesh(
      new THREE.PlaneGeometry(4, 4),
      new THREE.MeshStandardMaterial({ color: 0x0f172a, roughness: 0.92, metalness: 0.05 })
    );
    ground.rotation.x = -Math.PI / 2;
    ground.receiveShadow = true;
    this.scene.add(ground);
    this._envDisposables.push(ground);

    const subGrid = new THREE.GridHelper(2.0, 200, 0x1e293b, 0x172033);
    subGrid.position.y = 0.0001;
    this.scene.add(subGrid);
    this._envDisposables.push(subGrid);

    const mainGrid = new THREE.GridHelper(2.0, 20, 0x38bdf8, 0x26354d);
    mainGrid.position.y = 0.0002;
    this.scene.add(mainGrid);
    this._envDisposables.push(mainGrid);

    // Ejes de referencia (10 cm)
    this.axesHelper = new THREE.AxesHelper(0.10);
    this.axesHelper.position.y = 0.0004;
    this.axesHelper.visible = false;
    this.scene.add(this.axesHelper);
    this._envDisposables.push(this.axesHelper);

    // Modelo articulado
    this.rig = createExcavatorRig();
    this.scene.add(this.rig.root);
    this._syncRigFromState();

    if (typeof ResizeObserver !== "undefined") {
      this._resizeObserver = new ResizeObserver(() => this.resize());
      this._resizeObserver.observe(this.container);
    }

    if (typeof window !== "undefined") {
      this._onWindowResize = () => this.resize();
      this._onOrientationChange = () => {
        window.requestAnimationFrame(() => this.resize());
        if (this._orientationTimer) {
          clearTimeout(this._orientationTimer);
        }
        this._orientationTimer = setTimeout(() => {
          this._orientationTimer = null;
          this.resize();
        }, 140);
      };
      window.addEventListener("resize", this._onWindowResize);
      window.addEventListener("orientationchange", this._onOrientationChange);
      window.screen?.orientation?.addEventListener?.("change", this._onOrientationChange);
      window.requestAnimationFrame(() => this.resize());
    }

    return this.getTelemetry({ includeEnvelope: Boolean(this.onTelemetry) });
  }

  resize() {
    if (!this.renderer || !this.camera || !this.container) return;
    const rect = this.container.getBoundingClientRect();
    const width = Math.round(rect.width || this.container.clientWidth || 0);
    const height = Math.round(rect.height || this.container.clientHeight || 0);
    if (width < 10 || height < 10) return;
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    this.camera.aspect = width / height;
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(width, height, false);
    if (this.scene) {
      this.renderer.render(this.scene, this.camera);
    }
  }

  start() {
    if (this.rafId !== null) return;
    this.lastFrameMs = performance.now();
    const loop = (nowMs) => {
      this.rafId = window.requestAnimationFrame(loop);
      const dtSec = Math.min(0.05, Math.max(0, (nowMs - this.lastFrameMs) / 1000));
      this.lastFrameMs = nowMs;

      this.fpsAccum += dtSec;
      this.fpsFrames += 1;
      if (this.fpsAccum >= 0.4) {
        this.fpsValue = Math.round(this.fpsFrames / this.fpsAccum);
        this.fpsAccum = 0;
        this.fpsFrames = 0;
      }

      stepTwinKinematics(this.state, dtSec);
      this._syncRigFromState();

      this.controls?.update();
      this.renderer.render(this.scene, this.camera);
      if (this.onTelemetry) {
        this.onTelemetry(this.getTelemetry());
      }
    };
    this.rafId = window.requestAnimationFrame(loop);
  }

  stop() {
    if (this.rafId !== null) {
      window.cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
  }

  applyCommand(code, { userInteraction = true } = {}) {
    if (userInteraction) {
      this._audioArmedByUser = true;
    }
    const res = applyCommandToState(this.state, code);
    this._syncRigFromState();
    this._syncAudio();
    return res;
  }

  setJointAngles({ turretDeg, boomDeg, stickDeg, bucketDeg }) {
    if (Number.isFinite(turretDeg)) {
      this.state.turretDeg = clamp(
        turretDeg,
        PIVOT_SPECS.turret_pivot.minDeg,
        PIVOT_SPECS.turret_pivot.maxDeg
      );
    }
    if (Number.isFinite(boomDeg) || Number.isFinite(stickDeg) || Number.isFinite(bucketDeg)) {
      this.state.armCoupled = false;
      this.state.activeMotionCode = COMMAND_CODES.PARAR;
      if (Number.isFinite(boomDeg)) {
        this.state.boomDeg = clamp(boomDeg, PIVOT_SPECS.boom_pivot.minDeg, PIVOT_SPECS.boom_pivot.maxDeg);
      }
      if (Number.isFinite(stickDeg)) {
        this.state.stickDeg = clamp(stickDeg, PIVOT_SPECS.stick_pivot.minDeg, PIVOT_SPECS.stick_pivot.maxDeg);
      }
      if (Number.isFinite(bucketDeg)) {
        this.state.bucketDeg = clamp(bucketDeg, PIVOT_SPECS.bucket_pivot.minDeg, PIVOT_SPECS.bucket_pivot.maxDeg);
      }
    }
    this._syncRigFromState();
  }

  setCoupledArmLift(armLift) {
    const angles = computeCoupledArmAngles(armLift);
    this.state.armCoupled = true;
    this.state.armLift = angles.armLift;
    this.state.boomDeg = angles.boomDeg;
    this.state.stickDeg = angles.stickDeg;
    this.state.bucketDeg = angles.bucketDeg;
    this._syncRigFromState();
  }

  resetPose() {
    this.state = createInitialTwinState();
    this._syncRigFromState();
    this._syncAudio();
    this.setCameraPreset("iso");
  }

  /**
   * Sincroniza estado cinemático externo (sin bucle propio, usado por twin-motion.js).
   */
  syncExternalState(externalState, { audioArmed = null } = {}) {
    if (externalState && typeof externalState === "object") {
      Object.assign(this.state, externalState);
    }
    if (audioArmed !== null) {
      this._audioArmedByUser = Boolean(audioArmed);
    }
    this._syncRigFromState();
    this._syncAudio();
  }

  /**
   * Renderiza un único cuadro con OrbitControls actualizados.
   */
  renderOnce(fpsValue = null) {
    if (Number.isFinite(fpsValue)) {
      this.fpsValue = Math.round(fpsValue);
    }
    this.controls?.update();
    if (this.renderer && this.scene && this.camera) {
      this.renderer.render(this.scene, this.camera);
    }
  }

  resetCamera(preset = "iso") {
    this.setCameraPreset(preset);
  }

  setCameraPreset(preset = "iso") {
    if (!this.camera || !this.controls) return;
    const cx = this.state.chassisX;
    const cz = this.state.chassisZ;
    const target = new THREE.Vector3(cx, 0.036, cz + 0.02);

    const offsets = {
      iso: new THREE.Vector3(0.18, 0.14, 0.20),
      front: new THREE.Vector3(0.0, 0.07, 0.25),
      back: new THREE.Vector3(0.0, 0.07, -0.25),
      left: new THREE.Vector3(0.24, 0.07, 0.02),
      right: new THREE.Vector3(-0.24, 0.07, 0.02),
      top: new THREE.Vector3(0.0, 0.28, 0.021)
    };
    const off = offsets[preset] || offsets.iso;
    this.camera.position.copy(target).add(off);
    this.controls.target.copy(target);
    this.controls.update();
  }

  setDebugOptions({ axes, pivots, wireframe } = {}) {
    if (axes !== undefined && this.axesHelper) {
      this.axesHelper.visible = Boolean(axes);
    }
    if (pivots !== undefined && this.rig) {
      this.rig.setPivotMarkersVisible(Boolean(pivots));
    }
    if (wireframe !== undefined && this.rig) {
      this.rig.setWireframe(Boolean(wireframe));
    }
  }

  getTelemetry({ includeEnvelope = true } = {}) {
    const envelope = includeEnvelope && this.rig ? this.rig.measureEnvelope() : null;
    return {
      ...this.state,
      fps: this.fpsValue,
      envelope
    };
  }

  _syncRigFromState() {
    if (!this.rig) return;
    const { chassis } = this.rig.parts;
    chassis.position.set(this.state.chassisX, 0, this.state.chassisZ);
    chassis.rotation.y = degToRad(this.state.chassisYawDeg);

    this.rig.updateTracks(this.state.trackOffsetLeft, this.state.trackOffsetRight);
    this.rig.setJointAngles({
      turretDeg: this.state.turretDeg,
      boomDeg: this.state.boomDeg,
      stickDeg: this.state.stickDeg,
      bucketDeg: this.state.bucketDeg
    });
    this.rig.setPowerLightVisuals(this.state.powered, this.state.lightsOn);

    if (this.dirLight) {
      this.dirLight.position.set(this.state.chassisX + 0.25, 0.42, this.state.chassisZ + 0.22);
      this.dirLight.target.position.set(this.state.chassisX, 0.02, this.state.chassisZ);
      this.dirLight.target.updateMatrixWorld();
    }
  }

  _syncAudio() {
    if (!this.audio || !this._audioArmedByUser) return;
    this.audio.sync(this.state.powered && this.state.soundEnabled);
  }

  dispose() {
    this.stop();
    if (this._orientationTimer) {
      clearTimeout(this._orientationTimer);
      this._orientationTimer = null;
    }
    if (typeof window !== "undefined") {
      if (this._onWindowResize) {
        window.removeEventListener("resize", this._onWindowResize);
        this._onWindowResize = null;
      }
      if (this._onOrientationChange) {
        window.removeEventListener("orientationchange", this._onOrientationChange);
        window.screen?.orientation?.removeEventListener?.("change", this._onOrientationChange);
        this._onOrientationChange = null;
      }
    }
    if (this._resizeObserver) {
      this._resizeObserver.disconnect();
      this._resizeObserver = null;
    }
    this.controls?.dispose();
    if (Array.isArray(this._envDisposables)) {
      for (const obj of this._envDisposables) {
        if (!obj) continue;
        this.scene?.remove(obj);
        if (obj.geometry && typeof obj.geometry.dispose === "function") {
          obj.geometry.dispose();
        }
        if (obj.material) {
          if (Array.isArray(obj.material)) {
            obj.material.forEach((mat) => mat?.dispose?.());
          } else if (typeof obj.material.dispose === "function") {
            obj.material.dispose();
          }
        }
        if (typeof obj.dispose === "function") {
          obj.dispose();
        }
      }
      this._envDisposables = [];
    }
    this.axesHelper = null;
    this.rig?.dispose();
    this.audio?.dispose();
    this.renderer?.dispose();
  }
}
