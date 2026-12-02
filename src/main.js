import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import RAPIER from '@dimforge/rapier3d-compat';
import './style.css';

const $ = (id) => document.getElementById(id);
const ui = {
  best: $('best'), score: $('score'), height: $('height'), accuracy: $('accuracy'),
  status: $('status'), drop: $('drop'), overlay: $('overlay'), start: $('start'),
  restart: $('restart'), camera: $('camera'), toast: $('toast'),
  modalTitle: $('modal-title'), modalCopy: $('modal-copy')
};

const CONFIG = {
  container: { length: 11.8, width: 2.45, height: 2.6, halfL: 5.9, halfW: 1.225, halfH: 1.3 },
  crane: { minX: -8.5, maxX: 8.5, y: 17.5, speed: 5.2 },
  physics: { gravity: -9.81, settleSeconds: 1.7, maxStack: 60 }
};

let renderer, scene, camera, orbit, world, rapier;
let clock = new THREE.Clock();
let playing = false;
let score = 0;
let attempts = 0;
let accuracyTotal = 0;
let best = 0;
let moving = null;
let activeDrop = null;
let placed = [];
let craneTrolley, hoistCable, spreader;
let lastDropAt = 0;
let animationFrame = 0;
let toastTimer = 0;
let floorBody;
let resizeObserver;

const tempVec = new THREE.Vector3();
const boxGeo = new THREE.BoxGeometry(1, 1, 1);

function material(color, roughness = 0.82, metalness = 0.08) {
  return new THREE.MeshStandardMaterial({ color, roughness, metalness });
}

function makeCorrugatedTexture(baseColor) {
  const canvas = document.createElement('canvas');
  canvas.width = 512; canvas.height = 256;
  const c = canvas.getContext('2d');
  c.fillStyle = baseColor; c.fillRect(0, 0, 512, 256);
  const grad = c.createLinearGradient(0, 0, 512, 0);
  grad.addColorStop(0, 'rgba(0,0,0,.18)');
  grad.addColorStop(.12, 'rgba(255,255,255,.08)');
  grad.addColorStop(.5, 'rgba(255,255,255,.02)');
  grad.addColorStop(.88, 'rgba(0,0,0,.13)');
  grad.addColorStop(1, 'rgba(255,255,255,.05)');
  c.fillStyle = grad; c.fillRect(0, 0, 512, 256);
  for (let x = 0; x < 512; x += 12) {
    c.fillStyle = x % 24 === 0 ? 'rgba(0,0,0,.17)' : 'rgba(255,255,255,.10)';
    c.fillRect(x, 0, 3, 256);
    c.fillStyle = 'rgba(0,0,0,.07)'; c.fillRect(x + 3, 0, 2, 256);
  }
  c.fillStyle = 'rgba(8,20,28,.55)'; c.fillRect(14, 15, 115, 25);
  c.fillStyle = '#e4edf0'; c.font = 'bold 13px Arial'; c.fillText('PARUS LOGISTICS', 22, 32);
  c.fillStyle = 'rgba(255,255,255,.62)'; c.font = 'bold 9px Arial'; c.fillText('40 FT · HIGH CUBE', 22, 47);
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = renderer?.capabilities?.getMaxAnisotropy?.() || 4;
  return tex;
}

