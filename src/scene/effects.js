import * as THREE from 'three';
import { Water } from 'three/addons/objects/Water.js';
import { assetUrl } from '../config.js';

function randomGenerator(seed) {
  return () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed / 4294967296;
  };
}

function makeWaterNormals() {
  const size = 256;
  const random = randomGenerator(20261227);
  const bands = [[2, 4, 5], [4, 8, 10], [8, 15, 11], [15, 26, 10], [26, 44, 8]];
  const waves = [];
  const used = new Set();
  for (const [r0, r1, count] of bands) {
    for (let j = 0; j < count; j++) {
      let kx = 0;
      let ky = 0;
      let key = '';
      for (let tries = 0; tries < 24; tries++) {
        const r = r0 + ((r1 - r0) * (j + random())) / count;
        const angle = Math.PI / 2 - (random() >= 0.42 ? (random() + random() + random() - 1.5) * 0.45 : (random() * 2 - 1) * 1.9);
        kx = Math.round(r * Math.cos(angle));
        ky = Math.round(r * Math.sin(angle));
        key = `${kx}:${ky}`;
        if ((kx || ky) && !used.has(key)) break;
      }
      used.add(key);
      waves.push([kx, ky, Math.pow(Math.hypot(kx, ky), -1.55), random() * Math.PI * 2]);
    }
  }

  const count = size * size;
  const gx = new Float32Array(count);
  const gy = new Float32Array(count);
  const k2 = (Math.PI * 2) / size;
  let meanX = 0;
  let meanY = 0;
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      let sx = 0;
      let sy = 0;
      for (let w = 0; w < waves.length; w++) {
        const wave = waves[w];
        const c = wave[2] * Math.cos((wave[0] * x + wave[1] * y) * k2 + wave[3]);
        sx += c * wave[0];
        sy += c * wave[1];
      }
      const i = y * size + x;
      gx[i] = sx;
      gy[i] = sy;
      meanX += sx;
      meanY += sy;
    }
  }
  meanX /= count;
  meanY /= count;
  let variance = 0;
  for (let i = 0; i < count; i++) variance += (gx[i] - meanX) ** 2 + (gy[i] - meanY) ** 2;
  const scale = 0.44 / Math.sqrt(variance / (2 * count));

  const data = new Uint8Array(count * 4);
  for (let i = 0; i < count; i++) {
    const nx = -(gx[i] - meanX) * scale;
    const ny = -(gy[i] - meanY) * scale;
    const invLen = 1 / Math.sqrt(nx * nx + ny * ny + 1);
    data[i * 4] = Math.round((nx * invLen * 0.5 + 0.5) * 255);
    data[i * 4 + 1] = Math.round((ny * invLen * 0.5 + 0.5) * 255);
    data[i * 4 + 2] = Math.round((invLen * 0.5 + 0.5) * 255);
    data[i * 4 + 3] = 255;
  }
  const texture = new THREE.DataTexture(data, size, size);
  texture.wrapS = texture.wrapT = THREE.RepeatWrapping;
  texture.magFilter = THREE.LinearFilter;
  texture.minFilter = THREE.LinearMipmapLinearFilter;
  texture.generateMipmaps = true;
  texture.needsUpdate = true;
  return texture;
}

