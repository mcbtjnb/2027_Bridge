import * as THREE from 'three';
import { assetUrl } from '../config.js';

const TAU = Math.PI * 2;
const UP = new THREE.Vector3(0, 1, 0);
const ONE = new THREE.Vector3(1, 1, 1);

const NORMAL_SPIN = { accel: 0.5, cruise: 2.75, decel: 2.85, basePeak: 2.05, maxPeak: 9.5, boost: 0.65 };
const REDUCED_SPIN = { accel: 0.12, cruise: 0.23, decel: 0.65, basePeak: 0.78, maxPeak: 1.0, boost: 0.16 };

function mergeParts(geometries) {
  const parts = geometries.map((geometry) => (geometry.index ? geometry.toNonIndexed() : geometry.clone()));
  const names = ['position', 'normal', 'uv', 'color'].filter((name) => parts.every((geometry) => geometry.attributes[name]));
  const merged = new THREE.BufferGeometry();

  for (const name of names) {
    const itemSize = parts[0].attributes[name].itemSize;
    const length = parts.reduce((sum, geometry) => sum + geometry.attributes[name].array.length, 0);
    const array = new Float32Array(length);
    let offset = 0;
    for (const geometry of parts) {
      const source = geometry.attributes[name].array;
      array.set(source, offset);
      offset += source.length;
    }
    merged.setAttribute(name, new THREE.BufferAttribute(array, itemSize));
  }

  geometries.forEach((geometry) => geometry.dispose());
  parts.forEach((geometry) => geometry.dispose());
  merged.computeBoundingBox();
  merged.computeBoundingSphere();
  return merged;
}

function place(geometry, x = 0, y = 0, z = 0, rx = 0, ry = 0, rz = 0) {
  if (rx) geometry.rotateX(rx);
  if (ry) geometry.rotateY(ry);
  if (rz) geometry.rotateZ(rz);
  geometry.translate(x, y, z);
  return geometry;
}

function ring(radius, tube, y, arc = TAU) {
  return place(new THREE.TorusGeometry(radius, tube, 10, Math.max(24, Math.round(arc * 15)), arc), 0, y, 0, Math.PI / 2);
}

function bar(a, b, radius, segments = 10) {
  const start = new THREE.Vector3(...a);
  const end = new THREE.Vector3(...b);
  const direction = end.clone().sub(start);
  const geometry = new THREE.CylinderGeometry(radius, radius, direction.length(), segments);
  geometry.applyQuaternion(new THREE.Quaternion().setFromUnitVectors(UP, direction.normalize()));
  geometry.translate((a[0] + b[0]) / 2, (a[1] + b[1]) / 2, (a[2] + b[2]) / 2);
  return geometry;
}

function addMesh(parent, geometry, material, castShadow = true, receiveShadow = true) {
  const mesh = new THREE.Mesh(geometry, material);
  mesh.castShadow = castShadow;
  mesh.receiveShadow = receiveShadow;
  parent.add(mesh);
  return mesh;
}

function createMotionTrails(root, rotor, hitProxy) {
  const sources = rotor.children.filter((child) => child.isMesh && child !== hitProxy);
  const layers = Array.from({ length: 3 }, (_, index) => {
    const group = new THREE.Group();
    group.position.copy(rotor.position);
    group.visible = false;
    root.add(group);
    return { group, materials: [], opacity: 0.11 - index * 0.025 };
  });
  for (const source of sources) {
    for (const layer of layers) {
      const material = source.material.clone();
      material.transparent = true;
      material.depthWrite = false;
      material.opacity = 0;
      const mesh = new THREE.Mesh(source.geometry, material);
      mesh.position.copy(source.position);
      mesh.quaternion.copy(source.quaternion);
      mesh.scale.copy(source.scale);
      mesh.castShadow = false;
      mesh.receiveShadow = false;
      layer.group.add(mesh);
      layer.materials.push(material);
    }
  }
  return {
    update(speed, reducedMotion) {
      const strength = reducedMotion ? 0 : THREE.MathUtils.clamp((Math.abs(speed) - 2.8) / 5.5, 0, 1);
      layers.forEach((layer, index) => {
        layer.group.visible = strength > 0.001;
        if (!layer.group.visible) return;
        layer.group.rotation.y = rotor.rotation.y - speed * 0.012 * (index + 1);
        for (const material of layer.materials) material.opacity = layer.opacity * strength;
      });
    },
  };
}