function makeContainerVisual(colorHex) {
  const group = new THREE.Group();
  const tex = makeCorrugatedTexture(colorHex);
  const bodyMat = new THREE.MeshStandardMaterial({ map: tex, roughness: .78, metalness: .12 });
  const sideMat = material(colorHex, .78, .12);
  const body = new THREE.Mesh(boxGeo, [sideMat, sideMat, sideMat, sideMat, bodyMat, sideMat]);
  body.scale.set(CONFIG.container.length, CONFIG.container.height, CONFIG.container.width);
  body.castShadow = true; body.receiveShadow = true; group.add(body);

  const ribMat = material(new THREE.Color(colorHex).multiplyScalar(.78), .76, .18);
  for (let x = -5.65; x <= 5.66; x += .28) {
    const rib = new THREE.Mesh(new THREE.BoxGeometry(.035, 2.38, .025), ribMat);
    rib.position.set(x, 0, CONFIG.container.width / 2 + .018);
    rib.castShadow = true; group.add(rib);
    const ribBack = rib.clone(); ribBack.position.z = -CONFIG.container.width / 2 - .018; group.add(ribBack);
  }
  const cornerMat = material(0x9aa5a8, .48, .62);
  for (const x of [-5.78, 5.78]) for (const z of [-1.18, 1.18]) {
    const corner = new THREE.Mesh(new THREE.BoxGeometry(.16, 2.68, .16), cornerMat);
    corner.position.set(x, 0, z); corner.castShadow = true; group.add(corner);
  }
  // Door end with locking bars.
  const doorMat = material(new THREE.Color(colorHex).multiplyScalar(.84), .8, .12);
  const door = new THREE.Mesh(new THREE.BoxGeometry(.035, 2.35, 2.22), doorMat);
  door.position.set(-5.92, 0, 0); group.add(door);
  const barMat = material(0xb8c0c1, .4, .7);
  for (const z of [-.78, .78]) {
    const bar = new THREE.Mesh(new THREE.CylinderGeometry(.035, .035, 2.12, 8), barMat);
    bar.position.set(-5.96, 0, z); group.add(bar);
    for (const y of [-.88, 0, .88]) {
      const handle = new THREE.Mesh(new THREE.BoxGeometry(.11, .12, .12), cornerMat);
      handle.position.set(-5.98, y, z); group.add(handle);
    }
  }
  return group;
}

function createStaticBox(parent, size, pos, mat, cast = true) {
  const mesh = new THREE.Mesh(new THREE.BoxGeometry(...size), mat);
  mesh.position.set(...pos); mesh.castShadow = cast; mesh.receiveShadow = true;
  parent.add(mesh); return mesh;
}

function buildScene() {
  scene = new THREE.Scene();
  scene.background = new THREE.Color(0x9aafbb);
  scene.fog = new THREE.Fog(0x9aafbb, 48, 115);
  camera = new THREE.PerspectiveCamera(44, innerWidth / innerHeight, .1, 220);
  camera.position.set(22, 19, 27);

  renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance' });
  renderer.setPixelRatio(Math.min(devicePixelRatio || 1, 1.7));
  renderer.setSize(innerWidth, innerHeight);
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.18;
  $('scene').appendChild(renderer.domElement);

  scene.add(new THREE.HemisphereLight(0xdcecf7, 0x58646a, 1.7));
  const sun = new THREE.DirectionalLight(0xffe5c5, 3.1);
  sun.position.set(-24, 34, 18); sun.castShadow = true;
  sun.shadow.mapSize.set(2048, 2048);
  sun.shadow.camera.left = -35; sun.shadow.camera.right = 35;
  sun.shadow.camera.top = 40; sun.shadow.camera.bottom = -35;
  sun.shadow.bias = -0.00015; scene.add(sun);

  const groundMat = material(0x48545a, .94);
  createStaticBox(scene, [150, .6, 150], [0, -.3, 0], groundMat, false);
  const grid = new THREE.GridHelper(130, 65, 0x819096, 0x65767c);
  grid.position.y = .008; scene.add(grid);

  // Yard lane markings.
  const lineMat = material(0xb9b69d, .9, 0);
  for (let z = -28; z <= 28; z += 7) {
    createStaticBox(scene, [.12, .018, 2.8], [-15, .015, z], lineMat, false);
    createStaticBox(scene, [.12, .018, 2.8], [15, .015, z], lineMat, false);
  }
  // Rail tracks and sleepers.
  const railMat = material(0x252f35, .45, .75);
  const sleeperMat = material(0x4d4940, .9, 0);
  for (const x of [-10, -7.5, 7.5, 10]) {
    createStaticBox(scene, [.18, .16, 58], [x, .08, -5], railMat, false);
  }
  for (let z = -32; z < 24; z += 2.4) {
    for (const x of [-8.75, 8.75]) createStaticBox(scene, [3.4, .12, .32], [x, .04, z], sleeperMat, false);
  }

  buildBackground();
  buildCrane();
  orbit = new OrbitControls(camera, renderer.domElement);
  orbit.enableDamping = true; orbit.dampingFactor = .055;
  orbit.target.set(0, 4, 0);
  orbit.minDistance = 13; orbit.maxDistance = 55;
  orbit.maxPolarAngle = Math.PI * .47;
  orbit.update();
}