const riverFragmentShader = /* glsl */`
  uniform sampler2D mirrorSampler;
  uniform float alpha;
  uniform float time;
  uniform float size;
  uniform float distortionScale;
  uniform sampler2D normalSampler;
  uniform vec3 sunColor;
  uniform vec3 sunDirection;
  uniform vec3 eye;
  uniform vec3 waterColor;
  uniform float cameraMotion;
  uniform float reflectionLodBias;
  uniform vec2 mirrorTexel;

  varying vec4 mirrorCoord;
  varying vec4 worldPosition;

  float waterHash( vec2 p ) {
    vec3 p3 = fract( vec3( p.xyx ) * 0.1031 );
    p3 += dot( p3, p3.yzx + 33.33 );
    return fract( ( p3.x + p3.y ) * p3.z );
  }

  vec3 waterNoiseD( vec2 p ) {
    vec2 i = floor( p );
    vec2 f = fract( p );
    vec2 u = f * f * f * ( f * ( f * 6.0 - 15.0 ) + 10.0 );
    vec2 du = 30.0 * f * f * ( f * ( f - 2.0 ) + 1.0 );
    float a = waterHash( i );
    float b = waterHash( i + vec2( 1.0, 0.0 ) );
    float c = waterHash( i + vec2( 0.0, 1.0 ) );
    float d = waterHash( i + vec2( 1.0, 1.0 ) );
    float k1 = b - a;
    float k2 = c - a;
    float k4 = a - b - c + d;
    return vec3( a + k1 * u.x + k2 * u.y + k4 * u.x * u.y, du * vec2( k1 + k4 * u.y, k2 + k4 * u.x ) );
  }

  vec2 swellSlope( vec2 p, float invLam, float ang, vec2 drift, float amp ) {
    float c = cos( ang );
    float s = sin( ang );
    vec3 n = waterNoiseD( vec2( c * p.x - s * p.y, s * p.x + c * p.y ) * invLam + drift * time );
    return vec2( -c * n.y - s * n.z, s * n.y - c * n.z ) * ( invLam * amp );
  }

  vec2 detailSlope( vec2 p, float invTile, float ang, vec2 drift, float lod ) {
    float c = cos( ang );
    float s = sin( ang );
    vec2 uv = vec2( c * p.x - s * p.y, s * p.x + c * p.y ) * invTile + drift * time;
    vec2 g = textureLod( normalSampler, uv, lod ).xy * 2.0 - 1.0;
    return vec2( c * g.x + s * g.y, -s * g.x + c * g.y );
  }

  void sunLight( const vec3 surfaceNormal, const vec3 eyeDirection, float shiny, float spec, float diffuse, inout vec3 diffuseColor, inout vec3 specularColor ) {
    vec3 reflection = reflect( - sunDirection, surfaceNormal );
    float direction = max( 0.0, dot( eyeDirection, reflection ) );
    specularColor += pow( direction, shiny ) * sunColor * spec;
    diffuseColor += max( dot( sunDirection, surfaceNormal ), 0.0 ) * sunColor * diffuse;
  }

  #include <common>
  #include <packing>
  #include <bsdfs>
  #include <fog_pars_fragment>
  #include <logdepthbuf_pars_fragment>
  #include <lights_pars_begin>
  #include <shadowmap_pars_fragment>
  #include <shadowmask_pars_fragment>

  void main() {
    #include <logdepthbuf_fragment>
    vec3 worldToEye = eye - worldPosition.xyz;
    float invDistance = inversesqrt( dot( worldToEye, worldToEye ) );
    vec3 eyeDirection = worldToEye * invDistance;
    float dist = 1.0 / invDistance;
    float farFade = smoothstep( 32.0, 135.0, dist );
    float reflFar = smoothstep( 11.0, 52.0, dist );

    vec2 p = worldPosition.xz * size;
    vec2 swell = swellSlope( p, 1.0 / 105.0, 0.35, vec2( 0.011, 0.012 ), 0.9 )
      + swellSlope( p, 1.0 / 56.0, 1.18, vec2( -0.024, 0.023 ), 0.55 )
      + swellSlope( p, 1.0 / 31.0, 2.1, vec2( 0.05, -0.044 ), 0.32 );
    vec2 tap0 = detailSlope( p, 1.0 / 34.0, 0.08, vec2( 0.048, 0.038 ), 1.2 ) * mix( 0.42, 0.25, farFade );
    vec2 tap1 = detailSlope( p, 1.0 / 19.0, -0.55, vec2( -0.09, 0.08 ), 0.6 ) * mix( 0.32, 0.07, farFade );
    vec2 detail = tap0 + tap1;

    vec2 optSlope = swell * 2.6 + ( detail * 0.4 + tap1 * 0.35 ) * 0.55;
    vec3 surfaceNormal = normalize( vec3( optSlope.x, 1.0, optSlope.y ) );
    vec2 reflSlope = swell * mix( 1.6, 0.9, reflFar ) + detail * ( 0.06 * ( 1.0 - farFade ) );
    vec3 reflNormal = normalize( vec3( reflSlope.x, 1.0, reflSlope.y ) );

    vec3 diffuseLight = vec3( 0.0 );
    vec3 specularLight = vec3( 0.0 );
    sunLight( surfaceNormal, eyeDirection, 48.0, 0.14, 0.12, diffuseLight, specularLight );
    specularLight *= mix( 1.0, 0.35, reflFar ) * ( 1.0 - 0.3 * cameraMotion );

    vec2 rippleSlope = swell + detail * 0.03;
    vec2 viewRightXZ = normalize( vec2( viewMatrix[ 0 ][ 0 ], viewMatrix[ 2 ][ 0 ] ) );
    vec2 toViewerXZ = vec2( -viewRightXZ.y, viewRightXZ.x );
    vec2 distortion = vec2(
      -dot( rippleSlope, viewRightXZ ) * 0.055,
      -dot( rippleSlope, toViewerXZ ) * 0.42
    ) * distortionScale * mix( 1.0, 0.3, reflFar ) * ( 1.0 - 0.25 * cameraMotion );
    distortion = clamp( distortion, vec2( -0.006, -0.032 ), vec2( 0.006, 0.032 ) );

    vec2 mirrorUv = mirrorCoord.xy / mirrorCoord.w + distortion;
    float lod = clamp( mix( 1.7, 2.1, reflFar ) + reflectionLodBias + cameraMotion * mix( 0.3, 0.45, reflFar ), 1.0, 2.6 );
    vec2 mipTexel = mirrorTexel * exp2( lod );
    vec2 stepH = vec2( mipTexel.x * ( 0.7 + 0.25 * reflFar + 0.4 * cameraMotion ), 0.0 );
    vec2 stepV = vec2( 0.0, mipTexel.y * ( 1.15 + 0.45 * reflFar + 0.45 * cameraMotion ) );
    vec2 uvMin = vec2( 0.003 );
    vec2 uvMax = vec2( 0.997 );
    vec3 reflectionSample = textureLod( mirrorSampler, clamp( mirrorUv, uvMin, uvMax ), lod ).rgb * 0.32
      + textureLod( mirrorSampler, clamp( mirrorUv + stepV, uvMin, uvMax ), lod ).rgb * 0.22
      + textureLod( mirrorSampler, clamp( mirrorUv - stepV, uvMin, uvMax ), lod ).rgb * 0.22
      + textureLod( mirrorSampler, clamp( mirrorUv + stepH, uvMin, uvMax ), lod ).rgb * 0.11
      + textureLod( mirrorSampler, clamp( mirrorUv - stepH, uvMin, uvMax ), lod ).rgb * 0.11;

    float theta = max( dot( eyeDirection, surfaceNormal ), 0.0 );
    float reflTheta = max( dot( eyeDirection, reflNormal ), 0.0 );
    float oneMinusTheta = 1.0 - reflTheta;
    float oneMinusTheta2 = oneMinusTheta * oneMinusTheta;
    float reflectance = 0.02 + 0.98 * ( oneMinusTheta2 * oneMinusTheta2 * oneMinusTheta );
    vec3 scatter = waterColor * ( 1.2 + 2.4 * theta );
    float shadowMask = getShadowMask();
    vec3 albedo = mix( ( diffuseLight * 0.22 + scatter ) * shadowMask, reflectionSample * 0.68 + specularLight * shadowMask, reflectance );
    vec3 outgoingLight = albedo;
    gl_FragColor = vec4( outgoingLight, alpha );

    #include <tonemapping_fragment>
    #include <colorspace_fragment>
    #include <fog_fragment>
  }
`;

