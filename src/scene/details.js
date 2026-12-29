import * as THREE from 'three';

export function installNightEnvironment(renderer, scene) {
  const environment = new THREE.Scene();
  environment.background = new THREE.Color(0x0c1828);
  const additions = [];
  const addCard = (width, height, color, position, rotation = [0, 0, 0]) => {
    const geometry = new THREE.PlaneGeometry(width, height);
    const material = new THREE.MeshBasicMaterial({ color, side: THREE.DoubleSide });
    const card = new THREE.Mesh(geometry, material);
    card.position.fromArray(position);
    card.rotation.set(...rotation);
    environment.add(card);
    additions.push(card);
  };
  addCard(28, 16, new THREE.Color(0x5a718b).multiplyScalar(0.7), [0, 14, 0], [Math.PI / 2, 0, 0]);
  addCard(36, 3, new THREE.Color(0x8793a3).multiplyScalar(0.85), [0, 2, -18]);
  addCard(2, 5, new THREE.Color(0xb9cee2).multiplyScalar(1.1), [10, 8, -8]);
  const generator = new THREE.PMREMGenerator(renderer);
  const target = generator.fromScene(environment, 0.06);
  scene.environment = target.texture;
  scene.environmentIntensity = 0.22;
  generator.dispose();
  additions.forEach((card) => { card.geometry.dispose(); card.material.dispose(); });
  return target;
}

export function createContactShadows() {
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = 128;
  const context = canvas.getContext('2d');
  if (!context) return new THREE.Group();
  const gradient = context.createRadialGradient(64, 64, 5, 64, 64, 64);
  gradient.addColorStop(0, 'rgba(0,4,10,0.65)');
  gradient.addColorStop(0.55, 'rgba(0,4,10,0.3)');
  gradient.addColorStop(1, 'rgba(0,4,10,0)');
  context.fillStyle = gradient;
  context.fillRect(0, 0, 128, 128);
  const texture = new THREE.CanvasTexture(canvas);
  const geometry = new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2);
  const material = new THREE.MeshBasicMaterial({ map: texture, transparent: true, depthWrite: false, toneMapped: false });
  const shadows = [
    [-6.8, 0.022, -5.4, 8.5, 6.8],
    [2.2, 0.022, -3, 4.8, 3.1],
    [6.4, 0.022, 7.6, 7.2, 7.2],
    [-2.8, 0.022, -4.8, 1.8, 1.8],
  ];
  const mesh = new THREE.InstancedMesh(geometry, material, shadows.length);
  const matrix = new THREE.Matrix4();
  shadows.forEach(([x, y, z, sx, sz], index) => {
    matrix.makeScale(sx, 1, sz).setPosition(x, y, z);
    mesh.setMatrixAt(index, matrix);
  });
  mesh.instanceMatrix.needsUpdate = true;
  mesh.computeBoundingSphere();
  return mesh;
}

export function linkPuddleReflection(water, puddle) {
  if (!water || !puddle) return;
  const material = puddle.material;
  material.transparent = true;
  material.depthWrite = false;
  material.onBeforeCompile = (shader) => {
    shader.uniforms.puddleMirror = water.material.uniforms.mirrorSampler;
    shader.uniforms.puddleMatrix = water.material.uniforms.textureMatrix;
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nuniform mat4 puddleMatrix;\nvarying vec4 vPuddleMirror;')
      .replace('#include <worldpos_vertex>', '#include <worldpos_vertex>\nvPuddleMirror = puddleMatrix * vec4(worldPosition.xyz, 1.0);');
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', '#include <common>\nuniform sampler2D puddleMirror;\nvarying vec4 vPuddleMirror;')
      .replace('#include <opaque_fragment>', `
        vec2 reflectionUv = vPuddleMirror.xy / vPuddleMirror.w;
        vec3 sceneReflection = texture2D(puddleMirror, reflectionUv).rgb;
        float waterFresnel = pow(1.0 - clamp(dot(normalize(normal), normalize(vViewPosition)), 0.0, 1.0), 2.0);
        outgoingLight = mix(outgoingLight, sceneReflection, 0.32 + waterFresnel * 0.58);
        diffuseColor.a *= smoothstep(0.1, 0.65, dot(vColor, vec3(0.2126, 0.7152, 0.0722)));
        #include <opaque_fragment>
      `);
  };
  material.customProgramCacheKey = () => 'prom-puddle-reflection';
  material.needsUpdate = true;

  const renderReflection = water.onBeforeRender;
  water.onBeforeRender = function (renderer, scene, camera) {
    const visible = puddle.visible;
    puddle.visible = false;
    try {
      renderReflection.call(this, renderer, scene, camera);
    } finally {
      puddle.visible = visible;
    }
  };
}