function buildBackground() {
  const stackColors = [0x2b718f, 0xc27b3c, 0x3e806d, 0x9b5149, 0x5e709a];
  for (let i = 0; i < 20; i++) {
    const x = 20 + (i % 5) * 3.5;
    const z = -25 + Math.floor(i / 5) * 4.4;
    const levels = 1 + (i % 3);
    for (let j = 0; j < levels; j++) {
      const visual = makeContainerVisual('#' + stackColors[(i + j) % stackColors.length].toString(16).padStart(6, '0'));
      visual.scale.set(.27, .44, .48);
      visual.position.set(x, 1.3 * (j + .5), z);
      scene.add(visual);
    }
  }
  const warehouseMat = material(0x899397, .9, .05);
  createStaticBox(scene, [19, 7, 11], [-25, 3.5, -23], warehouseMat);
  createStaticBox(scene, [20, .6, 12], [-25, 7.2, -23], material(0x53636a), false);
  const darkMat = material(0x273b45, .7, .2);
  for (const x of [-34, -25, -16]) {
    createStaticBox(scene, [.18, 9, .18], [x, 4.5, 10], darkMat);
    createStaticBox(scene, [.8, .15, .8], [x, 9.1, 10], material(0xe3b65e), false);
  }
  // Distant silhouettes and lamps.
  for (let i = 0; i < 7; i++) {
    const x = -42 + i * 14;
    createStaticBox(scene, [.35, 13 + (i % 3) * 2, .35], [x, 7, -39], darkMat, false);
    createStaticBox(scene, [7, .35, .35], [x, 14 + (i % 3) * 2, -39], material(0x344b56), false);
  }
}

function buildCrane() {
  const crane = new THREE.Group(); scene.add(crane);
  const yellow = material(0xe0a43f, .48, .38);
  const yellowDark = material(0x9e6d2d, .55, .35);
  const steel = material(0x344b58, .48, .55);
  // Gantry legs and top beams.
  for (const z of [-8.5, 8.5]) {
    createStaticBox(crane, [.7, 17, .7], [-12, 8.5, z], yellow);
    createStaticBox(crane, [.7, 17, .7], [12, 8.5, z], yellow);
    createStaticBox(crane, [25, .8, .8], [0, 17, z], yellow);
    createStaticBox(crane, [.9, .35, .9], [-12, 17.45, z], yellowDark);
    createStaticBox(crane, [.9, .35, .9], [12, 17.45, z], yellowDark);
  }
  createStaticBox(crane, [25, .65, .8], [0, 17.3, 0], steel);
  // diagonal bracing
  for (const z of [-8.5, 8.5]) {
    const brace1 = createStaticBox(crane, [.25, 12, .25], [-6, 8.5, z], yellowDark);
    brace1.rotation.z = -.72;
    const brace2 = createStaticBox(crane, [.25, 12, .25], [6, 8.5, z], yellowDark);
    brace2.rotation.z = .72;
  }
  craneTrolley = new THREE.Group(); scene.add(craneTrolley);
  createStaticBox(craneTrolley, [3.4, .85, 3.1], [0, 16.55, 0], steel);
  createStaticBox(craneTrolley, [2.7, .22, 2.5], [0, 17.08, 0], yellow);
  for (const x of [-1.2, 1.2]) for (const z of [-1, 1]) {
    const wheel = new THREE.Mesh(new THREE.CylinderGeometry(.28, .28, .28, 16), railMatForWheel());
    wheel.rotation.z = Math.PI / 2; wheel.position.set(x, 16.45, z); craneTrolley.add(wheel);
  }
  hoistCable = new THREE.Mesh(new THREE.BoxGeometry(.09, 7, .09), steel);
  hoistCable.position.set(0, 12.8, 0); scene.add(hoistCable);
  spreader = new THREE.Group(); scene.add(spreader);
  createStaticBox(spreader, [12.2, .38, 2.8], [0, 0, 0], yellow);
  for (const x of [-5.7, 5.7]) for (const z of [-1.1, 1.1]) {
    createStaticBox(spreader, [.2, .7, .2], [x, -.48, z], yellowDark);
  }
}
function railMatForWheel() { return material(0x202a30, .42, .7); }