export function createRiver({ coarse = false } = {}) {
  const mirrorSize = coarse ? 256 : 1024;
  const water = new Water(new THREE.PlaneGeometry(620, 360), {
    textureWidth: mirrorSize,
    textureHeight: mirrorSize,
    waterNormals: makeWaterNormals(),
    sunDirection: new THREE.Vector3(-0.35, 0.75, 0.2).normalize(),
    sunColor: 0x6d8294,
    waterColor: 0x0b171e,
    distortionScale: 1.0,
    fog: true,
  });
  water.rotation.x = -Math.PI / 2;
  water.position.set(0, -0.24, -156);
  water.material.uniforms.size.value = 1.0;
  water.material.uniforms.cameraMotion = { value: 0 };
  water.material.uniforms.reflectionLodBias = { value: coarse ? 0.2 : 0 };
  water.material.uniforms.mirrorTexel = { value: new THREE.Vector2(1 / mirrorSize, 1 / mirrorSize) };
  water.material.fragmentShader = riverFragmentShader;
  water.material.needsUpdate = true;

  const mirrorTexture = water.material.uniforms.mirrorSampler.value;
  mirrorTexture.generateMipmaps = true;
  mirrorTexture.minFilter = THREE.LinearMipmapLinearFilter;
  mirrorTexture.needsUpdate = true;

  const renderReflection = water.onBeforeRender;
  let mirrorReady = false;
  let hasPrevView = false;
  let lastMotionTime = 0;
  let motion = 0;
  let motionEnabled = true;
  const prevView = new THREE.Matrix4();
  water.onBeforeRender = function (renderer, scene, camera) {
    const view = camera.matrixWorldInverse;
    const now = performance.now();
    const dt = lastMotionTime ? THREE.MathUtils.clamp((now - lastMotionTime) * 0.001, 0.001, 0.1) : 1 / 60;
    let target = 0;
    if (hasPrevView) {
      const a = view.elements;
      const b = prevView.elements;
      const trace = a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
        + a[4] * b[4] + a[5] * b[5] + a[6] * b[6]
        + a[8] * b[8] + a[9] * b[9] + a[10] * b[10];
      const angle = Math.acos(THREE.MathUtils.clamp((trace - 1) * 0.5, -1, 1));
      target = Math.min(1, (angle / dt) * 0.45);
    }
    hasPrevView = true;
    lastMotionTime = now;
    prevView.copy(view);
    motion = motionEnabled ? THREE.MathUtils.damp(motion, target, target > motion ? 18 : 6, dt) : 0;
    water.material.uniforms.cameraMotion.value = motion;

    renderReflection.call(this, renderer, scene, camera);

    if (!mirrorReady) {
      mirrorReady = true;
      const texture = water.material.uniforms.mirrorSampler.value;
      if (texture) {
        texture.generateMipmaps = true;
        texture.minFilter = THREE.LinearMipmapLinearFilter;
        texture.needsUpdate = true;
      }
    }
  };

  const mistCanvas = document.createElement('canvas');
  mistCanvas.width = 256;
  mistCanvas.height = 64;
  const context = mistCanvas.getContext('2d');
  const mist = new THREE.Group();
  if (context) {
    context.translate(128, 32);
    context.scale(1, 0.25);
    const gradient = context.createRadialGradient(0, 0, 0, 0, 0, 128);
    gradient.addColorStop(0, 'rgba(150,175,198,0.2)');
    gradient.addColorStop(0.5, 'rgba(115,142,166,0.075)');
    gradient.addColorStop(1, 'rgba(80,110,140,0)');
    context.fillStyle = gradient;
    context.fillRect(-128, -128, 256, 256);
    const mistTexture = new THREE.CanvasTexture(mistCanvas);
    const random = randomGenerator(38);
    for (let i = 0; i < 9; i++) {
      const baseOpacity = 0.045 + random() * 0.03;
      const sprite = new THREE.Sprite(new THREE.SpriteMaterial({
        map: mistTexture,
        color: 0x7b94aa,
        opacity: baseOpacity,
        transparent: true,
        depthWrite: false,
        fog: true,
      }));
      sprite.position.set((random() - 0.5) * 150, 0.15 + random() * 0.85, -22 - random() * 105);
      sprite.scale.set(24 + random() * 30, 1.2 + random() * 1.4, 1);
      sprite.userData.originX = sprite.position.x;
      sprite.userData.phase = random() * Math.PI * 2;
      sprite.userData.baseOpacity = baseOpacity;
      mist.add(sprite);
    }
  }

  return {
    group: new THREE.Group().add(water, mist),
    water,
    update(delta, elapsed, reducedMotion) {
      motionEnabled = !reducedMotion;
      if (reducedMotion) return;
      water.material.uniforms.time.value += delta * 0.24;
      mist.children.forEach((sprite) => {
        sprite.position.x = sprite.userData.originX + Math.sin(elapsed * 0.035 + sprite.userData.phase) * 5;
        sprite.material.opacity = sprite.userData.baseOpacity * (0.8 + 0.2 * Math.sin(elapsed * 0.08 + sprite.userData.phase));
      });
    },
  };
}

