import {
  BoxGeometry, BufferGeometry, CanvasTexture, DirectionalLight, Float32BufferAttribute, HemisphereLight,
  IcosahedronGeometry, LineBasicMaterial, LineSegments, Mesh, MeshBasicMaterial, MeshStandardMaterial,
  OrthographicCamera, PCFShadowMap, PlaneGeometry, Scene, ShadowMaterial, SpotLight, SRGBColorSpace, WebGLRenderer,
} from 'three';
import { createCourtRally } from './courtRally.js';
import { courtJourney } from './courtJourney.js';

const views = {
  court: { azimuth: .66, elevation: .59, height: 24.4, width: 30.4, target: 1.2 },
  overhead: { azimuth: Math.PI / 2, elevation: Math.PI / 2 - .002, height: 20.7, width: 27.8, target: 0 },
};
const insetSides = [
  { from: -10, to: -5, glass: true },
  { from: -5, to: -1, glass: false },
  { from: 1, to: 5, glass: false },
  { from: 5, to: 10, glass: true },
];

export function createCourtScene(host, canvas, context, initialOptions, reduceMotion, onLose) {
  const renderer = new WebGLRenderer({ canvas, context, alpha: true, antialias: true });
  renderer.setClearColor(0x000000, 0);
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.6));
  renderer.outputColorSpace = SRGBColorSpace;
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = PCFShadowMap;
  renderer.shadowMap.autoUpdate = false;
  renderer.shadowMap.needsUpdate = true;
  host.appendChild(canvas);

  const scene = new Scene();
  const camera = new OrthographicCamera(-1, 1, 1, -1, .1, 85);
  const geometry = new Set();
  const materials = new Set();
  const textures = new Set();
  const floodlights = [];

  function trackGeometry(item) {
    geometry.add(item);
    return item;
  }

  function trackMaterial(item) {
    materials.add(item);
    return item;
  }

  function matte(color) {
    return trackMaterial(new MeshStandardMaterial({ color, roughness: .94 }));
  }

  const unit = trackGeometry(new BoxGeometry(1, 1, 1));
  const leaf = trackGeometry(new IcosahedronGeometry(1, 1));
  const limestone = matte(0xe8dfca);
  const limestoneEdge = matte(0xd2c5ab);
  const trim = matte(0xb9aa90);
  const paving = matte(0xe2d5b8);
  const grout = matte(0xada285);
  const clay = matte(0xbc7c61);
  const moulding = matte(0x827e62);
  const earth = matte(0x685744);
  const batten = matte(0xb08259);
  const frame = matte(0x344a41);
  const lampGrey = matte(0x587164);
  const chalk = matte(0xf3f1df);
  const turf = matte(0x6c9386);
  const farTurf = matte(0x789e91);
  const lampFace = trackMaterial(new MeshStandardMaterial({
    color: 0xf3eddc, emissive: 0xffdea8, emissiveIntensity: 0, roughness: .9,
  }));
  const glass = trackMaterial(new MeshBasicMaterial({ color: 0xaecdc1, opacity: .26, transparent: true, depthWrite: false }));
  const wire = trackMaterial(new LineBasicMaterial({ color: 0x304b42, opacity: .36, transparent: true, depthWrite: false }));
  const netMesh = trackMaterial(new LineBasicMaterial({ color: 0x294238, opacity: .57, transparent: true, depthWrite: false }));
  const reflection = trackMaterial(new LineBasicMaterial({ color: 0xdceee2, opacity: .39, transparent: true, depthWrite: false }));
  const leaves = [0x66815f, 0x477254, 0x83976d, 0x577655].map(matte);

  function place(shape, material, x, y, z, width, height, depth, shadow = false) {
    const mesh = new Mesh(shape, material);
    mesh.position.set(x, y, z);
    mesh.scale.set(width, height, depth);
    mesh.castShadow = shadow;
    mesh.receiveShadow = shape === unit && material !== glass;
    scene.add(mesh);
    return mesh;
  }

  function box(material, x, y, z, width, height, depth, shadow = false) {
    return place(unit, material, x, y, z, width, height, depth, shadow);
  }

  function lines(material, coords) {
    const buffer = trackGeometry(new BufferGeometry());
    buffer.setAttribute('position', new Float32BufferAttribute(coords, 3));
    const segments = new LineSegments(buffer, material);
    scene.add(segments);
  }

  function fence({ fixed, axis, from, to, panels, height, hasGlass = false }) {
    const alongX = axis === 'x';
    const spread = to - from;
    const frameWidth = .075;
    const glassHeight = hasGlass ? 2.95 : .06;
    const point = (along, y) => alongX ? [along, y, fixed] : [fixed, y, along];
    const post = (along, y, width, h, depth, material = frame, shadow = true) => box(
      material, ...point(along, y), alongX ? width : depth, h, alongX ? depth : width, shadow,
    );

    for (let panel = 0; panel <= panels; panel++) {
      const terminal = panel === 0 || panel === panels;
      post(from + panel * spread / panels, height / 2, terminal ? .105 : frameWidth, height, terminal ? .105 : frameWidth);
    }

    post((from + to) / 2, height, spread, frameWidth, frameWidth);
    post((from + to) / 2, .04, spread, .047, .076, frame, false);
    if (hasGlass) {
      post((from + to) / 2, glassHeight, spread, .062, .07);
      const highlights = [];
      for (let panel = 0; panel < panels; panel++) {
        const start = from + panel * spread / panels;
        const width = spread / panels;
        const tile = post(start + width / 2, 1.49, width - .12, 2.86, .034, glass, false);
        tile.renderOrder = 1;
        highlights.push(...point(start + .20 * width, .49), ...point(start + .65 * width, 2.55));
        highlights.push(...point(start + .33 * width, .49), ...point(start + .71 * width, 2.25));
      }
      lines(reflection, highlights);
    }

    const coordinates = [];
    const intervals = Math.round(spread / .19);
    for (let col = 1; col < intervals; col++) {
      const along = from + col * spread / intervals;
      coordinates.push(...point(along, glassHeight), ...point(along, height));
    }
    const rows = Math.round((height - glassHeight) / .20);
    for (let row = 1; row < rows; row++) {
      const y = glassHeight + row * (height - glassHeight) / rows;
      coordinates.push(...point(from, y), ...point(to, y));
    }
    lines(wire, coordinates);
  }

  function makeNet() {
    box(frame, -4.91, .43, 0, .095, .86, .095, true);
    box(frame, 4.91, .43, 0, .095, .86, .095, true);
    box(chalk, 0, .875, 0, 9.86, .06, .045);
    const coords = [];
    for (let index = 0; index <= 80; index++) {
      const x = -4.88 + index * .122;
      coords.push(x, .035, 0, x, .85, 0);
    }
    for (let row = 0; row < 8; row++) {
      const y = .05 + row * .105;
      coords.push(-4.88, y, 0, 4.88, y, 0);
    }
    lines(netMesh, coords);
  }

  function makeBench(x, z) {
    for (const offset of [-.90, .90]) {
      box(frame, x, .13, z + offset, .39, .26, .13, true);
      box(frame, x, .26, z + offset, .57, .11, .15, true);
    }
    for (const offset of [-.225, -.075, .075, .225]) {
      box(batten, x + offset, .35, z, .127, .095, 2.4, true);
    }
  }

  function makePlanter(x, z, color = clay) {
    box(color, x, .173, z, .85, .346, .92, true);
    box(color, x, .344, z, .92, .07, .98);
    box(earth, x, .383, z, .77, .026, .83);
    [
      [-.21, .59, -.09, .25], [.16, .65, .06, .28],
      [.05, .68, .22, .23], [.07, .78, -.22, .20], [-.18, .66, .19, .17],
    ].forEach(([dx, y, dz, size], index) => {
      const mesh = place(leaf, leaves[index % leaves.length], x + dx, y, z + dz, size * .86, size, size * .83, true);
      mesh.rotation.set(index * .35, index * .75, index * .3 - .4);
    });
  }

  function makeLamp(x, z) {
    const inward = x > 0 ? -1 : 1;
    box(lampGrey, x, 2.53, z, .13, 5.06, .13, true);
    box(lampGrey, x + inward * .26, 5.02, z, .62, .12, .13, true);
    box(frame, x + inward * .53, 5.01, z, .39, .17, .55, true);
    box(lampFace, x + inward * .53, 4.916, z, .33, .023, .46);
    box(moulding, x, .087, z, .27, .17, .28, true);

    const light = new SpotLight(0xffe2bb, 0, 19, .67, .65, 1.35);
    light.position.set(x + inward * .53, 4.86, z);
    light.target.position.set(inward * .9, 0, z * .67);
    floodlights.push(light);
    scene.add(light, light.target);
  }

  function makeSign() {
    const card = document.createElement('canvas');
    card.width = 480;
    card.height = 96;
    const brush = card.getContext('2d');
    if (!brush) return;
    brush.fillStyle = '#e5d9bc';
    brush.fillRect(0, 0, card.width, card.height);
    brush.fillStyle = '#394b42';
    brush.textAlign = 'center';
    brush.textBaseline = 'middle';
    brush.font = '700 46px system-ui, sans-serif';
    brush.fillText('4M PADEL', 240, 45);
    const texture = new CanvasTexture(card);
    texture.colorSpace = SRGBColorSpace;
    textures.add(texture);
    const panel = new Mesh(trackGeometry(new PlaneGeometry(1.69, .33)), trackMaterial(new MeshBasicMaterial({ map: texture })));
    panel.position.set(.4, -.345, 12.11);
    scene.add(panel);
  }

  const key = new DirectionalLight(0xffefd7, 2.35);
  key.position.set(-12, 19, 8);
  key.castShadow = true;
  key.shadow.mapSize.set(1024, 1024);
  key.shadow.camera.left = -15;
  key.shadow.camera.right = 15;
  key.shadow.camera.top = 15;
  key.shadow.camera.bottom = -15;
  key.shadow.camera.far = 46;
  key.shadow.normalBias = .06;
  key.shadow.bias = -.0003;
  key.shadow.radius = 3;
  const ambient = new HemisphereLight(0xf4f4e8, 0xb6b2a1, 1.54);
  scene.add(key, ambient);

  const shadowFloor = new Mesh(
    trackGeometry(new PlaneGeometry(150, 150)),
    trackMaterial(new ShadowMaterial({ color: 0x536656, opacity: .16 })),
  );
  shadowFloor.rotation.x = -Math.PI / 2;
  shadowFloor.position.y = -.747;
  shadowFloor.receiveShadow = true;
  scene.add(shadowFloor);

  box(limestoneEdge, 0, -.57, 0, 14.38, .34, 23.98, true);
  box(limestone, 0, -.28, 0, 14.62, .24, 24.2, true);
  box(trim, 0, -.16, 0, 14.68, .042, 24.26, true);
  box(paving, 0, -.097, 0, 13.68, .19, 23.34, true);
  box(moulding, 0, -.004, 0, 10.42, .024, 20.42);
  box(turf, 0, .012, 0, 10, .019, 20);
  box(farTurf, 0, .025, -5, 9.98, .009, 9.98);

  for (const z of [-9.78, -6.85, 6.85, 9.78]) box(chalk, 0, .034, z, 9.58, .009, .057);
  for (const x of [-4.78, 4.78]) box(chalk, x, .034, 0, .057, .009, 19.58);
  box(chalk, 0, .034, 0, .057, .009, 14.16);

  for (const x of [-6.03, 6.03]) {
    for (let z = -10.9; z < 11; z += 1.45) box(grout, x, .001, z, 1.54, .006, .017);
    for (const z of [-6.46, 6.46]) makeLamp(Math.sign(x) * 5.28, z);
  }
  for (const z of [-10, 10]) fence({ fixed: z, axis: 'x', from: -5, to: 5, height: 4, panels: 4, hasGlass: true });
  for (const x of [-5, 5]) {
    for (const { from, to, glass: hasGlass } of insetSides) {
      fence({ fixed: x, axis: 'z', from, to, panels: 2, height: 3.45, hasGlass });
    }
  }

  makeNet();
  makeBench(-6.07, -3.25);
  makeBench(-6.07, 3.25);
  makeBench(6.02, 3.3);
  makePlanter(-6.14, -10.48);
  makePlanter(6.12, -10.48, frame);
  makePlanter(6.15, -1.76);
  makePlanter(-6.16, 10.4, frame);
  makePlanter(6.16, 10.4);
  makeSign();
  const rally = createCourtRally(scene);

  let options = initialOptions;
  let reducedMotion = reduceMotion;
  let current = cameraPreset(options);
  let flight = null;
  let active = true;
  let disposed = false;
  let aspect = 640 / 510;
  let frameId = 0;
  let overheadBlend = 0;
  let rallyTime = 0;
  let lastRallyFrame = null;

  function cameraPreset(settings) {
    return { ...views[settings.view], zoom: settings.zoom };
  }

  function applyLighting(lighting) {
    const night = lighting === 'night';
    ambient.color.setHex(night ? 0x9caec8 : 0xf4f4e8);
    ambient.groundColor.setHex(night ? 0x5d6474 : 0xb6b2a1);
    ambient.intensity = night ? .73 : 1.54;
    key.color.setHex(night ? 0xb8c5dd : 0xffefd7);
    key.intensity = night ? .39 : 2.35;
    floodlights.forEach(light => { light.intensity = night ? 21 : 0; });
    lampFace.emissiveIntensity = night ? 1.25 : 0;
    shadowFloor.material.opacity = night ? .10 : .16;
  }

  function renderCamera() {
    const rise = reducedMotion ? 0 : overheadBlend;
    const overhead = views.overhead;
    const zoom = current.zoom + (1 - current.zoom) * rise;
    const frameHeight = current.height + (overhead.height - current.height) * rise;
    const frameWidth = current.width + (overhead.width - current.width) * rise;
    const height = Math.max(frameHeight, frameWidth / aspect) / (2 * zoom);
    camera.top = height;
    camera.bottom = -height;
    camera.left = -height * aspect;
    camera.right = height * aspect;

    const rotation = overhead.azimuth - current.azimuth;
    const azimuth = current.azimuth + Math.atan2(Math.sin(rotation), Math.cos(rotation)) * rise;
    const elevation = current.elevation + (overhead.elevation - current.elevation) * rise;
    const target = current.target * (1 - rise);
    const radius = 33;
    const horizontal = radius * Math.cos(elevation);
    camera.position.set(
      horizontal * Math.sin(azimuth),
      radius * Math.sin(elevation) + target,
      horizontal * Math.cos(azimuth),
    );
    camera.lookAt(0, target, 0);
    camera.updateProjectionMatrix();
    renderer.render(scene, camera);
  }

  function resize() {
    const { clientWidth, clientHeight } = host;
    if (!clientWidth || !clientHeight) return;
    aspect = clientWidth / clientHeight;
    renderer.setSize(clientWidth, clientHeight, false);
    scheduleFrame();
  }

  function draw(time) {
    frameId = 0;
    if (!active || disposed) return;

    if (flight) {
      const { from, to, start } = flight;
      const progress = Math.min(1, (time - start) / 400);
      const eased = 1 - (1 - progress) ** 3;
      current = Object.fromEntries(Object.keys(to).map(key => [key, from[key] + (to[key] - from[key]) * eased]));
      if (progress === 1) flight = null;
    }
    if (!reducedMotion) {
      if (lastRallyFrame !== null) rallyTime += Math.min((time - lastRallyFrame) / 1000, .1);
      lastRallyFrame = time;
      rally.setTime(rallyTime);
    }

    renderCamera();
    if (!reducedMotion || flight) scheduleFrame();
  }

  function scheduleFrame() {
    if (!active || disposed || frameId) return;
    frameId = requestAnimationFrame(draw);
  }

  function moveCamera(next, animate) {
    if (animate && !reducedMotion && active) {
      const rotation = Math.atan2(Math.sin(next.azimuth - current.azimuth), Math.cos(next.azimuth - current.azimuth));
      flight = { from: current, to: { ...next, azimuth: current.azimuth + rotation }, start: performance.now() };
    } else {
      current = next;
      flight = null;
    }
    scheduleFrame();
  }

  const observer = new ResizeObserver(resize);

  function dispose() {
    if (disposed) return;
    disposed = true;
    cancelAnimationFrame(frameId);
    observer.disconnect();
    canvas.removeEventListener('webglcontextlost', lose);
    rally.dispose();
    geometry.forEach(item => item.dispose());
    materials.forEach(item => item.dispose());
    textures.forEach(item => item.dispose());
    key.shadow.map?.dispose();
    renderer.dispose();
    if (!context.isContextLost()) renderer.forceContextLoss();
    canvas.remove();
  }

  function lose() {
    dispose();
    onLose();
  }

  canvas.addEventListener('webglcontextlost', lose);
  observer.observe(host);
  applyLighting(options.lighting);
  resize();

  return {
    dispose,
    setOptions(next) {
      const previous = options;
      options = next;
      if (next.lighting !== previous.lighting) applyLighting(next.lighting);
      if (next.view !== previous.view) moveCamera(cameraPreset(next), true);
      else if (next.zoom !== previous.zoom) moveCamera({ ...(flight?.to ?? current), zoom: next.zoom }, false);
      scheduleFrame();
    },
    setScrollProgress(progress) {
      const { rise } = courtJourney(progress);
      if (rise === overheadBlend) return;
      overheadBlend = rise;
      scheduleFrame();
    },
    orbit(azimuth, elevation) {
      moveCamera({
        ...current,
        zoom: options.zoom,
        azimuth: current.azimuth + azimuth,
        elevation: options.view === 'overhead'
          ? views.overhead.elevation
          : Math.max(.16, Math.min(1.37, current.elevation + elevation)),
      }, false);
    },
    resetView() {
      moveCamera(cameraPreset(options), true);
    },
    setReducedMotion(next) {
      if (next === reducedMotion) return;
      reducedMotion = next;
      lastRallyFrame = null;
      if (next && flight) moveCamera(flight.to, false);
      scheduleFrame();
    },
    setActive(next) {
      if (next === active) return;
      active = next;
      lastRallyFrame = null;
      if (active) scheduleFrame();
      else {
        cancelAnimationFrame(frameId);
        frameId = 0;
        if (flight) moveCamera(flight.to, false);
      }
    },
  };
}