function syncCrane(x, containerY) {
  craneTrolley.position.x = x;
  const cableLength = Math.max(1.5, 16.8 - containerY - 1.6);
  hoistCable.scale.y = cableLength / 7;
  hoistCable.position.set(x, 16.4 - cableLength / 2, 0);
  spreader.position.set(x, containerY + 1.65, 0);
}

function createPhysics() {
  world = new rapier.World({ x: 0, y: -9.81, z: 0 });
  world.timestep = 1 / 60;
  const floorDesc = rapier.RigidBodyDesc.fixed().setTranslation(0, -.3, 0);
  floorBody = world.createRigidBody(floorDesc);
  world.createCollider(rapier.ColliderDesc.cuboid(75, .3, 75).setFriction(.95), floorBody);
}

function makeRigidContainer(x, y, z, colorHex, fixed = false) {
  const visual = makeContainerVisual(colorHex);
  visual.position.set(x, y, z);
  scene.add(visual);
  const desc = fixed
    ? rapier.RigidBodyDesc.fixed().setTranslation(x, y, z)
    : rapier.RigidBodyDesc.dynamic().setTranslation(x, y, z)
        .setLinearDamping(.12).setAngularDamping(.22).setCcdEnabled(true);
  const body = world.createRigidBody(desc);
  const collider = rapier.ColliderDesc.cuboid(
    CONFIG.container.halfL, CONFIG.container.halfH, CONFIG.container.halfW
  ).setFriction(.82).setRestitution(.025).setDensity(.45);
  world.createCollider(collider, body);
  return { body, visual, color: colorHex, fixed, scored: false, settle: 0 };
}

function updateVisuals() {
  for (const item of placed) {
    const p = item.body.translation(), q = item.body.rotation();
    item.visual.position.set(p.x, p.y, p.z);
    item.visual.quaternion.set(q.x, q.y, q.z, q.w);
  }
  if (activeDrop) {
    const p = activeDrop.body.translation(), q = activeDrop.body.rotation();
    activeDrop.visual.position.set(p.x, p.y, p.z);
    activeDrop.visual.quaternion.set(q.x, q.y, q.z, q.w);
  }
}

function topContainer() { return placed[placed.length - 1]; }

function spawnMoving() {
  const top = topContainer();
  const p = top.body.translation();
  const x = -CONFIG.crane.maxX + 0.1;
  const color = ['#287da0', '#c47b3d', '#3d9279', '#a94f49', '#5d75a7', '#b39a45'][score % 6];
  const visual = makeContainerVisual(color);
  visual.position.set(x, p.y + 5.2, 0);
  scene.add(visual);
  moving = { visual, x, y: p.y + 5.2, dir: 1, speed: CONFIG.crane.speed + score * .22, color, targetY: p.y + 5.2 };
  syncCrane(x, moving.y);
  ui.status.textContent = 'Кран перемещает контейнер — выбери момент';
}