function fallbackSky() {
  const canvas = document.createElement('canvas');
  canvas.width = 1024;
  canvas.height = 512;
  const context = canvas.getContext('2d');
  if (!context) return null;
  const gradient = context.createLinearGradient(0, 0, 0, 512);
  gradient.addColorStop(0, '#101f36');
  gradient.addColorStop(0.55, '#14273f');
  gradient.addColorStop(1, '#071321');
  context.fillStyle = gradient;
  context.fillRect(0, 0, 1024, 512);
  const random = randomGenerator(2048);
  for (let i = 0; i < 75; i++) {
    const x = random() * 1024;
    const y = random() * 350;
    const radius = 35 + random() * 120;
    const cloud = context.createRadialGradient(x, y, 0, x, y, radius);
    cloud.addColorStop(0, `rgba(70,91,120,${0.025 + random() * 0.05})`);
    cloud.addColorStop(1, 'rgba(10,22,38,0)');
    context.fillStyle = cloud;
    context.fillRect(x - radius, y - radius, radius * 2, radius * 2);
  }
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  return texture;
}

export function createSky({ manager } = {}) {
  const fallback = fallbackSky();
  const material = new THREE.MeshBasicMaterial({
    map: fallback,
    color: fallback ? 0xffffff : 0x14273f,
    fog: false,
    depthWrite: false,
  });
  new THREE.TextureLoader(manager).load(assetUrl('sky.webp'), (texture) => {
    texture.colorSpace = THREE.SRGBColorSpace;
    texture.anisotropy = 4;
    material.map = texture;
    material.color.setHex(0xffffff);
    material.needsUpdate = true;
    fallback?.dispose();
  });
  const sky = new THREE.Mesh(new THREE.PlaneGeometry(900, 506.25), material);
  sky.position.set(0, 105, -360);
  sky.renderOrder = -10;
  return sky;
}