function smoothstep(u) {
  return u * u * (3 - 2 * u);
}

function smoothIntegral(u) {
  return u * u * u - 0.5 * u * u * u * u;
}

function integrateRamp(v0, v1, duration, fromTime, toTime) {
  const u0 = fromTime / duration;
  const u1 = toTime / duration;
  return duration * (v0 * (u1 - u0) + (v1 - v0) * (smoothIntegral(u1) - smoothIntegral(u0)));
}

function createSpinSession(reduced, fromSpeed, boost) {
  const config = reduced ? REDUCED_SPIN : NORMAL_SPIN;
  const peak = boost
    ? Math.min(config.maxPeak, Math.max(config.basePeak, fromSpeed + config.boost))
    : config.basePeak;
  return {
    t: 0,
    reduced,
    fromSpeed: boost ? fromSpeed + (peak - fromSpeed) * 0.45 : fromSpeed,
    peak,
    accel: config.accel,
    cruise: config.cruise,
    decel: config.decel + Math.max(0, peak - config.basePeak) * 0.45,
  };
}

function sessionDuration(session) {
  return session.accel + session.cruise + session.decel;
}

function sessionSpeed(session, time = session.t) {
  const { fromSpeed, peak, accel, cruise, decel } = session;
  if (time < accel && accel > 0) {
    return fromSpeed + (peak - fromSpeed) * smoothstep(time / accel);
  }
  if (time < accel + cruise) return peak;
  const decelTime = Math.min(decel, Math.max(0, time - accel - cruise));
  return peak * (1 - smoothstep(decelTime / decel));
}

function advanceSession(session, delta) {
  let remaining = delta;
  let angle = 0;
  const total = sessionDuration(session);

  while (remaining > 1e-9 && session.t < total - 1e-9) {
    const { t, fromSpeed, peak, accel, cruise, decel } = session;
    let step;
    let integral;

    if (t < accel - 1e-9) {
      const end = Math.min(accel, t + remaining);
      integral = integrateRamp(fromSpeed, peak, accel, t, end);
      step = end - t;
    } else if (t < accel + cruise - 1e-9) {
      const end = Math.min(accel + cruise, t + remaining);
      integral = peak * (end - t);
      step = end - t;
    } else {
      const end = Math.min(total, t + remaining);
      integral = integrateRamp(peak, 0, decel, t - accel - cruise, end - accel - cruise);
      step = end - t;
    }

    angle += integral;
    session.t = Math.min(total, session.t + step);
    remaining -= step;
  }

  return angle;
}

function seatBox(w, h, d, x, y, z, rx = 0, seed = 0) {
  const geometry = place(new THREE.BoxGeometry(w, h, d), x, y, z, rx);
  const uv = geometry.attributes.uv;
  const faces = [[d, h], [d, h], [w, d], [w, d], [w, h], [w, h]];
  for (let f = 0; f < 6; f += 1) {
    const [su, sv] = faces[f];
    for (let i = 0; i < 4; i += 1) {
      const k = f * 4 + i;
      uv.setXY(k, uv.getX(k) * su * 2.4 + seed * 0.37, uv.getY(k) * sv * 2.4 + seed * 0.23);
    }
  }
  return geometry;
}