function updateMoving(dt) {
  if (!moving || activeDrop) return;
  moving.x += moving.speed * moving.dir * dt;
  if (moving.x > CONFIG.crane.maxX) { moving.x = CONFIG.crane.maxX; moving.dir = -1; }
  if (moving.x < CONFIG.crane.minX) { moving.x = CONFIG.crane.minX; moving.dir = 1; }
  const top = topContainer().body.translation();
  moving.y = top.y + 5.2;
  moving.visual.position.set(moving.x, moving.y, 0);
  syncCrane(moving.x, moving.y);
}

function showToast(message) {
  ui.toast.textContent = message;
  ui.toast.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => ui.toast.classList.remove('show'), 1250);
}

function updateStats() {
  ui.score.textContent = score;
  ui.height.textContent = `${score + 1} м`;
  ui.accuracy.textContent = attempts ? `${Math.round(accuracyTotal / attempts)}%` : '—';
}

function dropContainer() {
  if (!playing || !moving || activeDrop) return;
  const top = topContainer();
  const topPos = top.body.translation();
  attempts++;
  scene.remove(moving.visual);
  const drop = makeRigidContainer(moving.x, moving.y, 0, moving.color, false);
  activeDrop = drop;
  moving = null;
  lastDropAt = 0;
  ui.drop.disabled = true;
  ui.status.textContent = 'Контейнер опускается…';
  // Score quality from footprint overlap with the previous top container.
  const dx = Math.abs(drop.body.translation().x - topPos.x);
  const dz = Math.abs(drop.body.translation().z - topPos.z);
  const overlapX = Math.max(0, CONFIG.container.length - dx);
  const overlapZ = Math.max(0, CONFIG.container.width - dz);
  const ratio = (overlapX * overlapZ) / (CONFIG.container.length * CONFIG.container.width);
  activeDrop.ratio = ratio;
  activeDrop.previousTop = top;
}

function finalizeDrop() {
  if (!activeDrop) return;
  const p = activeDrop.body.translation();
  const r = activeDrop.body.rotation();
  const euler = new THREE.Euler().setFromQuaternion(new THREE.Quaternion(r.x, r.y, r.z, r.w));
  const upright = Math.abs(euler.x) < .48 && Math.abs(euler.z) < .48;
  const onPlatform = p.y > .8 && p.y < 100;
  const ratio = activeDrop.ratio ?? 0;
  accuracyTotal += ratio * 100;
  if (!upright || !onPlatform || ratio < .20 || score >= CONFIG.physics.maxStack) {
    ui.status.textContent = 'Не удалось удержать контейнер!';
    updateStats();
    endGame();
    return;
  }
  // Freeze settled boxes so the stack remains stable while later containers land.
  activeDrop.body.setBodyType(rapier.RigidBodyType.Fixed, true);
  activeDrop.fixed = true;
  placed.push(activeDrop);
  activeDrop = null;
  score++;
  updateStats();
  if (ratio > .94) showToast('Идеально! Точная установка');
  else if (ratio > .75) showToast('Хорошая установка');
  else showToast('Контейнер установлен');
  if (score >= CONFIG.physics.maxStack) { endGame(true); return; }
  ui.drop.disabled = false;
  spawnMoving();
}

function endGame(won = false) {
  playing = false;
  ui.drop.disabled = true;
  if (score > best) {
    best = score;
    try { localStorage.setItem('container-stack-best', String(best)); } catch {}
  }
  ui.best.textContent = best;
  ui.modalTitle.textContent = won ? 'Терминал покорён!' : 'Башня рухнула';
  ui.modalCopy.innerHTML = `Установлено контейнеров: <b>${score}</b><br>Средняя точность: <b>${attempts ? Math.round(accuracyTotal / attempts) : 0}%</b><br>Рекорд: <b>${best}</b>`;
  ui.start.textContent = 'НОВАЯ СМЕНА ↻';
  ui.overlay.classList.remove('hidden');
  ui.status.textContent = 'Смена завершена';
}