export function createSnow({ coarse = false } = {}) {
  const count = coarse ? 520 : 980;
  const random = randomGenerator(1227);
  const positions = new Float32Array(count * 3);
  const sizes = new Float32Array(count);
  const speeds = new Float32Array(count);
  const phases = new Float32Array(count);
  for (let i = 0; i < count; i++) {
    positions[i * 3] = (random() - 0.5) * 120;
    positions[i * 3 + 1] = random() * 36;
    positions[i * 3 + 2] = 24 - random() * 80;
    sizes[i] = 0.65 + random() * 1.45;
    speeds[i] = 0.65 + random() * 1.25;
    phases[i] = random() * Math.PI * 2;
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geometry.setAttribute('aSize', new THREE.BufferAttribute(sizes, 1));
  geometry.setAttribute('aSpeed', new THREE.BufferAttribute(speeds, 1));
  geometry.setAttribute('aPhase', new THREE.BufferAttribute(phases, 1));
  const material = new THREE.ShaderMaterial({
    uniforms: {
      uTime: { value: 0 },
      uPixelRatio: { value: Math.min(window.devicePixelRatio, 2) },
    },
    vertexShader: `
      attribute float aSize;
      attribute float aSpeed;
      attribute float aPhase;
      uniform float uTime;
      uniform float uPixelRatio;
      varying float vOpacity;
      void main() {
        vec3 p = position;
        p.y = mod(position.y - uTime * aSpeed + 36.0, 36.0);
        p.x = mod(position.x + 60.0 + uTime * 0.24 + sin(uTime * 0.45 + aPhase) * 0.7, 120.0) - 60.0;
        vec4 mv = modelViewMatrix * vec4(p, 1.0);
        gl_Position = projectionMatrix * mv;
        float depth = max(-mv.z, 0.1);
        float rawSize = aSize * uPixelRatio * (70.0 / depth);
        gl_PointSize = clamp(rawSize, 1.0, 5.5);
        float sizeFade = clamp(rawSize, 0.0, 1.0);
        float fogFade = 1.0 - smoothstep(40.0, 125.0, depth);
        vOpacity = mix(0.2, 0.62, aSize / 2.1) * sizeFade * fogFade * smoothstep(1.8, 5.5, depth);
      }
    `,
    fragmentShader: `
      varying float vOpacity;
      void main() {
        float d = length(gl_PointCoord - 0.5);
        float alpha = (1.0 - smoothstep(0.1, 0.5, d)) * vOpacity;
        if (alpha < 0.015) discard;
        gl_FragColor = vec4(0.42, 0.53, 0.68, alpha);
      }
    `,
    transparent: true,
    depthWrite: false,
    blending: THREE.NormalBlending,
  });
  const points = new THREE.Points(geometry, material);
  points.frustumCulled = false;
  let time = 0;
  return {
    group: points,
    resize(pixelRatio) { material.uniforms.uPixelRatio.value = pixelRatio; },
    update(delta, elapsed, reducedMotion) {
      if (!reducedMotion) time += delta;
      material.uniforms.uTime.value = time;
    },
  };
}