function arcSeat(innerRadius, outerRadius, startAngle, endAngle, y, thickness = 0.055) {
  const shape = new THREE.Shape();
  shape.absarc(0, 0, outerRadius, startAngle, endAngle, false);
  shape.absarc(0, 0, innerRadius, endAngle, startAngle, true);
  shape.closePath();
  const geometry = new THREE.ExtrudeGeometry(shape, {
    depth: thickness,
    steps: 1,
    bevelEnabled: true,
    bevelThickness: 0.01,
    bevelSize: 0.014,
    bevelSegments: 2,
    curveSegments: 24,
  });
  const uv = geometry.attributes.uv;
  for (let i = 0; i < uv.count; i += 1) uv.setXY(i, uv.getX(i) * 2.4, uv.getY(i) * 2.4);
  return place(geometry, 0, y, 0, -Math.PI / 2);
}

function remapPixels(texture, mapValue) {
  try {
    const image = texture.image;
    if (!image || typeof document === 'undefined') return;
    const canvas = document.createElement('canvas');
    canvas.width = image.naturalWidth || image.width;
    canvas.height = image.naturalHeight || image.height;
    const context = canvas.getContext('2d');
    if (!context || !canvas.width || !canvas.height) return;
    context.drawImage(image, 0, 0);
    const data = context.getImageData(0, 0, canvas.width, canvas.height);
    const pixels = data.data;
    for (let i = 0; i < pixels.length; i += 4) {
      pixels[i] = pixels[i + 1] = pixels[i + 2] = mapValue(pixels[i]);
    }
    context.putImageData(data, 0, 0);
    texture.image = canvas;
    texture.needsUpdate = true;
  } catch {
  }
}