function resetGame() {
  if (moving) { scene.remove(moving.visual); moving = null; }
  if (activeDrop) { scene.remove(activeDrop.visual); activeDrop = null; }
  for (const item of placed) {
    scene.remove(item.visual);
    try { world.removeRigidBody(item.body); } catch {}
  }
  placed = [];
  score = 0; attempts = 0; accuracyTotal = 0; lastDropAt = 0;
  // Recreate the physics world to clear all contacts and bodies.
  createPhysics();
  const base = makeRigidContainer(0, CONFIG.container.halfH, 0, '#286b8a', true);
  placed.push(base);
  updateStats();
  orbit.target.set(0, 3, 0); orbit.update();
  ui.start.textContent = 'НАЧАТЬ СМЕНУ';
  ui.overlay.classList.add('hidden');
  playing = true;
  ui.drop.disabled = false;
  spawnMoving();
}

function cameraReset() {
  camera.position.set(22, 19, 27);
  orbit.target.set(0, 4, 0);
  orbit.update();
}

function animate() {
  animationFrame = requestAnimationFrame(animate);
  const dt = Math.min(clock.getDelta(), .04);
  if (playing) {
    updateMoving(dt);
    world.timestep = 1 / 60;
    world.step();
    if (activeDrop) {
      lastDropAt += dt;
      const v = activeDrop.body.linvel();
      const av = activeDrop.body.angvel();
      const slow = Math.hypot(v.x, v.y, v.z) < .38 && Math.hypot(av.x, av.y, av.z) < .42;
      const p = activeDrop.body.translation();
      if (p.y < -2 || Math.abs(p.x) > 45 || Math.abs(p.z) > 45) {
        ui.status.textContent = 'Контейнер упал с платформы';
        endGame();
      } else if ((slow && lastDropAt > .75) || lastDropAt > CONFIG.physics.settleSeconds) {
        finalizeDrop();
      }
    }
    updateVisuals();
  }
  orbit.update();
  renderer.render(scene, camera);
}

function onResize() {
  if (!renderer || !camera) return;
  camera.aspect = innerWidth / innerHeight;
  camera.updateProjectionMatrix();
  renderer.setPixelRatio(Math.min(devicePixelRatio || 1, 1.7));
  renderer.setSize(innerWidth, innerHeight);
}

async function boot() {
  try {
    ui.status.textContent = 'Загрузка 3D-движка…';
    rapier = RAPIER;
    await rapier.init();
    buildScene();
    createPhysics();
    try { best = Number(localStorage.getItem('container-stack-best') || 0); } catch {}
    ui.best.textContent = best;
    updateStats();
    ui.start.addEventListener('click', resetGame);
    ui.drop.addEventListener('click', dropContainer);
    ui.restart.addEventListener('click', resetGame);
    ui.camera.addEventListener('click', cameraReset);
    window.addEventListener('keydown', (event) => {
      if ((event.code === 'Space' || event.code === 'ArrowDown') && playing) {
        event.preventDefault(); dropContainer();
      }
    });
    window.addEventListener('resize', onResize);
    ui.status.textContent = '3D-терминал загружен';
    animate();
  } catch (error) {
    console.error(error);
    ui.modalTitle.textContent = 'Не удалось загрузить игру';
    ui.modalCopy.textContent = 'Проверь подключение к интернету и обнови страницу. Если ошибка повторится, открой игру в Safari или Chrome.';
    ui.start.textContent = 'ПОВТОРИТЬ ЗАГРУЗКУ';
    ui.start.onclick = () => location.reload();
    ui.overlay.classList.remove('hidden');
    ui.status.textContent = 'Ошибка запуска 3D-движка';
  }
}

boot();
