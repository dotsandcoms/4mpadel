import {
  CircleGeometry, CylinderGeometry, ExtrudeGeometry, Group, Mesh, MeshBasicMaterial,
  MeshStandardMaterial, Path, Shape, SphereGeometry, Vector3,
} from 'three';

const duration = 7.2;
const ground = .036;
const ballRadius = .085;
const up = new Vector3(0, 1, 0);

// Contact order alternates ends and visits both players on each team.
const shots = [
  { time: 0, position: [-2.30, 1.20, 4.47], bounce: .72, lift: .95 },
  { time: 1.82, position: [2.22, 1.02, -4.79], bounce: .70, lift: 1.01 },
  { time: 3.58, position: [2.20, 1.13, 5.00], bounce: .72, lift: 1.08 },
  { time: 5.37, position: [-2.19, 1.29, -5.13], bounce: .75, lift: .99 },
];

const players = [
  { home: [-1.80, 5.49], hitter: [-1.66, 4.87], facing: -1, shirt: 0xbb7055, shorts: 0x455249, skin: 0xc18760, hair: 0x4e3a31, cap: 0xeae0c5 },
  { home: [2.31, -5.65], hitter: [1.60, -5.13], facing: 1, shirt: 0xe8e2c9, shorts: 0x5c7460, skin: 0x94624a, hair: 0x3e312a, cap: null },
  { home: [2.51, 5.81], hitter: [2.80, 5.40], facing: -1, shirt: 0xc58166, shorts: 0x515746, skin: 0xe0ac83, hair: 0x684c39, cap: null },
  { home: [-2.34, -5.95], hitter: [-2.80, -5.48], facing: 1, shirt: 0xd9dfbd, shorts: 0x607767, skin: 0xad795b, hair: 0x3f362e, cap: 0x6f836b },
];

const mix = (start, end, ratio) => start + (end - start) * ratio;
const clamp = value => Math.min(1, Math.max(0, value));
const ease = value => {
  const bounded = clamp(value);
  return bounded * bounded * (3 - 2 * bounded);
};
const loop = (value, span) => ((value % span) + span) % span;

function racketHead() {
  const outline = new Shape();
  outline.moveTo(0, .20);
  outline.bezierCurveTo(-.063, .22, -.186, .30, -.193, .417);
  outline.bezierCurveTo(-.198, .558, -.13, .625, 0, .625);
  outline.bezierCurveTo(.13, .625, .198, .558, .193, .417);
  outline.bezierCurveTo(.186, .30, .063, .22, 0, .20);
  for (const [x, y] of [[0, .36], [-.065, .415], [.065, .415], [0, .463], [-.079, .503], [.079, .503], [0, .546]]) {
    const hole = new Path();
    hole.absarc(x, y, .020, 0, Math.PI * 2, true);
    outline.holes.push(hole);
  }

  return new ExtrudeGeometry(outline, {
    depth: .028, bevelEnabled: true, bevelSegments: 1, steps: 1, bevelSize: .009, bevelThickness: .006, curveSegments: 7,
  }).translate(0, 0, -.014);
}

function traceFlight(time, out) {
  let index = shots.findLastIndex(shot => shot.time <= time);
  if (index === -1) index = 0;
  const start = shots[index];
  const next = shots[(index + 1) % shots.length];
  const progress = (time - start.time) / ((next.time || duration) - start.time);
  const { bounce } = start;
  const parabola = progress < bounce ? progress / bounce : (progress - bounce) / (1 - bounce);
  const bouncing = progress >= bounce;
  const floor = ground + ballRadius;
  const y = bouncing
    ? mix(floor, next.position[1], parabola) + .38 * 4 * parabola * (1 - parabola)
    : mix(start.position[1], floor, parabola) + start.lift * 4 * parabola * (1 - parabola);
  const distance = progress < bounce
    ? progress * 1.11
    : bounce * 1.11 + (progress - bounce) * (1 - bounce * 1.11) / (1 - bounce);
  out.set(mix(start.position[0], next.position[0], distance), y, mix(start.position[2], next.position[2], distance));
}