function buildRoundabout(materials) {
  const root = new THREE.Group();
  root.name = 'roundabout';
  root.position.set(6.4, 0, 7.6);
  root.scale.set(0.66, 0.82, 0.66);

  const fixedSteel = [
    place(new THREE.CylinderGeometry(0.98, 1.1, 0.08, 56), 0, 0.04, 0),
    ring(1.04, 0.022, 0.082),
    place(new THREE.CylinderGeometry(0.42, 0.52, 0.1, 40), 0, 0.13, 0),
    place(new THREE.CylinderGeometry(0.16, 0.16, 0.12, 28), 0, 0.22, 0),
  ];
  for (let i = 0; i < 8; i += 1) {
    const angle = (i / 8) * TAU;
    fixedSteel.push(place(new THREE.CylinderGeometry(0.028, 0.028, 0.03, 8), Math.cos(angle) * 0.82, 0.092, Math.sin(angle) * 0.82));
  }
  addMesh(root, mergeParts(fixedSteel), materials.steel);

  const fixedSnow = [
    place(new THREE.CylinderGeometry(0.97, 0.97, 0.014, 32, 1, false, 0.2, 2.2), 0, 0.086, 0),
    place(new THREE.CylinderGeometry(0.97, 0.97, 0.014, 24, 1, false, 3.05, 1.45), 0, 0.086, 0),
  ];
  addMesh(root, mergeParts(fixedSnow), materials.snow, false, true);

  const rotor = new THREE.Group();
  rotor.name = 'roundabout-rotor';
  rotor.position.y = 0.19;
  root.add(rotor);

  const steel = [
    place(new THREE.CylinderGeometry(3.85, 3.82, 0.1, 96), 0, 0.05, 0),
    ring(3.83, 0.065, 0.055),
    ring(3.74, 0.03, 0.012),
    ring(3.56, 0.042, 1.16),
    ring(3.56, 0.026, 0.13),
    place(new THREE.CylinderGeometry(0.25, 0.28, 0.12, 36), 0, 0.06, 0),
    place(new THREE.CylinderGeometry(0.115, 0.12, 1.12, 28), 0, 0.66, 0),
    place(new THREE.CylinderGeometry(0.28, 0.3, 0.045, 32), 0, 0.122, 0),
    place(new THREE.CylinderGeometry(0.14, 0.12, 0.06, 24), 0, 1.22, 0),
    ring(0.21, 0.018, 1.14, TAU),
    ring(0.74, 0.028, 0.88),
    place(new THREE.CylinderGeometry(0.16, 0.34, 0.12, 32), 0, 0.81, 0),
  ];

  for (let i = 0; i < 12; i += 1) {
    const angle = (i / 12) * TAU;
    steel.push(place(new THREE.BoxGeometry(3.2, 0.06, 0.06), Math.cos(angle) * 2.05, 0.005, Math.sin(angle) * 2.05, 0, -angle));
  }
  for (let i = 0; i < 24; i += 1) {
    const angle = ((i + 0.5) / 24) * TAU;
    steel.push(place(new THREE.CylinderGeometry(0.023, 0.023, 1.06, 8), Math.cos(angle) * 3.56, 0.63, Math.sin(angle) * 3.56));
  }
  for (let i = 0; i < 18; i += 1) {
    const angle = (i / 18) * TAU;
    steel.push(place(new THREE.CylinderGeometry(0.02, 0.02, 0.022, 6), Math.cos(angle) * 3.68, 0.11, Math.sin(angle) * 3.68));
  }
  for (let i = 0; i < 3; i += 1) {
    const angle = (i / 3) * TAU;
    steel.push(bar([Math.cos(angle) * 0.1, 1.14, Math.sin(angle) * 0.1], [Math.cos(angle) * 0.21, 1.14, Math.sin(angle) * 0.21], 0.012, 6));
  }

  const sectorColors = [0x4a5b64, 0x5e4442, 0x5d5a49].map((hex) => new THREE.Color(hex));
  const sectors = [];
  const sectorCount = 9;
  const stepAngle = TAU / sectorCount;
  for (let i = 0; i < sectorCount; i += 1) {
    const geometry = new THREE.RingGeometry(0.16, 3.78, 24, 1, 0.18 + i * stepAngle + 0.0045, stepAngle - 0.009);
    place(geometry, 0, 0.103, 0, -Math.PI / 2);
    const color = sectorColors[i % 3];
    const count = geometry.attributes.position.count;
    const colors = new Float32Array(count * 3);
    for (let j = 0; j < count; j += 1) {
      colors[j * 3] = color.r;
      colors[j * 3 + 1] = color.g;
      colors[j * 3 + 2] = color.b;
    }
    geometry.setAttribute('color', new THREE.BufferAttribute(colors, 3));
    sectors.push(geometry);
  }
  addMesh(rotor, mergeParts(sectors), materials.sector, false, true);

  const table = place(new THREE.CylinderGeometry(0.74, 0.74, 0.055, 64), 0, 0.88, 0);
  addMesh(rotor, table, materials.table, true, true);

  const seatParts = [[], [], []];
  const bareParts = [];
  const snowParts = [
    place(new THREE.CylinderGeometry(0.69, 0.69, 0.016, 28, 1, false, 0.25, 2.25), 0, 0.915, 0),
    place(new THREE.CylinderGeometry(0.69, 0.69, 0.016, 24, 1, false, 3.0, 1.95), 0, 0.915, 0),
  ];
  const handrailSnow = [
    [0.12, 0.62],
    [0.95, 0.4],
    [1.88, 0.78],
    [2.75, 0.33],
    [3.5, 0.55],
    [4.42, 0.72],
    [5.35, 0.38],
  ];
  for (const [start, arc] of handrailSnow) {
    const patch = new THREE.TorusGeometry(3.56, 0.024, 6, 22, arc);
    patch.rotateX(Math.PI / 2);
    patch.scale(1, 0.5, 1);
    patch.rotateY(start);
    patch.translate(0, 1.211, 0);
    snowParts.push(patch);
  }

  for (let i = 0; i < 4; i += 1) {
    const angle = Math.PI / 4 + i * (Math.PI / 2);
    seatParts[i % 3].push(arcSeat(2.32, 2.96, angle - 0.48, angle + 0.48, 0.44));
    steel.push(arcSeat(2.4, 2.88, angle - 0.4, angle + 0.4, 0.385, 0.035));

    for (const supportAngle of [angle - 0.3, angle + 0.3]) {
      const x = Math.cos(supportAngle) * 2.64;
      const z = Math.sin(supportAngle) * 2.64;
      steel.push(bar([x, 0.1, z], [x, 0.4, z], 0.026, 8));
      for (const radius of [2.42, 2.86]) {
        bareParts.push(place(
          new THREE.CylinderGeometry(0.014, 0.014, 0.012, 8),
          Math.cos(supportAngle) * radius,
          0.51,
          Math.sin(supportAngle) * radius,
        ));
      }
    }

    const snowStart = angle + (i % 2 === 0 ? 0.04 : -0.32);
    snowParts.push(arcSeat(2.4, 2.88, snowStart, snowStart + 0.22, 0.506, 0.012));
  }

  addMesh(rotor, mergeParts(steel), materials.steel);
  seatParts.forEach((parts, i) => addMesh(rotor, mergeParts(parts), materials.seatVariants[i]));
  addMesh(rotor, mergeParts(bareParts), materials.chain);
  addMesh(rotor, mergeParts(snowParts), materials.snow, false, true);

  const hitProxy = new THREE.Mesh(
    new THREE.CylinderGeometry(3.92, 3.92, 1.42, 32),
    new THREE.MeshBasicMaterial({
      transparent: true,
      opacity: 0,
      depthWrite: false,
      colorWrite: false,
      side: THREE.DoubleSide,
    }),
  );
  hitProxy.name = 'roundabout-hit-proxy';
  hitProxy.visible = true;
  hitProxy.position.y = 0.72;
  hitProxy.castShadow = false;
  hitProxy.receiveShadow = false;
  rotor.add(hitProxy);

  const motionTrails = createMotionTrails(root, rotor, hitProxy);
  return { root, rotor, hitProxy, motionTrails };
}

