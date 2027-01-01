import * as THREE from 'three';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';

/* ============================================================
   WINTOOLS // REAL-TIME PLATTER GEOMETRY
   Physical studio model: brushed titanium platter, spindle hub,
   actuator arm, calibration rings. Drag to rotate, scroll to zoom.
   ============================================================ */

const stage = document.getElementById('platter-stage');
const stageHost = document.getElementById('stage-canvas-host');
const overlay = document.getElementById('inspect-overlay');
const inspectMount = document.getElementById('inspect-mount');
const stageReadout = document.getElementById('stage-readout');
const inspectReadout = document.getElementById('inspect-readout');
const playBtn = document.getElementById('play-btn');
const closeBtn = document.getElementById('inspect-close');

const clamp = (v, a, b) => Math.min(b, Math.max(a, v));

function failStage(message) {
  if (stage) stage.classList.add('stage-failed');
  const loading = document.getElementById('stage-loading');
  if (loading) loading.innerHTML = '<span>' + message + '</span>';
}

if (stage && stageHost && overlay && inspectMount) {
  let renderer;
  try {
    renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, powerPreference: 'high-performance' });
  } catch (err) {
    failStage('WEBGL UNAVAILABLE — SEE FIG 0.1');
    throw err;
  }

  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
  renderer.setClearColor(0x000000, 0);
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 0.96;
  function setCanvasAria() {
    var isEn = (window.WINTOOLS_I18N && window.WINTOOLS_I18N.lang === 'en') || document.documentElement.classList.contains('lang-en');
    renderer.domElement.setAttribute(
      'aria-label',
      isEn ? '3D disk platter model: drag to rotate, scroll to zoom' : '三维磁盘盘片模型：拖拽旋转，滚轮缩放'
    );
  }
  setCanvasAria();
  window.addEventListener('wintools:langchange', setCanvasAria);
  stageHost.appendChild(renderer.domElement);

  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(30, 1, 0.1, 100);
  camera.position.set(0, 3.2, 7.0);

  /* ---------- studio environment ---------- */
  try {
    const pmrem = new THREE.PMREMGenerator(renderer);
    const env = pmrem.fromScene(new RoomEnvironment(), 0.04);
    scene.environment = env.texture;
    scene.environmentIntensity = 0.005;
  } catch (err) {
    console.warn('Room environment unavailable, falling back to direct lights.', err);
  }

  const hemi = new THREE.HemisphereLight(0xf6f6f2, 0x1e1f1c, 1.3);
  scene.add(hemi);

  const key = new THREE.DirectionalLight(0xffffff, 3.3);
  key.position.set(-4.2, 7.2, 5.6);
  scene.add(key);

  const rimLight = new THREE.DirectionalLight(0xd9dcd6, 2.1);
  rimLight.position.set(5.4, 3.6, -4.4);
  scene.add(rimLight);

  const fill = new THREE.DirectionalLight(0xf0efeb, 0.85);
  fill.position.set(2.2, -0.8, 4.2);
  scene.add(fill);

  /* ---------- procedural brushed titanium ---------- */
  function createBrushedTexture() {
    const size = 1024;
    const c = document.createElement('canvas');
    c.width = c.height = size;
    const ctx = c.getContext('2d');
    ctx.fillStyle = '#d6dde5';
    ctx.fillRect(0, 0, size, size);
    ctx.translate(size / 2, size / 2);

    for (let r = 10; r < size * 0.52; r += 1.15) {
      const shade = 205 + Math.floor(Math.random() * 26);
      ctx.beginPath();
      ctx.arc(0, 0, r, 0, Math.PI * 2);
      ctx.strokeStyle = 'rgba(' + (shade - 14) + ',' + (shade - 18) + ',' + (shade - 28) + ',' + (0.045 + Math.random() * 0.095) + ')';
      ctx.lineWidth = 0.8;
      ctx.stroke();
    }

    for (let i = 0; i < 640; i++) {
      const a = Math.random() * Math.PI * 2;
      const r1 = 18 + Math.random() * 480;
      const r2 = r1 + Math.random() * 54;
      ctx.beginPath();
      ctx.moveTo(Math.cos(a) * r1, Math.sin(a) * r1);
      ctx.lineTo(Math.cos(a) * r2, Math.sin(a) * r2);
      ctx.strokeStyle = 'rgba(255,255,255,' + (0.012 + Math.random() * 0.032) + ')';
      ctx.lineWidth = 0.6;
      ctx.stroke();
    }

    const tex = new THREE.CanvasTexture(c);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.anisotropy = renderer.capabilities.getMaxAnisotropy();
    return tex;
  }

  function createShadowTexture() {
    const c = document.createElement('canvas');
    c.width = c.height = 512;
    const ctx = c.getContext('2d');
    const g = ctx.createRadialGradient(256, 256, 12, 256, 256, 252);
    g.addColorStop(0, 'rgba(16,18,20,.40)');
    g.addColorStop(0.46, 'rgba(16,18,20,.18)');
    g.addColorStop(0.75, 'rgba(16,18,20,.05)');
    g.addColorStop(1, 'rgba(16,18,20,0)');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, 512, 512);
    return new THREE.CanvasTexture(c);
  }

  const brushed = createBrushedTexture();

  const steel = new THREE.MeshPhysicalMaterial({
    map: brushed,
    bumpMap: brushed,
    bumpScale: 0.008,
    color: 0xffffff,
    metalness: 0.94,
    roughness: 0.28,
    clearcoat: 0.28,
    clearcoatRoughness: 0.36,
    envMapIntensity: 1.05
  });

  const darkSteel = new THREE.MeshStandardMaterial({
    color: 0x767168,
    metalness: 0.9,
    roughness: 0.34,
    envMapIntensity: 0.9
  });

  const graphite = new THREE.MeshStandardMaterial({
    color: 0x282a2c,
    metalness: 0.72,
    roughness: 0.4,
    envMapIntensity: 0.8
  });

  const orange = new THREE.MeshStandardMaterial({
    color: 0xe5484d,
    metalness: 0.2,
    roughness: 0.28,
    emissive: 0xe5484d,
    emissiveIntensity: 0.35
  });

  /* ---------- model ---------- */
  const rig = new THREE.Group();
  rig.position.y = 0.02;
  rig.rotation.x = -0.06;
  scene.add(rig);

  // platter body
  const platter = new THREE.Mesh(new THREE.CylinderGeometry(1.62, 1.62, 0.11, 160, 1), steel);
  rig.add(platter);

  // top face (separate for crisp brushed map)
  const face = new THREE.Mesh(new THREE.CircleGeometry(1.605, 192), steel);
  face.rotation.x = -Math.PI / 2;
  face.position.y = 0.056;
  rig.add(face);

  // dark underside
  const underside = new THREE.Mesh(
    new THREE.CircleGeometry(1.60, 128),
    new THREE.MeshStandardMaterial({ color: 0x303234, metalness: 0.55, roughness: 0.52 })
  );
  underside.rotation.x = Math.PI / 2;
  underside.position.y = -0.056;
  rig.add(underside);

  // outer machined rim
  const platterRim = new THREE.Mesh(new THREE.TorusGeometry(1.62, 0.018, 18, 200), darkSteel);
  platterRim.rotation.x = Math.PI / 2;
  platterRim.position.y = 0.055;
  rig.add(platterRim);

  // fine concentric calibration rings
  const ringMat = new THREE.MeshBasicMaterial({ color: 0x2a2c2e, transparent: true, opacity: 0.24 });
  [0.61, 1.08, 1.24].forEach((r) => {
    const ring = new THREE.Mesh(new THREE.RingGeometry(r, r + 0.006, 160), ringMat);
    ring.rotation.x = -Math.PI / 2;
    ring.position.y = 0.058;
    rig.add(ring);
  });

  // safety-orange arc reference mark
  const arc = new THREE.Mesh(new THREE.RingGeometry(1.315, 1.352, 160, 1, -0.62, 1.42), orange);
  arc.rotation.x = -Math.PI / 2;
  arc.position.y = 0.059;
  rig.add(arc);

  // radial tick ring
  const tickGeo = new THREE.BoxGeometry(0.006, 0.0026, 0.052);
  const tickMat = new THREE.MeshBasicMaterial({ color: 0x2b2d2f });
  const ticks = new THREE.InstancedMesh(tickGeo, tickMat, 72);
  const dummy = new THREE.Object3D();
  for (let i = 0; i < 72; i++) {
    const a = (i / 72) * Math.PI * 2;
    dummy.position.set(Math.cos(a) * 1.45, 0.060, Math.sin(a) * 1.45);
    dummy.rotation.set(0, Math.PI / 2 - a, 0);
    dummy.scale.set(1, 1, i % 12 === 0 ? 1.55 : 1);
    dummy.updateMatrix();
    ticks.setMatrixAt(i, dummy.matrix);
    if (i % 12 === 0) ticks.setColorAt(i, new THREE.Color(0xe5484d));
    else ticks.setColorAt(i, new THREE.Color(0x565853));
  }
  ticks.instanceMatrix.needsUpdate = true;
  if (ticks.instanceColor) ticks.instanceColor.needsUpdate = true;
  rig.add(ticks);

  // spindle hub stack
  const hubBase = new THREE.Mesh(new THREE.CylinderGeometry(0.47, 0.50, 0.13, 80), steel);
  hubBase.position.y = 0.105;
  rig.add(hubBase);

  const hubMid = new THREE.Mesh(new THREE.CylinderGeometry(0.36, 0.40, 0.08, 72), darkSteel);
  hubMid.position.y = 0.195;
  rig.add(hubMid);

  const hubRing = new THREE.Mesh(new THREE.TorusGeometry(0.455, 0.012, 12, 96), graphite);
  hubRing.rotation.x = Math.PI / 2;
  hubRing.position.y = 0.176;
  rig.add(hubRing);

  const spindle = new THREE.Mesh(new THREE.CylinderGeometry(0.145, 0.155, 0.09, 56), graphite);
  spindle.position.y = 0.245;
  rig.add(spindle);

  const spindleCap = new THREE.Mesh(new THREE.CylinderGeometry(0.085, 0.085, 0.014, 48), darkSteel);
  spindleCap.position.y = 0.294;
  rig.add(spindleCap);

  // hub screws
  const screwGeo = new THREE.CylinderGeometry(0.018, 0.018, 0.012, 16);
  for (let i = 0; i < 6; i++) {
    const a = (i / 6) * Math.PI * 2;
    const screw = new THREE.Mesh(screwGeo, graphite);
    screw.position.set(Math.cos(a) * 0.335, 0.238, Math.sin(a) * 0.335);
    rig.add(screw);
  }

  // actuator arm
  const arm = new THREE.Group();
  arm.position.set(1.56, 0.19, -0.60);
  arm.rotation.y = 1.88;
  rig.add(arm);

  const armBody = new THREE.Mesh(new THREE.BoxGeometry(0.23, 0.065, 1.42), darkSteel);
  armBody.position.z = -0.69;
  arm.add(armBody);

  const armRidge = new THREE.Mesh(new THREE.BoxGeometry(0.075, 0.075, 0.74), graphite);
  armRidge.position.set(0, 0.012, -0.52);
  arm.add(armRidge);

  const pivot = new THREE.Mesh(new THREE.CylinderGeometry(0.17, 0.18, 0.20, 40), graphite);
  pivot.position.y = 0.02;
  arm.add(pivot);

  const head = new THREE.Mesh(new THREE.BoxGeometry(0.13, 0.036, 0.20), orange);
  head.position.set(0, 0.06, -1.445);
  arm.add(head);

  const headTip = new THREE.Mesh(new THREE.CylinderGeometry(0.035, 0.045, 0.05, 24), graphite);
  headTip.position.set(0, 0.085, -1.53);
  arm.add(headTip);

  // flex cable
  const cableCurve = new THREE.CatmullRomCurve3([
    new THREE.Vector3(1.63, 0.12, -0.67),
    new THREE.Vector3(1.9, 0.10, -1.08),
    new THREE.Vector3(1.68, 0.08, -1.48)
  ]);
  const cable = new THREE.Mesh(new THREE.TubeGeometry(cableCurve, 40, 0.018, 8, false), graphite);
  rig.add(cable);

  // outer technical orbit rings (do not rotate with drag; slow orbital drift)
  const halo = new THREE.Group();
  scene.add(halo);
  const haloMat = new THREE.MeshBasicMaterial({ color: 0x8e918a, transparent: true, opacity: 0.16 });
  const halo1 = new THREE.Mesh(new THREE.TorusGeometry(2.05, 0.006, 6, 220), haloMat);
  halo1.rotation.x = Math.PI / 2 + 0.18;
  halo1.rotation.y = 0.12;
  halo.add(halo1);
  const halo2 = new THREE.Mesh(new THREE.TorusGeometry(2.28, 0.0045, 6, 220), haloMat);
  halo2.rotation.x = Math.PI / 2 - 0.24;
  halo2.rotation.y = -0.18;
  halo.add(halo2);

  // sparse calibration particles
  const particleCount = 140;
  const particlePositions = new Float32Array(particleCount * 3);
  for (let i = 0; i < particleCount; i++) {
    const a = Math.random() * Math.PI * 2;
    const r = 1.9 + Math.random() * 1.1;
    particlePositions[i * 3] = Math.cos(a) * r;
    particlePositions[i * 3 + 1] = (Math.random() - 0.5) * 1.7;
    particlePositions[i * 3 + 2] = Math.sin(a) * r;
  }
  const particleGeo = new THREE.BufferGeometry();
  particleGeo.setAttribute('position', new THREE.BufferAttribute(particlePositions, 3));
  const particles = new THREE.Points(
    particleGeo,
    new THREE.PointsMaterial({ color: 0xa5a8a0, size: 0.011, transparent: true, opacity: 0.22, sizeAttenuation: true })
  );
  scene.add(particles);

  // soft floor shadow
  const shadow = new THREE.Mesh(
    new THREE.PlaneGeometry(5.8, 5.8),
    new THREE.MeshBasicMaterial({ map: createShadowTexture(), transparent: true, depthWrite: false })
  );
  shadow.rotation.x = -Math.PI / 2;
  shadow.position.y = -0.16;
  scene.add(shadow);

  /* ---------- interaction state ---------- */
  const state = {
    dragging: false,
    lastX: 0,
    lastY: 0,
    targetY: -0.36,
    targetTilt: -0.04,
    zoom: 1,
    overlay: false,
    frame: 0,
    spinSpeed: 0.0014,
    targetSpin: 0.0014,
    targetArm: 1.88,
    accentColor: new THREE.Color(0xe5484d),
    targetAccent: new THREE.Color(0xe5484d),
    rimColor: new THREE.Color(0xd9dcd6),
    targetRim: new THREE.Color(0xd9dcd6)
  };

  window.WINTOOLS_STAGE = {
    setTool(hex, spin, armYaw) {
      if (hex) {
        state.targetAccent.set(hex);
        state.targetRim.set(hex).lerp(new THREE.Color(0xffffff), 0.35);
      }
      if (typeof spin === 'number') state.targetSpin = spin;
      if (typeof armYaw === 'number') state.targetArm = armYaw;
      if (state.frame > 0) state.targetY += 0.22;
    }
  };

  rig.rotation.y = state.targetY;
  if (matchMedia('(prefers-reduced-motion: reduce)').matches) state.targetY = -0.36;

  function resize() {
    const host = state.overlay ? inspectMount : stageHost;
    const w = host.clientWidth || (stage ? stage.clientWidth : 1);
    const h = host.clientHeight || (stage ? stage.clientHeight : 1);
    if (!w || !h) return;
    renderer.setSize(w, h, false);
    camera.aspect = w / h;
    camera.fov = w / h > 1.55 ? 28 : 30;
    camera.updateProjectionMatrix();
    applyCamera();
  }

  function applyCamera() {
    const baseZ = state.overlay ? 7.6 : 6.35;
    camera.position.set(0, state.overlay ? 3.35 : 3.02, baseZ * state.zoom);
    camera.lookAt(0, 0.02, 0);
  }

  let resizeTimer = 0;
  function scheduleResize() {
    window.clearTimeout(resizeTimer);
    resizeTimer = window.setTimeout(resize, 60);
  }
  new ResizeObserver(scheduleResize).observe(stageHost);
  new ResizeObserver(scheduleResize).observe(inspectMount);
  window.addEventListener('resize', scheduleResize, { passive: true });

  const canvas = renderer.domElement;
  canvas.style.touchAction = 'none';

  canvas.addEventListener('pointerdown', (e) => {
    state.dragging = true;
    state.lastX = e.clientX;
    state.lastY = e.clientY;
    try { canvas.setPointerCapture(e.pointerId); } catch (_) {}
  });

  canvas.addEventListener('pointermove', (e) => {
    if (!state.dragging) return;
    const dx = e.clientX - state.lastX;
    const dy = e.clientY - state.lastY;
    state.lastX = e.clientX;
    state.lastY = e.clientY;
    state.targetY += dx * 0.006;
    state.targetTilt = clamp(state.targetTilt + dy * 0.0036, -0.42, 0.48);
  });

  function endDrag(e) {
    state.dragging = false;
    try { canvas.releasePointerCapture(e.pointerId); } catch (_) {}
  }
  canvas.addEventListener('pointerup', endDrag);
  canvas.addEventListener('pointercancel', endDrag);
  canvas.addEventListener('pointerleave', () => { if (state.dragging) state.dragging = false; });

  stage.addEventListener('wheel', (e) => {
    e.preventDefault();
    state.zoom = clamp(state.zoom + e.deltaY * 0.0011, 0.74, 1.62);
    applyCamera();
  }, { passive: false });

  function openInspect() {
    if (state.overlay) return;
    state.overlay = true;
    document.body.classList.add('inspecting');
    overlay.classList.add('is-open');
    overlay.setAttribute('aria-hidden', 'false');
    inspectMount.appendChild(canvas);
    if (playBtn) playBtn.setAttribute('aria-expanded', 'true');
    state.targetY += 0.18;
    requestAnimationFrame(() => requestAnimationFrame(resize));
  }

  function closeInspect() {
    if (!state.overlay) return;
    state.overlay = false;
    document.body.classList.remove('inspecting');
    overlay.classList.remove('is-open');
    overlay.setAttribute('aria-hidden', 'true');
    stageHost.appendChild(canvas);
    if (playBtn) playBtn.setAttribute('aria-expanded', 'false');
    state.zoom = 1;
    requestAnimationFrame(() => requestAnimationFrame(resize));
  }

  if (playBtn) playBtn.addEventListener('click', () => (state.overlay ? closeInspect() : openInspect()));
  if (closeBtn) closeBtn.addEventListener('click', closeInspect);
  overlay.addEventListener('click', (e) => { if (e.target === overlay) closeInspect(); });
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape') closeInspect(); });
  stage.addEventListener('dblclick', openInspect);

  /* ---------- render loop ---------- */
  const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;
  function tick() {
    state.frame++;
    state.spinSpeed += (state.targetSpin - state.spinSpeed) * 0.05;
    if (!state.dragging && !reduced) state.targetY += state.spinSpeed;
    const scrollInfluence = state.overlay ? 0 : window.scrollY * 0.00018;
    rig.rotation.y += (state.targetY + scrollInfluence - rig.rotation.y) * 0.065;
    rig.rotation.x += (state.targetTilt - rig.rotation.x) * 0.065;
    arm.rotation.y += (state.targetArm - arm.rotation.y) * 0.07;
    state.accentColor.lerp(state.targetAccent, 0.08);
    state.rimColor.lerp(state.targetRim, 0.08);
    orange.color.copy(state.accentColor);
    orange.emissive.copy(state.accentColor);
    rimLight.color.copy(state.rimColor);
    if (state.frame % 4 === 0 && ticks.instanceColor) {
      for (let i = 0; i < 72; i += 12) ticks.setColorAt(i, state.accentColor);
      ticks.instanceColor.needsUpdate = true;
    }
    halo.rotation.y += 0.0006;
    halo.rotation.z = Math.sin(state.frame * 0.0035) * 0.06;
    particles.rotation.y -= 0.0003;

    if (state.frame % 8 === 0) {
      const deg = ((rig.rotation.y * 180 / Math.PI) % 360 + 360) % 360;
      const label = 'ROT ' + deg.toFixed(1).padStart(5, '0') + '° / Z ' + state.zoom.toFixed(2) + '×';
      if (stageReadout) stageReadout.textContent = label;
      if (inspectReadout) inspectReadout.textContent = label;
    }

    renderer.render(scene, camera);
    if (!window.__wintools3dReady) {
      window.__wintools3dReady = true;
      stage.classList.add('stage-ready');
    }
  }

  resize();
  renderer.setAnimationLoop(tick);

  document.addEventListener('visibilitychange', () => {
    if (document.hidden) renderer.setAnimationLoop(null);
    else renderer.setAnimationLoop(tick);
  });
}