export function createCourtRally(scene) {
  const group = new Group();
  group.name = '4M doubles rally';
  const sphere = new SphereGeometry(1, 12, 9);
  const cylinder = new CylinderGeometry(1, 1, 1, 9);
  const jerseyGeometry = new CylinderGeometry(.276, .178, .43, 14);
  const capGeometry = new SphereGeometry(1, 12, 7, 0, Math.PI * 2, 0, Math.PI * .52);
  const disk = new CircleGeometry(1, 21);
  const headShape = racketHead();
  const sharedGeometries = [sphere, cylinder, jerseyGeometry, capGeometry, disk, headShape];
  const matteMaterials = new Map();

  function matte(color) {
    if (!matteMaterials.has(color)) {
      matteMaterials.set(color, new MeshStandardMaterial({ color, roughness: .85 }));
    }
    return matteMaterials.get(color);
  }

  function part(parent, geometry, material, scale, position = [0, 0, 0]) {
    const mesh = new Mesh(geometry, material);
    mesh.scale.set(...scale);
    mesh.position.set(...position);
    parent.add(mesh);
    return mesh;
  }

  function shadowLayers(scales, opacity) {
    const shadow = new Group();
    for (const [index, [x, z]] of scales.entries()) {
      const material = new MeshBasicMaterial({ color: 0x304136, transparent: true, opacity, depthWrite: false });
      const layer = part(shadow, disk, material, [x, z, 1], [0, index * .00015, 0]);
      layer.rotation.x = -Math.PI / 2;
    }
    shadow.renderOrder = 2;
    group.add(shadow);
    return shadow;
  }

  function makePlayer(config, index) {
    const person = new Group();
    person.name = 'Doubles player ' + (index + 1);
    group.add(person);
    const skin = matte(config.skin);
    const clothes = matte(config.shirt);
    const shorts = matte(config.shorts);
    const shoe = matte(0xf0eddb);
    const trim = matte(0xa3ae99);
    const hair = matte(config.hair);
    const cap = config.cap ? matte(config.cap) : hair;
    const playerShadow = shadowLayers([[.46, .35], [.37, .28], [.28, .22]], .047);

    const upperBody = new Group();
    person.add(upperBody);
    part(upperBody, jerseyGeometry, clothes, [1, 1, .64], [0, 1.10, .015]);
    part(upperBody, sphere, shorts, [.216, .118, .139], [0, .86, -.006]);
    part(upperBody, cylinder, skin, [.071, .13, .07], [0, 1.361, .012]);
    part(upperBody, sphere, skin, [.132, .156, .129], [0, 1.505, .018]);
    part(upperBody, sphere, skin, [.031, .047, .035], [.123, 1.504, .017]);
    part(upperBody, sphere, skin, [.031, .047, .035], [-.123, 1.504, .017]);
    part(upperBody, sphere, skin, [.025, .033, .039], [0, 1.490, .135]);
    part(upperBody, capGeometry, cap, [.141, .126, .135], [0, 1.555, .013]);
    if (config.cap) part(upperBody, sphere, cap, [.123, .018, .118], [0, 1.552, .107]);
    else part(upperBody, sphere, hair, [.062, .068, .067], [0, 1.553, -.120]);

    function upperArm() {
      return {
        sleeve: part(person, cylinder, clothes, [.093, 1, .091]),
        upper: part(person, cylinder, skin, [.063, 1, .063]),
        lower: part(person, cylinder, skin, [.050, 1, .050]),
        elbow: part(person, sphere, skin, [.060, .063, .064]),
        hand: part(person, sphere, skin, [.057, .074, .047]),
      };
    }

    function leg() {
      return {
        upper: part(person, cylinder, shorts, [.112, 1, .108]),
        knee: part(person, sphere, skin, [.082, .081, .081]),
        lower: part(person, cylinder, skin, [.068, 1, .068]),
        socks: part(person, cylinder, shoe, [.072, 1, .073]),
        sole: part(person, sphere, trim, [.095, .035, .17]),
        shoe: part(person, sphere, shoe, [.101, .059, .171]),
      };
    }

    const racket = new Group();
    person.add(racket);
    part(racket, cylinder, matte(0x354c44), [.037, .23, .037], [0, .079, 0]);
    for (const y of [0, .040, .080, .120]) part(racket, cylinder, matte(0x748575), [.039, .012, .039], [0, y, 0]);
    part(racket, headShape, matte(config.facing > 0 ? 0x547368 : 0x815e50), [1, 1, 1]);
    part(racket, sphere, matte(0xd3b88b), [.078, .017, .022], [0, .59, .014]);

    return {
      ...config, person, upperBody, racket, playerShadow,
      arms: [upperArm(), upperArm()],
      legs: [leg(), leg()],
    };
  }

  const figures = players.map(makePlayer);
  const ballMaterial = new MeshStandardMaterial({
    color: 0xe8c575, roughness: .68, emissive: 0x9a7336, emissiveIntensity: .25,
  });
  const ball = part(group, sphere, ballMaterial, [ballRadius, ballRadius, ballRadius]);
  ball.name = 'Rally ball';
  const ballShadow = shadowLayers([[.15, .145], [.095, .09]], .1);
  ballShadow.name = 'Rally ball contact shadow';
  scene.add(group);

  // Reuse the small set of vector helpers in the time-driven pose update.
  const axis = new Vector3();
  const shoulder = new Vector3();
  const elbow = new Vector3();
  const grip = new Vector3();
  const gripFrom = new Vector3();
  const gripTo = new Vector3();
  const heading = new Vector3();
  const headingFrom = new Vector3();
  const headingTo = new Vector3();
  const partPoint = new Vector3();
  const hip = new Vector3();
  const knee = new Vector3();
  const foot = new Vector3();
  const boot = new Vector3();

  function connect(mesh, from, to) {
    axis.subVectors(to, from);
    const height = axis.length();
    mesh.position.copy(from).addScaledVector(axis, .5);
    mesh.scale.y = height;
    mesh.quaternion.setFromUnitVectors(up, axis.multiplyScalar(1 / Math.max(height, .001)));
  }

  function armPose(rig, drop, side, hold) {
    shoulder.set(side * .226, 1.248 + drop, .008);
    elbow.set(side * .284 + hold.x * .13, .984 + drop * .55, hold.z * .52 - .038);
    partPoint.copy(shoulder).lerp(elbow, .44);
    connect(rig.sleeve, shoulder, partPoint);
    connect(rig.upper, partPoint, elbow);
    connect(rig.lower, elbow, hold);
    rig.elbow.position.copy(elbow);
    rig.hand.position.copy(hold);
  }

  function legPose(rig, drop, side, step, stride) {
    const lift = Math.max(0, step) * .11;
    hip.set(side * .124, .845 + drop, 0);
    knee.set(side * (.156 + stride * .062), .462 + drop * .45 + lift * .31, .11 + step * .07);
    foot.set(side * (.162 + stride * .081), .104 + lift, -.034 + step * .19);
    boot.copy(knee).lerp(foot, .50);
    connect(rig.upper, hip, knee);
    connect(rig.lower, knee, boot);
    connect(rig.socks, boot, foot);
    rig.knee.position.copy(knee);
    rig.sole.position.copy(foot).addScaledVector(up, -.025);
    rig.sole.position.z += .08;
    rig.shoe.position.copy(foot).addScaledVector(up, -.007);
    rig.shoe.position.z += .08;
  }

  function strokePose(actor, hit, phase) {
    const hitX = (hit.position[0] - actor.hitter[0]) * actor.facing;
    const hitY = hit.position[1] - ground;
    const hitZ = (hit.position[2] - actor.hitter[1]) * actor.facing;

    const ready = [.36, .984, .26, .36, .839, .38];
    const draw = [.52, .95, -.22, .63, .62, -.43];
    const contact = [hitX - .24, hitY - .31, hitZ - .10, .24, .31, .10];
    const finish = [-.12, 1.367, .42, -.71, .67, .19];
    let start = ready;
    let end = ready;
    let blend = 0;

    if (phase >= -.66 && phase < -.19) {
      end = draw;
      blend = (phase + .66) / .47;
    } else if (phase >= -.19 && phase < 0) {
      start = draw;
      end = contact;
      blend = (phase + .19) / .19;
    } else if (phase >= 0 && phase < .28) {
      start = contact;
      end = finish;
      blend = phase / .28;
    } else if (phase >= .28 && phase < .82) {
      start = finish;
      blend = (phase - .28) / .54;
    }

    gripFrom.set(start[0], start[1], start[2]);
    gripTo.set(end[0], end[1], end[2]);
    headingFrom.set(start[3], start[4], start[5]).normalize();
    headingTo.set(end[3], end[4], end[5]).normalize();
    grip.lerpVectors(gripFrom, gripTo, ease(blend));
    heading.lerpVectors(headingFrom, headingTo, ease(blend)).normalize();
  }

  function updatePlayer(actor, index, time) {
    const hit = shots[index];
    const phase = loop(time - hit.time + duration / 2, duration) - duration / 2;
    const approach = ease((phase + .75) / .75) * ease((.85 - phase) / .85);
    const split = Math.sin(time * (Math.PI * 8 / duration) + index * 1.3);
    const tracking = (1 - approach) * ball.position.x * .126;
    const x = mix(actor.home[0], actor.hitter[0], approach) + tracking;
    const z = mix(actor.home[1], actor.hitter[1], approach) + (1 - approach) * split * .125;
    actor.person.position.set(x, ground, z);
    actor.person.rotation.y = actor.facing < 0 ? Math.PI : 0;
    actor.playerShadow.position.set(x + .043, ground + .002, z + .026);
    const drop = -.02 - .053 * (1 - approach) * Math.abs(split);
    actor.upperBody.position.y = drop;
    actor.upperBody.rotation.y = actor.facing * approach * Math.sin(phase * 3.2) * .22;
    const stride = .66 + approach * .34;
    for (let leg = 0; leg < 2; leg++) {
      const side = leg ? 1 : -1;
      legPose(actor.legs[leg], drop, side, side * split * mix(.20, .65, approach), stride);
    }

    strokePose(actor, hit, phase);
    armPose(actor.arms[1], drop, 1, grip);
    actor.racket.position.copy(grip);
    actor.racket.quaternion.setFromUnitVectors(up, heading);
    grip.set(-.31 - approach * .14, .927 + approach * .16, .29 - split * .052);
    armPose(actor.arms[0], drop, -1, grip);
  }

  function setTime(seconds) {
    const time = loop(seconds + .32, duration);
    traceFlight(time, ball.position);
    ballShadow.position.set(ball.position.x + .025, ground + .002, ball.position.z + .017);
    ballShadow.scale.setScalar(.68 + ball.position.y * .26);
    ballShadow.children.forEach(layer => { layer.material.opacity = mix(.12, .035, clamp(ball.position.y / 2.4)); });
    figures.forEach((actor, index) => updatePlayer(actor, index, time));
  }

  setTime(0);

  return {
    setTime,
    dispose() {
      scene.remove(group);
      sharedGeometries.forEach(item => item.dispose());
      matteMaterials.forEach(item => item.dispose());
      ballMaterial.dispose();
      [...figures.map(figure => figure.playerShadow), ballShadow].forEach(shadow => {
        shadow.children.forEach(layer => layer.material.dispose());
      });
    },
  };
}