function buildSwing(materials) {
  const swing = new THREE.Group();
  swing.name = 'swing-set';
  swing.position.set(-15.5, 0, -0.5);
  swing.rotation.y = -0.12;

  const steel = [];
  const seats = [];
  const snow = [];
  const chainMatrices = [];

  for (const x of [-2.45, 2.45]) {
    steel.push(bar([x, 0, 1.28], [x, 3.52, 0.18], 0.066, 12));
    steel.push(bar([x, 0, -1.28], [x, 3.52, -0.18], 0.066, 12));
    steel.push(bar([x, 1.45, 0.79], [x, 1.45, -0.79], 0.04, 10));
    steel.push(bar([x, 3.52, -0.3], [x, 3.52, 0.3], 0.06, 10));
    steel.push(place(new THREE.BoxGeometry(0.28, 0.035, 0.24), x, 0.018, 1.28));
    steel.push(place(new THREE.BoxGeometry(0.28, 0.035, 0.24), x, 0.018, -1.28));
  }

  for (const z of [-0.18, 0.18]) {
    steel.push(bar([-2.88, 3.52, z], [2.88, 3.52, z], 0.082, 14));
  }
  steel.push(bar([0, 3.52, -0.24], [0, 3.52, 0.24], 0.045, 10));

  const linkGeometry = new THREE.TorusGeometry(0.024, 0.0055, 5, 10);
  linkGeometry.scale(1, 1.42, 1);
  const dummy = new THREE.Object3D();
  const direction = new THREE.Vector3();
  const align = new THREE.Quaternion();
  const twist = new THREE.Quaternion();

  for (const seatX of [-1.08, 1.08]) {
    for (const side of [-1, 1]) {
      const hangerX = seatX + side * 0.27;
      steel.push(place(new THREE.BoxGeometry(0.075, 0.12, 0.46), hangerX, 3.47, 0));
      const shackle = new THREE.TorusGeometry(0.032, 0.008, 6, 12);
      shackle.rotateY(Math.PI / 2);
      steel.push(place(shackle, hangerX, 3.36, 0));

      const top = new THREE.Vector3(hangerX, 3.31, 0);
      const bottom = new THREE.Vector3(seatX + side * 0.33, 0.65, 0);
      direction.subVectors(bottom, top);
      const length = direction.length();
      direction.normalize();
      align.setFromUnitVectors(UP, direction);
      const linkCount = Math.round(length / 0.061);

      for (let i = 0; i < linkCount; i += 1) {
        dummy.position.lerpVectors(top, bottom, (i + 0.5) / linkCount);
        twist.setFromAxisAngle(UP, (i % 2) * (Math.PI / 2));
        dummy.quaternion.copy(align).multiply(twist);
        dummy.scale.copy(ONE);
        dummy.updateMatrix();
        chainMatrices.push(dummy.matrix.clone());
      }

      steel.push(bar([hangerX + side * 0.06, 0.65, 0], [seatX + side * 0.36, 0.6, -0.12], 0.012, 6));
      steel.push(bar([hangerX + side * 0.06, 0.65, 0], [seatX + side * 0.36, 0.6, 0.12], 0.012, 6));
    }

    seats.push(seatBox(0.78, 0.055, 0.28, seatX, 0.62, 0, 0, seatX));
    steel.push(place(new THREE.BoxGeometry(0.72, 0.03, 0.045), seatX, 0.585, -0.11));
    steel.push(place(new THREE.BoxGeometry(0.72, 0.03, 0.045), seatX, 0.585, 0.11));
    snow.push(place(new THREE.BoxGeometry(seatX < 0 ? 0.58 : 0.46, 0.018, 0.23), seatX + (seatX < 0 ? -0.05 : 0.08), 0.656, 0.01));
  }

  addMesh(swing, mergeParts(steel), materials.steel);
  addMesh(swing, mergeParts(seats), materials.seat);
  addMesh(swing, mergeParts(snow), materials.snow, false, true);

  const chains = new THREE.InstancedMesh(linkGeometry, materials.chain, chainMatrices.length);
  chainMatrices.forEach((matrix, index) => chains.setMatrixAt(index, matrix));
  chains.instanceMatrix.needsUpdate = true;
  chains.castShadow = true;
  chains.receiveShadow = true;
  chains.computeBoundingSphere();
  swing.add(chains);

  return swing;
}

export function createPlayground({ manager } = {}) {
  const group = new THREE.Group();
  group.name = 'playground';

  const canLoadTextures = typeof document !== 'undefined' && typeof Image !== 'undefined';
  const loadingManager = manager && typeof manager.itemStart === 'function' ? manager : undefined;
  const loader = canLoadTextures ? new THREE.TextureLoader(loadingManager) : null;

  const loadTexture = (file, repeat = 1, srgb = false, remap) => {
    if (!loader) return null;
    const texture = loader.load(assetUrl(`textures/${file}`), (loaded) => {
      if (remap) remapPixels(loaded, remap);
    });
    texture.wrapS = THREE.RepeatWrapping;
    texture.wrapT = THREE.RepeatWrapping;
    texture.repeat.set(repeat, repeat);
    texture.anisotropy = 4;
    if (srgb) texture.colorSpace = THREE.SRGBColorSpace;
    return texture;
  };

  const wearAlbedo = (v) => Math.max(170, Math.min(255, Math.round(224 + (v - 63) * 0.85)));
  const wearRoughness = (v) => Math.max(213, Math.min(255, Math.round(235 + (v - 90) * 1.1)));

  const seatWearMap = loadTexture('aged-metal-color.webp', 1, true, wearAlbedo);
  const seatNormalMap = loadTexture('aged-metal-normal.webp');
  const seatRoughnessMap = loadTexture('aged-metal-roughness.webp', 1, false, wearRoughness);
  const frameNormalMap = loadTexture('aged-metal-normal.webp', 3);
  const aggregateNormalMap = loadTexture('aggregate-normal.webp', 5);

  const materials = {
    steel: new THREE.MeshStandardMaterial({
      color: 0x2c333a,
      metalness: 0.42,
      roughness: 0.56,
      normalMap: frameNormalMap,
      normalScale: new THREE.Vector2(1.6, 1.6),
    }),
    chain: new THREE.MeshStandardMaterial({ color: 0x7c8691, metalness: 0.86, roughness: 0.32 }),
    table: new THREE.MeshStandardMaterial({
      color: 0x465d68,
      metalness: 0.2,
      roughness: 0.6,
      normalMap: frameNormalMap,
      normalScale: new THREE.Vector2(1.4, 1.4),
    }),
    seat: new THREE.MeshPhysicalMaterial({
      color: 0x5f875c,
      metalness: 0,
      roughness: 0.66,
      specularIntensity: 0.32,
      clearcoat: 0.06,
      clearcoatRoughness: 0.85,
      map: seatWearMap,
      normalMap: seatNormalMap,
      normalScale: new THREE.Vector2(2.8, 2.8),
      roughnessMap: seatRoughnessMap,
    }),
    sector: new THREE.MeshStandardMaterial({
      vertexColors: true,
      metalness: 0,
      roughness: 0.93,
      normalMap: aggregateNormalMap,
      normalScale: new THREE.Vector2(1.5, 1.5),
    }),
    snow: new THREE.MeshPhysicalMaterial({ color: 0xb2c2d0, metalness: 0, roughness: 0.98, specularIntensity: 0.1 }),
  };

  materials.seatVariants = [0x405d71, 0x665064, 0x8a8056].map((color) => new THREE.MeshStandardMaterial({
    color,
    metalness: 0.16,
    roughness: 0.66,
    map: seatWearMap,
    normalMap: seatNormalMap,
    normalScale: new THREE.Vector2(1.2, 1.2),
    roughnessMap: seatRoughnessMap,
  }));

  const { root: roundaboutRoot, rotor, motionTrails } = buildRoundabout(materials);
  group.add(roundaboutRoot);
  group.add(buildSwing(materials));

  rotor.userData.interactiveId = 'roundabout';
  rotor.userData.label = '转动转盘';

  let session = null;
  let angularVelocity = 0;
  let lastReducedMotion = false;

  const interactives = [
    {
      id: 'roundabout',
      object: rotor,
      label: '转动转盘',
      action: () => {
        const wasActive = session !== null;
        const fromSpeed = wasActive ? Math.max(angularVelocity, session.peak) : 0;
        session = createSpinSession(lastReducedMotion, fromSpeed, wasActive);
        angularVelocity = sessionSpeed(session);
        if (!wasActive) return '转盘开始旋转';
        const maxPeak = lastReducedMotion ? REDUCED_SPIN.maxPeak : NORMAL_SPIN.maxPeak;
        const rpm = Math.round(session.peak * 60 / TAU);
        return session.peak >= maxPeak ? `转盘保持最高速度 · ${rpm} RPM` : `转盘继续加速 · ${rpm} RPM`;
      },
    },
  ];

  function update(delta, elapsed, reducedMotion) {
    lastReducedMotion = Boolean(reducedMotion);

    if (session && session.reduced !== lastReducedMotion) {
      if (lastReducedMotion) {
        session = { t: 0, reduced: true, fromSpeed: angularVelocity, peak: angularVelocity, accel: 0, cruise: 0, decel: 0.8 };
      } else {
        session = createSpinSession(false, angularVelocity, true);
      }
    }

    const dt = Number.isFinite(delta) ? Math.max(0, delta) : 0;
    if (session && dt > 0) {
      rotor.rotation.y += advanceSession(session, dt);
      if (session.t >= sessionDuration(session) - 1e-9) {
        session = null;
        angularVelocity = 0;
      } else {
        angularVelocity = sessionSpeed(session);
      }
    } else if (!session) {
      angularVelocity = 0;
    }
    motionTrails.update(angularVelocity, lastReducedMotion);
  }

  return { group, interactives, update, isAnimating: () => session !== null };
}
