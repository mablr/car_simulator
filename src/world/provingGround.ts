import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Ground, GroundSample } from '../physics/ground';
import { Obstacle, ObstacleSet } from '../physics/obstacles';
import { clamp, smoothstep } from '../physics/util';
import { createGlowTexture, enhanceRoadMaterial, SHARED_NIGHT_UNIFORM } from '../render/shaders';
import { drawn, lettering } from '../render/texture';
import type { MapAtmosphere } from './cityGround';
import { CHART, type Chart, type Loose, noiseTexture, tumble, type World, worldUv } from './kit';

/**
 * Test map: a Night City cyber test track with a long wet straight, a skidpad,
 * a washboard, speed humps, a crest, neon boundary curbs, glowing pylons and a crash test area.
 */
const STRAIGHT = { x0: -60, x1: 60, z0: -200, z1: 1400 };
const PAD = { x: 170, z: 40, r: 120 };
const WASHBOARD = { x0: 24, x1: 34, z0: 120, z1: 200 };
const HUMPS = { x0: 24, x1: 34, z0: 230, z1: 300 };
const CREST = { x0: -50, x1: -22, z0: 150, z1: 290 };

type Zone = { x0: number; x1: number; z0: number; z1: number };
const edgeFade = (v: number, a: number, b: number, w: number) => smoothstep(a, a + w, v) * (1 - smoothstep(b - w, b, v));

function height(x: number, z: number) {
  let h = 0;
  if (x > WASHBOARD.x0 && x < WASHBOARD.x1 && z > WASHBOARD.z0 && z < WASHBOARD.z1) {
    // Left and right sides out of phase: works the anti-roll bars.
    const phase = x < (WASHBOARD.x0 + WASHBOARD.x1) / 2 ? 0 : Math.PI;
    const blend = smoothstep(0, 0.6, Math.abs(x - (WASHBOARD.x0 + WASHBOARD.x1) / 2));
    const wave = 0.5 - 0.5 * Math.cos(((z - WASHBOARD.z0) * 2 * Math.PI) / 5 + phase);
    h += 0.07 * (0.5 + (wave - 0.5) * blend) * edgeFade(z, WASHBOARD.z0, WASHBOARD.z1, 4) * edgeFade(x, WASHBOARD.x0, WASHBOARD.x1, 0.8);
  }
  if (x > HUMPS.x0 && x < HUMPS.x1 && z > HUMPS.z0 && z < HUMPS.z1) {
    const local = (z - HUMPS.z0) % 23;
    if (local > 8 && local < 12) h += 0.1 * Math.sin(((local - 8) / 4) * Math.PI) ** 2 * edgeFade(x, HUMPS.x0, HUMPS.x1, 0.8);
  }
  if (x > CREST.x0 && x < CREST.x1 && z > CREST.z0 && z < CREST.z1) {
    h += 3.2 * Math.sin(((z - CREST.z0) / (CREST.z1 - CREST.z0)) * Math.PI) ** 2 * edgeFade(x, CREST.x0, CREST.x1, 9);
  }
  return h;
}

/** Distance outside the tarmac, m (0 when on it) */
function offRoad(x: number, z: number) {
  const dx = Math.max(STRAIGHT.x0 - x, x - STRAIGHT.x1, 0);
  const dz = Math.max(STRAIGHT.z0 - z, z - STRAIGHT.z1, 0);
  return Math.min(Math.hypot(dx, dz), Math.max(0, Math.hypot(x - PAD.x, z - PAD.z) - PAD.r));
}

function groundHeight(x: number, z: number) {
  const off = offRoad(x, z);
  if (off === 0) return height(x, z);
  const rough = Math.sin(x * 1.7 + z * 0.4) * Math.sin(z * 1.3 - x * 0.6) + 0.6 * Math.sin(x * 0.31) * Math.sin(z * 0.37);
  return 0.018 * rough * clamp(off / 3, 0, 1);
}

export const provingGround: Ground & {
  sample(x: number, z: number, out?: GroundSample): GroundSample;
  sampleAt(x: number, y: number, z: number, out?: GroundSample): GroundSample;
} = {
  sample(x, z, out): GroundSample {
    const e = 0.05;
    const h = groundHeight(x, z);
    const nx = (groundHeight(x - e, z) - groundHeight(x + e, z)) / (2 * e);
    const nz = (groundHeight(x, z - e) - groundHeight(x, z + e)) / (2 * e);
    const inv = 1 / Math.hypot(nx, 1, nz);
    const grass = offRoad(x, z) > 0;
    if (out) {
      out.height = h;
      out.normal.set(nx * inv, inv, nz * inv);
      out.grip = grass ? 0.5 : 1;
      out.drag = grass ? 5 : 1;
      out.kind = grass ? 'grass' : 'asphalt';
      out.kerb = undefined;
      return out;
    }
    return {
      height: h,
      normal: new THREE.Vector3(nx * inv, inv, nz * inv),
      grip: grass ? 0.5 : 1,
      drag: grass ? 5 : 1,
      kind: grass ? 'grass' : 'asphalt',
    };
  },
  sampleAt(x, _y, z, out): GroundSample {
    return this.sample(x, z, out);
  },
};

function flat(w: number, l: number, x: number, z: number, sx = 1, sz = 1) {
  return new THREE.PlaneGeometry(w, l, sx, sz).rotateX(-Math.PI / 2).translate(x, 0, z);
}

/** High-contrast Cyberpunk glowing track board with dark obsidian background and neon frame */
function label(text: string, w: number, h: number, accent: string) {
  const height = Math.round((512 * h) / w);
  return drawn(512, height, (ctx) => {
    ctx.fillStyle = '#09101d';
    ctx.fillRect(0, 0, 512, height);
    ctx.strokeStyle = accent;
    ctx.lineWidth = Math.max(8, height * 0.06);
    ctx.strokeRect(10, 10, 492, height - 20);
    ctx.fillStyle = accent;
    ctx.fillRect(10, 10, 22, height - 20);
    lettering(ctx, text, `700 ${height * 0.58}px`, '#eff9ff', 266, height * 0.54, undefined, 450);
  });
}

/** Box whose first `plain` sides take material 0 and the rest material 1, in two draw calls rather than six */
function twoSided(box: THREE.BoxGeometry, plain: number) {
  box.clearGroups();
  box.addGroup(0, plain * 6, 0);
  box.addGroup(plain * 6, 36 - plain * 6, 1);
  return box;
}

/** Dark brutalist concrete barrier with bold Cyberpunk 2077 yellow & black hazard chevrons */
function stripes(w: number, h: number) {
  const [width, height] = [Math.round(64 * w), Math.round(64 * h)];
  return drawn(width, height, (ctx) => {
    ctx.fillStyle = '#363d4b';
    ctx.fillRect(0, 0, width, height);
    const band = Math.min(height * 0.34, 28);
    const top = height * 0.18;
    ctx.beginPath();
    ctx.rect(0, top, width, band);
    ctx.clip();
    for (let x = -40; x < width + 40; x += 20) {
      ctx.fillStyle = x % 40 ? '#12151c' : '#fcee0a';
      ctx.beginPath();
      ctx.moveTo(x, top + band);
      ctx.lineTo(x + 20, top + band);
      ctx.lineTo(x + 20 + band, top);
      ctx.lineTo(x + band, top);
      ctx.fill();
    }
  });
}

export class ProvingGround implements World {
  readonly name = 'Test track';
  readonly atmosphere: MapAtmosphere = 'night';
  readonly haze: World['haze'] = [420, 3400];
  readonly group = new THREE.Group();
  readonly ground = provingGround;
  readonly start = { x: 0, z: 0, heading: 0 };
  readonly shadowReach = 14;
  readonly chart: Chart = {
    bounds: [-140, -260, 320, 1440],
    background: CHART.green,
    north: false,
    labels: [
      { x: PAD.x, z: PAD.z, text: 'Skidpad' },
      { x: 29, z: 160, text: 'Washboard' },
      { x: 29, z: 265, text: 'Humps' },
      { x: -36, z: 220, text: 'Crest' },
      { x: 35, z: 75, text: 'Crash test' },
      { x: -34, z: 55, text: 'Movable' },
    ],
    paint: (ctx) => {
      const zone = (z: Zone) => ctx.fillRect(z.x0, z.z0, z.x1 - z.x0, z.z1 - z.z0);
      ctx.fillStyle = '#242c38';
      zone(STRAIGHT);
      ctx.beginPath();
      ctx.arc(PAD.x, PAD.z, PAD.r, 0, 7);
      ctx.fill();
      ctx.fillStyle = CHART.road;
      for (const z of [WASHBOARD, HUMPS, CREST]) zone(z);
      ctx.strokeStyle = '#00e8ff';
      for (const r of [30, 50, 80]) {
        ctx.beginPath();
        ctx.arc(PAD.x, PAD.z, r, 0, 7);
        ctx.stroke();
      }
      ctx.fillStyle = '#fcee0a';
      for (const o of this.obstacles.items) {
        if (o.shape.kind !== 'box') continue;
        const { x, z } = o.shape.half;
        ctx.fillRect(o.position.x - Math.max(x, 0.6), o.position.z - Math.max(z, 0.6), Math.max(x, 0.6) * 2, Math.max(z, 0.6) * 2);
      }
    },
  };
  readonly cones: Loose[] = [];
  /** Everything solid, for the physics */
  readonly obstacles = new ObstacleSet();
  private readonly movable: { obstacle: Obstacle; mesh: THREE.Mesh }[] = [];
  private readonly signs: { obstacle: Obstacle; group: THREE.Group; loose: Loose | null }[] = [];
  private readonly coneMesh: THREE.InstancedMesh;
  private readonly coneHome: THREE.Vector3[] = [];
  private readonly _invRot = new THREE.Quaternion();
  private readonly _mat = new THREE.Matrix4();
  private readonly _quat = new THREE.Quaternion();
  private readonly _one = new THREE.Vector3(1, 1, 1);
  private readonly _local = new THREE.Vector3();
  private readonly _side = new THREE.Vector3();
  private conesDirty = true;
  private paintMat!: THREE.MeshStandardMaterial;
  private boundaryMat!: THREE.MeshStandardMaterial;
  private railNeonMat?: THREE.MeshBasicMaterial;
  private archNeonMat?: THREE.MeshBasicMaterial;
  private archGlowMat?: THREE.MeshBasicMaterial;
  private apexMat?: THREE.MeshBasicMaterial;
  private pylonBandMat?: THREE.MeshBasicMaterial;
  private pylonHaloMat?: THREE.MeshBasicMaterial;
  private pylonPoolMat?: THREE.MeshBasicMaterial;

  constructor() {
    const asphaltMap = noiseTexture([18, 21, 28], 18, 0.8, 1 / 7);
    const asphalt = enhanceRoadMaterial(new THREE.MeshStandardMaterial({ map: asphaltMap, roughness: 0.54 }), {
      wetness: 1.08,
      puddleRoughness: 0.075,
      dampRoughness: 0.58,
      neonReflection: 1.05,
      envMapIntensity: 1.35,
    });
    const grass = new THREE.MeshStandardMaterial({ map: noiseTexture([14, 24, 26], 20, 2.2, 1 / 16), roughness: 0.92 });
    // Infinite Tron Cyber Arena floor: procedural fwidth-antialiased neon grid fading smoothly into midnight horizon
    grass.onBeforeCompile = (shader) => {
      shader.uniforms.uGridNight = SHARED_NIGHT_UNIFORM;
      shader.vertexShader = shader.vertexShader
        .replace('#include <common>', '#include <common>\nvarying vec3 vGridWorldPos;\n')
        .replace('#include <project_vertex>', '#include <project_vertex>\nvGridWorldPos = ( modelMatrix * vec4( transformed, 1.0 ) ).xyz;\n');
      shader.fragmentShader = shader.fragmentShader
        .replace('#include <common>', '#include <common>\nuniform float uGridNight;\nvarying vec3 vGridWorldPos;\n')
        .replace(
          '#include <color_fragment>',
          /* glsl */ `
#include <color_fragment>
{
	float gNight = clamp( uGridNight, 0.0, 1.0 );
	vec2 gp = vGridWorldPos.xz;
	float gDist = length( gp - vec2( 40.0, 420.0 ) );
	float gFarDark = smoothstep( 180.0, 1400.0, gDist );
	vec3 cyberFloor = mix( vec3( 0.016, 0.022, 0.044 ), vec3( 0.008, 0.012, 0.026 ), gNight );
	diffuseColor.rgb = mix( diffuseColor.rgb * mix( 0.90, 0.68, gNight ), cyberFloor, gFarDark * 0.85 );
}
`,
        )
        .replace(
          '#include <opaque_fragment>',
          /* glsl */ `
{
	float gNight = clamp( uGridNight, 0.0, 1.0 );
	vec2 gp = vGridWorldPos.xz;
	// Fade out cleanly under the main tarmac footprint while glowing across the infinite cyber arena skirt
	float dxStr = max( max( -62.0 - gp.x, gp.x - 62.0 ), 0.0 );
	float dzStr = max( max( -202.0 - gp.y, gp.y - 1402.0 ), 0.0 );
	float offTrack = min( length( vec2( dxStr, dzStr ) ), max( 0.0, length( gp - vec2( 170.0, 40.0 ) ) - 122.0 ) );
	float trackClear = smoothstep( 4.0, 26.0, offTrack );
	float camDist = length( vGridWorldPos - cameraPosition );
	float horizonFade = 1.0 - smoothstep( 1600.0, 4600.0, camDist );
	if ( trackClear > 0.005 && horizonFade > 0.005 ) {
		// Major 48 m electric-cyan grid + finer 12 m sub-grid with derivative antialiasing (zero moire at 200 m!)
		vec2 pMaj = gp / 48.0;
		vec2 fwMaj = max( fwidth( pMaj ), vec2( 0.002 ) );
		vec2 dMaj = abs( fract( pMaj - 0.5 ) - 0.5 ) / fwMaj;
		float lineMaj = ( 1.0 - min( min( dMaj.x, dMaj.y ), 1.0 ) ) * ( 1.0 - smoothstep( 0.14, 0.45, max( fwMaj.x, fwMaj.y ) ) );

		vec2 pSub = gp / 12.0;
		vec2 fwSub = max( fwidth( pSub ), vec2( 0.002 ) );
		vec2 dSub = abs( fract( pSub - 0.5 ) - 0.5 ) / fwSub;
		float lineSub = ( 1.0 - min( min( dSub.x, dSub.y ), 1.0 ) ) * ( 1.0 - smoothstep( 0.10, 0.36, max( fwSub.x, fwSub.y ) ) );

		// Subtle hot-magenta intersection pulses on alternating major nodes
		vec2 majCell = floor( pMaj + 0.5 );
		float nodeHit = max( 0.0, 1.0 - length( fract( pMaj + 0.5 ) - 0.5 ) * 14.0 );
		float nodeAlt = step( 0.5, fract( ( majCell.x + majCell.y ) * 0.5 ) );
		vec3 nodeCol = mix( vec3( 0.0, 0.92, 1.0 ), vec3( 1.0, 0.14, 0.48 ), nodeAlt );

		vec3 gridGlow =
			vec3( 0.00, 0.86, 1.00 ) * lineMaj * 0.48 +
			vec3( 0.06, 0.46, 0.72 ) * lineSub * 0.18 +
			nodeCol * nodeHit * 0.55;
		outgoingLight += gridGlow * trackClear * horizonFade * mix( 0.48, 1.0, gNight );
	}
}
#include <opaque_fragment>
`,
        );
    };
    grass.customProgramCacheKey = () => 'proving-cyber-grid-v1';
    const layer = (order: number) => ({ polygonOffset: true, polygonOffsetFactor: -order, polygonOffsetUnits: -order * 4 });
    const add = (geo: THREE.BufferGeometry, mat: THREE.Material) => {
      geo.computeBoundingBox();
      geo.computeBoundingSphere();
      const m = new THREE.Mesh(geo, mat);
      m.receiveShadow = true;
      m.matrixAutoUpdate = false;
      m.updateMatrix();
      this.group.add(m);
      return m;
    };

    add(worldUv(flat(12000, 12000, 0, 600)).translate(0, -0.03, 0), grass);
    add(worldUv(flat(120, 1600, 0, 600)), asphalt);
    add(worldUv(new THREE.CircleGeometry(PAD.r, 128).rotateX(-Math.PI / 2).translate(PAD.x, -0.004, PAD.z)), asphalt);

    // Relief patches, tinted so they read sharply under midnight cyber lighting
    const patch = (zone: Zone, step: number, tint: number, emissive: number) => {
      const w = zone.x1 - zone.x0;
      const l = zone.z1 - zone.z0;
      const geo = flat(w, l, (zone.x0 + zone.x1) / 2, (zone.z0 + zone.z1) / 2, Math.round(w / step), Math.round(l / step));
      const p = geo.attributes.position;
      for (let i = 0; i < p.count; i++) p.setY(i, height(p.getX(i), p.getZ(i)));
      geo.computeVertexNormals();
      const mat = enhanceRoadMaterial(
        new THREE.MeshStandardMaterial({
          map: asphaltMap,
          color: tint,
          emissive,
          emissiveIntensity: 0.52,
          roughness: 0.52,
          ...layer(1),
        }),
        { wetness: 0.96, puddleRoughness: 0.09, dampRoughness: 0.58, neonReflection: 0.95 },
      );
      add(worldUv(geo), mat).castShadow = true;
    };
    patch(WASHBOARD, 0.25, 0x6c96be, 0x0c344a);
    patch(HUMPS, 0.25, 0xb87e5c, 0x3a1a08);
    patch(CREST, 1, 0x7682c2, 0x1e1848);

    // Painted cyber lane markings (cyan-white) & iconic Cyberpunk 2077 yellow track boundary curbs
    const paint = new THREE.MeshStandardMaterial({
      color: 0xdaf6ff,
      emissive: 0x00e4ff,
      emissiveIntensity: 0.64,
      roughness: 0.42,
      ...layer(2),
    });
    const boundary = new THREE.MeshStandardMaterial({
      color: 0xfcee0a,
      emissive: 0xfcee0a,
      emissiveIntensity: 0.95,
      roughness: 0.38,
      ...layer(2),
    });
    this.paintMat = paint;
    this.boundaryMat = boundary;
    for (const x of [-59.4, 59.4]) add(flat(0.32, 1596, x, 600), boundary);
    for (const x of [-5.5, 5.5]) add(flat(0.2, 1596, x, 600), paint);
    const dash = new THREE.InstancedMesh(flat(0.15, 3, 0, 0), paint, 178);
    const dashMat = new THREE.Matrix4();
    for (let i = 0; i < 178; i++) dash.setMatrixAt(i, dashMat.makeTranslation(0, 0, -196 + i * 9));
    dash.instanceMatrix.needsUpdate = true;
    dash.computeBoundingBox();
    dash.computeBoundingSphere();
    dash.receiveShadow = true;
    dash.matrixAutoUpdate = false;
    dash.updateMatrix();
    this.group.add(dash);
    add(flat(11, 0.6, 0, 3), boundary);
    for (const r of [30, 50, 80]) {
      add(new THREE.RingGeometry(r - 0.12, r + 0.12, 160).rotateX(-Math.PI / 2).translate(PAD.x, 0, PAD.z), paint);
    }
    add(new THREE.RingGeometry(PAD.r - 0.45, PAD.r - 0.1, 160).rotateX(-Math.PI / 2).translate(PAD.x, 0, PAD.z), boundary);

    // Midnight Cyber Arena infrastructure (all batched/instanced, 0 shadows, 0 obstacles blocking the track!)
    this.perimeterRails();
    const archLegs = this.cyberArches();
    this.apexMarkers();
    this.pylons(archLegs);

    // Glowing Night City distance & zone boards
    const post = new THREE.MeshStandardMaterial({ color: 0x1f2634, roughness: 0.36, metalness: 0.65 });
    for (let d = 100; d <= 1300; d += 100) {
      for (const x of [-9, 9]) this.sign(`${d} m`, x, d + 3, 2, 0.9, '#00f0ff', post);
    }
    this.sign('WASHBOARD', 21.5, WASHBOARD.z0 - 4, 3.4, 0.8, '#fcee0a', post);
    this.sign('HUMPS', 21.5, HUMPS.z0 - 4, 2.6, 0.8, '#ff7820', post);
    this.sign('CREST', -20, CREST.z0 - 4, 2.6, 0.8, '#a84cff', post);
    this.sign('SKIDPAD', 58, 10, 3, 0.8, '#00ff9d', post);

    this.crashArea(post);
    this.trees();

    // Slalom cones in glowing cyber orange
    for (let i = 0; i < 12; i++) this.coneHome.push(new THREE.Vector3(-14, 0, 40 + i * 18));
    for (let i = 0; i < 36; i++) {
      const a = (i / 36) * Math.PI * 2;
      this.coneHome.push(new THREE.Vector3(PAD.x + Math.cos(a) * 25, 0, PAD.z + Math.sin(a) * 25));
    }
    const profile = [[0.19, 0], [0.19, 0.03], [0.13, 0.03], [0.025, 0.5], [0, 0.5]].map(([x, y]) => new THREE.Vector2(x, y));
    this.coneMesh = new THREE.InstancedMesh(
      new THREE.LatheGeometry(profile, 16),
      new THREE.MeshStandardMaterial({ color: 0xff5a18, emissive: 0xff3c00, emissiveIntensity: 0.45, roughness: 0.45 }),
      this.coneHome.length,
    );
    this.coneMesh.castShadow = true;
    this.coneMesh.frustumCulled = false;
    this.group.add(this.coneMesh);
    this.reset();
  }

  /** Glowing dual-tier cyan & hot-magenta perimeter cyber light-rails along straightaway & skidpad (2 draw calls, 0 shadows) */
  private perimeterRails() {
    const pos: number[] = [];
    const col: number[] = [];
    const idx: number[] = [];
    const posts: { x: number; z: number; yaw: number }[] = [];

    const pushQuad = (
      x0: number, y0: number, z0: number,
      x1: number, y1: number, z1: number,
      x2: number, y2: number, z2: number,
      x3: number, y3: number, z3: number,
      r: number, g: number, b: number,
    ) => {
      const base = pos.length / 3;
      pos.push(x0, y0, z0, x1, y1, z1, x2, y2, z2, x3, y3, z3);
      col.push(r, g, b, r, g, b, r, g, b, r, g, b);
      idx.push(base, base + 1, base + 2, base, base + 2, base + 3);
    };

    const addBar = (
      ax: number, az: number, bx: number, bz: number,
      y0: number, y1: number, halfW: number,
      r: number, g: number, b: number,
    ) => {
      const dx = bx - ax, dz = bz - az;
      const len = Math.hypot(dx, dz);
      if (len < 0.05) return;
      const nx = (-dz / len) * halfW;
      const nz = (dx / len) * halfW;
      // Front face (+n), Back face (-n), Top face (+Y)
      pushQuad(ax + nx, y0, az + nz, bx + nx, y0, bz + nz, bx + nx, y1, bz + nz, ax + nx, y1, az + nz, r, g, b);
      pushQuad(bx - nx, y0, bz - nz, ax - nx, y0, az - nz, ax - nx, y1, az - nz, bx - nx, y1, bz - nz, r, g, b);
      pushQuad(ax + nx, y1, az + nz, bx + nx, y1, bz + nz, bx - nx, y1, bz - nz, ax - nx, y1, az - nz, r, g, b);
    };

    const addRailRun = (ax: number, az: number, bx: number, bz: number, postStep: number) => {
      // Upper electric cyan (#00f0ff) + lower hot magenta (#ff2a78)
      addBar(ax, az, bx, bz, 0.80, 0.96, 0.06, 0, 240, 255);
      addBar(ax, az, bx, bz, 0.36, 0.48, 0.05, 255, 42, 120);
      const dx = bx - ax, dz = bz - az;
      const len = Math.hypot(dx, dz);
      const yaw = Math.atan2(dx, dz);
      const n = Math.max(1, Math.round(len / postStep));
      for (let i = 0; i <= n; i++) {
        const t = i / n;
        posts.push({ x: ax + dx * t, z: az + dz * t, yaw });
      }
    };

    // Seamless Skidpad arc join point at x = 60.6 (leaving z in [-11.5, +91.5] completely open for Skidpad entry!)
    const padR = PAD.r + 0.9;
    const joinAngle = Math.acos((60.6 - PAD.x) / padR); // ~2.702 rad
    const joinZSouth = PAD.z - padR * Math.sin(joinAngle);
    const joinZNorth = PAD.z + padR * Math.sin(joinAngle);

    addRailRun(-60.6, -200.6, -60.6, 1400.6, 20);
    addRailRun(-60.6, -200.6, 60.6, -200.6, 20);
    addRailRun(-60.6, 1400.6, 60.6, 1400.6, 20);
    addRailRun(60.6, -200.6, 60.6, joinZSouth, 20);
    addRailRun(60.6, joinZNorth, 60.6, 1400.6, 20);

    // Curved Skidpad perimeter light-rail
    const segs = 60;
    for (let i = 0; i < segs; i++) {
      const a0 = -joinAngle + (i / segs) * (joinAngle * 2);
      const a1 = -joinAngle + ((i + 1) / segs) * (joinAngle * 2);
      const x0 = PAD.x + Math.cos(a0) * padR, z0 = PAD.z + Math.sin(a0) * padR;
      const x1 = PAD.x + Math.cos(a1) * padR, z1 = PAD.z + Math.sin(a1) * padR;
      addBar(x0, z0, x1, z1, 0.80, 0.96, 0.06, 0, 240, 255);
      addBar(x0, z0, x1, z1, 0.36, 0.48, 0.05, 255, 42, 120);
      if (i % 2 === 0) posts.push({ x: x0, z: z0, yaw: Math.atan2(x1 - x0, z1 - z0) });
    }

    const railGeo = new THREE.BufferGeometry();
    railGeo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(pos), 3));
    railGeo.setAttribute('color', new THREE.BufferAttribute(new Uint8Array(col), 3, true));
    railGeo.setIndex(new THREE.BufferAttribute(pos.length / 3 > 65535 ? new Uint32Array(idx) : new Uint16Array(idx), 1));
    railGeo.computeBoundingBox();
    railGeo.computeBoundingSphere();
    const railMat = new THREE.MeshBasicMaterial({ vertexColors: true, toneMapped: false });
    this.railNeonMat = railMat;
    const railMesh = new THREE.Mesh(railGeo, railMat);
    railMesh.castShadow = railMesh.receiveShadow = false;
    railMesh.frustumCulled = true;
    railMesh.matrixAutoUpdate = false;
    railMesh.updateMatrix();
    this.group.add(railMesh);

    const postGeo = new THREE.BoxGeometry(0.18, 1.06, 0.14).translate(0, 0.53, 0);
    const postMat = new THREE.MeshStandardMaterial({ color: 0x161d2b, roughness: 0.34, metalness: 0.76 });
    const postMesh = new THREE.InstancedMesh(postGeo, postMat, posts.length);
    const m = new THREE.Matrix4();
    const q = new THREE.Quaternion();
    const p = new THREE.Vector3();
    const one = new THREE.Vector3(1, 1, 1);
    const up = new THREE.Vector3(0, 1, 0);
    for (let i = 0; i < posts.length; i++) {
      const s = posts[i];
      postMesh.setMatrixAt(i, m.compose(p.set(s.x, 0, s.z), q.setFromAxisAngle(up, s.yaw), one));
    }
    postMesh.instanceMatrix.needsUpdate = true;
    postMesh.computeBoundingBox();
    postMesh.computeBoundingSphere();
    postMesh.castShadow = postMesh.receiveShadow = false;
    postMesh.frustumCulled = true;
    postMesh.matrixAutoUpdate = false;
    postMesh.updateMatrix();
    this.group.add(postMesh);
  }

  /**
   * 4 towering glowing holographic Cyber Speed Arches spanning the launch straight, mid-straight,
   * high-speed trap, and Skidpad entrance (3 batched draw calls total, 0 shadows, 0 obstacles blocking the track).
   */
  private cyberArches(): { x: number; z: number; color: number }[] {
    const specs = [
      { x: 0, z: 32, yaw: 0, span: 36, height: 14.5, primary: 0x00f0ff, secondary: 0xff2a78 },
      { x: 0, z: 185, yaw: 0, span: 36, height: 16.0, primary: 0xff2a78, secondary: 0x00f0ff },
      { x: 0, z: 420, yaw: 0, span: 36, height: 17.5, primary: 0xfcee0a, secondary: 0x00f0ff },
      { x: 64, z: 40, yaw: Math.PI / 2, span: 44, height: 15.5, primary: 0x00f0ff, secondary: 0xb44cff },
    ];
    const frameParts: THREE.BufferGeometry[] = [];
    const neonParts: THREE.BufferGeometry[] = [];
    const glowParts: THREE.BufferGeometry[] = [];
    const legPools: { x: number; z: number; color: number }[] = [];
    const tmpCol = new THREE.Color();

    const stampColor = (geo: THREE.BufferGeometry, hex: number) => {
      const g = geo.index ? geo.toNonIndexed() : geo;
      if (geo.index) geo.dispose();
      tmpCol.set(hex);
      const r = Math.round(tmpCol.r * 255), gr = Math.round(tmpCol.g * 255), b = Math.round(tmpCol.b * 255);
      const n = g.attributes.position.count;
      const arr = new Uint8Array(n * 3);
      for (let i = 0; i < n; i++) {
        const o = i * 3;
        arr[o] = r; arr[o + 1] = gr; arr[o + 2] = b;
      }
      g.setAttribute('color', new THREE.BufferAttribute(arr, 3, true));
      return g;
    };

    const mArch = new THREE.Matrix4();
    const pushBox = (
      target: THREE.BufferGeometry[],
      w: number, h: number, d: number,
      lx: number, ly: number, lz: number,
      rotZ = 0,
      colorHex?: number,
    ) => {
      const raw = new THREE.BoxGeometry(w, h, d);
      if (rotZ) raw.rotateZ(rotZ);
      raw.translate(lx, ly, lz);
      raw.applyMatrix4(mArch);
      if (colorHex !== undefined) {
        const colored = stampColor(raw, colorHex);
        colored.deleteAttribute('normal');
        colored.deleteAttribute('uv');
        target.push(colored);
      } else {
        const nonIdx = raw.toNonIndexed();
        raw.dispose();
        target.push(nonIdx);
      }
    };

    const pushGlowPlane = (w: number, h: number, lx: number, ly: number, lz: number, rotX: number, rotY: number, colorHex: number) => {
      const raw = new THREE.PlaneGeometry(w, h);
      if (rotX) raw.rotateX(rotX);
      if (rotY) raw.rotateY(rotY);
      raw.translate(lx, ly, lz);
      raw.applyMatrix4(mArch);
      const colored = stampColor(raw, colorHex);
      colored.deleteAttribute('normal');
      glowParts.push(colored);
    };

    for (let i = 0; i < specs.length; i++) {
      const a = specs[i];
      const half = a.span * 0.5;
      const cant = 0.14; // sleek inward cyber-cant (~8 deg)
      const legH = a.height - 1.3;
      const topHalf = half - Math.sin(cant) * legH;
      const beamSpan = topHalf * 2 + 2.4;
      mArch.makeRotationY(a.yaw).setPosition(a.x, 0, a.z);

      const cosY = Math.cos(a.yaw), sinY = Math.sin(a.yaw);
      for (const side of [-1, 1]) {
        legPools.push({ x: a.x + cosY * side * half, z: a.z - sinY * side * half, color: a.primary });
        const legMidX = side * (half - Math.sin(cant) * (legH * 0.5));
        const legRot = side * cant;
        // Sculpted dark carbon-steel plinth & canted portal leg
        pushBox(frameParts, 2.0, 1.6, 2.2, side * half, 0.8, 0, 0);
        pushBox(frameParts, 1.15, legH, 1.55, legMidX, legH * 0.5, 0, legRot);
        // Chamfered upper shoulder knuckle
        pushBox(frameParts, 2.2, 2.1, 1.85, side * topHalf, a.height - 1.2, 0, 0);
        // Inner primary neon energy tube racing up each canted leg
        pushBox(neonParts, 0.22, legH - 0.8, 1.66, legMidX - side * 0.62, legH * 0.5, 0, legRot, a.primary);
        // Outer secondary neon edge accent on each leg
        pushBox(neonParts, 0.14, legH * 0.72, 1.62, legMidX + side * 0.60, legH * 0.56, 0, legRot, a.secondary);
        // Volumetric additive glow halos wrapping both arch shoulders
        pushGlowPlane(7.2, 7.2, side * topHalf, a.height - 1.2, 0, 0, 0, a.primary);
        pushGlowPlane(6.4, 6.4, side * topHalf, a.height - 1.2, 0, 0, Math.PI / 2, a.secondary);
      }

      // Sleek overhead portal bridge gantry & aerodynamic center fin
      pushBox(frameParts, beamSpan, 1.55, 1.65, 0, a.height - 0.65, 0, 0);
      pushBox(frameParts, beamSpan * 0.54, 0.95, 1.15, 0, a.height + 0.55, 0, 0);

      // Continuous overhead primary neon underside & front/back speed rails + secondary top crown bar
      pushBox(neonParts, topHalf * 2 - 0.6, 0.24, 1.78, 0, a.height - 1.48, 0, 0, a.primary);
      pushBox(neonParts, beamSpan + 0.3, 0.22, 1.78, 0, a.height + 0.14, 0, 0, a.secondary);
      pushBox(neonParts, beamSpan * 0.56, 0.18, 1.24, 0, a.height + 1.06, 0, 0, a.primary);

      // Twin holographic cyber speed chevrons flanking the overhead header beam (both front & back faces!)
      for (const side of [-1, 1]) {
        for (let k = 0; k < 3; k++) {
          const cx = side * (3.2 + k * 2.5);
          const colHex = k === 0 ? a.secondary : a.primary;
          pushBox(neonParts, 1.35, 0.26, 1.84, cx, a.height - 0.65, 0, side * 0.58, colHex);
        }
      }

      // Soft additive holographic glow curtain hugging the overhead gantry (0 shadows, zero post-processing fake bloom!)
      pushGlowPlane(beamSpan * 1.12, 6.2, 0, a.height - 0.85, 0.95, 0, 0, a.primary);
      pushGlowPlane(beamSpan * 1.12, 6.2, 0, a.height - 0.85, -0.95, 0, 0, a.primary);
      pushGlowPlane(beamSpan * 0.98, 5.4, 0, a.height - 1.65, 0, -Math.PI / 2, 0, a.secondary);
    }

    const frameGeo = mergeGeometries(frameParts)!;
    for (const g of frameParts) g.dispose();
    frameGeo.computeBoundingBox();
    frameGeo.computeBoundingSphere();
    const frameMat = new THREE.MeshStandardMaterial({ color: 0x161d2b, metalness: 0.78, roughness: 0.28 });
    const frameMesh = new THREE.Mesh(frameGeo, frameMat);
    frameMesh.castShadow = frameMesh.receiveShadow = false;
    frameMesh.frustumCulled = true;
    frameMesh.matrixAutoUpdate = false;
    frameMesh.updateMatrix();

    const neonGeo = mergeGeometries(neonParts)!;
    for (const g of neonParts) g.dispose();
    neonGeo.computeBoundingBox();
    neonGeo.computeBoundingSphere();
    const neonMat = new THREE.MeshBasicMaterial({ vertexColors: true, toneMapped: false });
    this.archNeonMat = neonMat;
    const neonMesh = new THREE.Mesh(neonGeo, neonMat);
    neonMesh.castShadow = neonMesh.receiveShadow = false;
    neonMesh.frustumCulled = true;
    neonMesh.matrixAutoUpdate = false;
    neonMesh.updateMatrix();

    const glowGeo = mergeGeometries(glowParts)!;
    for (const g of glowParts) g.dispose();
    glowGeo.computeBoundingBox();
    glowGeo.computeBoundingSphere();
    const glowMat = new THREE.MeshBasicMaterial({
      map: createGlowTexture(),
      vertexColors: true,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      transparent: true,
      opacity: 0.36,
      side: THREE.DoubleSide,
      toneMapped: false,
    });
    this.archGlowMat = glowMat;
    const glowMesh = new THREE.Mesh(glowGeo, glowMat);
    glowMesh.castShadow = glowMesh.receiveShadow = false;
    glowMesh.frustumCulled = true;
    glowMesh.matrixAutoUpdate = false;
    glowMesh.updateMatrix();

    this.group.add(frameMesh, neonMesh, glowMesh);
    return legPools;
  }

  /** Glowing cyber-yellow & cyan apex kerb markers along straight edges, Skidpad rings & test zones (1 draw call, 0 shadows) */
  private apexMarkers() {
    const marks: { x: number; z: number; yaw: number; color: number }[] = [];
    for (let z = -180; z <= 1380; z += 24) {
      const col = (Math.abs(z) / 24) % 2 === 0 ? 0xfcee0a : 0x00f0ff;
      marks.push({ x: -58.2, z, yaw: 0, color: col });
      if (z < -12 || z > 92) marks.push({ x: 58.2, z, yaw: 0, color: col });
    }
    // Skidpad outer apex kerbs
    for (let i = 0; i < 36; i++) {
      const a = (i / 36) * Math.PI * 2;
      const x = PAD.x + Math.cos(a) * (PAD.r - 1.5);
      const z = PAD.z + Math.sin(a) * (PAD.r - 1.5);
      if (x < 60.5) continue;
      marks.push({ x, z, yaw: -a, color: i % 2 === 0 ? 0xfcee0a : 0xff2a78 });
    }
    // Drift ring cardinal apex markers
    for (const r of [30, 50, 80]) {
      for (let i = 0; i < 8; i++) {
        const a = (i / 8) * Math.PI * 2;
        marks.push({ x: PAD.x + Math.cos(a) * r, z: PAD.z + Math.sin(a) * r, yaw: -a, color: i % 2 === 0 ? 0xfcee0a : 0x00f0ff });
      }
    }
    // Test zone approach apex markers
    for (const z of [WASHBOARD, HUMPS, CREST]) {
      marks.push({ x: z.x0 - 0.9, z: z.z0 + 1.5, yaw: 0, color: 0xfcee0a });
      marks.push({ x: z.x1 + 0.9, z: z.z0 + 1.5, yaw: 0, color: 0xfcee0a });
    }

    const geo = new THREE.PlaneGeometry(0.95, 2.8).rotateX(-Math.PI / 2);
    const mat = new THREE.MeshBasicMaterial({
      color: 0xffffff,
      polygonOffset: true,
      polygonOffsetFactor: -3,
      polygonOffsetUnits: -12,
      toneMapped: false,
    });
    this.apexMat = mat;
    const mesh = new THREE.InstancedMesh(geo, mat, marks.length);
    const m = new THREE.Matrix4();
    const q = new THREE.Quaternion();
    const p = new THREE.Vector3();
    const one = new THREE.Vector3(1, 1, 1);
    const up = new THREE.Vector3(0, 1, 0);
    const col = new THREE.Color();
    for (let i = 0; i < marks.length; i++) {
      const k = marks[i];
      mesh.setMatrixAt(i, m.compose(p.set(k.x, 0.015, k.z), q.setFromAxisAngle(up, k.yaw), one));
      mesh.setColorAt(i, col.set(k.color));
    }
    mesh.instanceMatrix.needsUpdate = true;
    if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
    mesh.computeBoundingBox();
    mesh.computeBoundingSphere();
    mesh.castShadow = mesh.receiveShadow = false;
    mesh.frustumCulled = true;
    mesh.matrixAutoUpdate = false;
    mesh.updateMatrix();
    this.group.add(mesh);
  }

  /**
   * Towering stadium neon flood-pylons with cantilevered luminaire booms, volumetric additive halos,
   * and glowing wet-asphalt light pools lining the straightaway, Skidpad & Speed Arch legs (4 draw calls total, 0 shadows).
   */
  private pylons(archLegs: { x: number; z: number; color: number }[]) {
    const spots: { x: number; z: number; yaw: number; color: number }[] = [];
    for (let z = -200; z <= 1400; z += 80) {
      const idx = Math.round((z + 200) / 80);
      const col = idx % 3 === 0 ? 0x00f0ff : idx % 3 === 1 ? 0xff2a78 : 0xfcee0a;
      // Local +X points inward toward the track centre
      spots.push({ x: -61.8, z, yaw: 0, color: col });
      if (z < -16 || z > 96) spots.push({ x: 61.8, z, yaw: Math.PI, color: col });
    }
    for (let i = 0; i < 24; i++) {
      const a = (i / 24) * Math.PI * 2;
      const x = PAD.x + Math.cos(a) * (PAD.r + 2.6);
      const z = PAD.z + Math.sin(a) * (PAD.r + 2.6);
      if (x < 62) continue;
      // Local +X points radially inward toward (PAD.x, PAD.z)
      spots.push({ x, z, yaw: Math.atan2(z - PAD.z, PAD.x - x), color: i % 3 === 0 ? 0x00f0ff : i % 3 === 1 ? 0xff2a78 : 0xfcee0a });
    }

    const mast = new THREE.BoxGeometry(0.42, 10.6, 0.42).toNonIndexed().translate(0, 5.3, 0);
    const boom = new THREE.BoxGeometry(2.5, 0.34, 0.56).toNonIndexed().translate(1.15, 10.45, 0);
    const head = new THREE.BoxGeometry(1.15, 0.24, 1.55).toNonIndexed().translate(2.05, 10.22, 0);
    const baseGeo = mergeGeometries([mast, boom, head])!;
    mast.dispose();
    boom.dispose();
    head.dispose();

    const lampBar = new THREE.BoxGeometry(1.0, 0.16, 1.42).toNonIndexed().translate(2.05, 10.04, 0);
    const mastStrip = new THREE.BoxGeometry(0.10, 7.8, 0.18).toNonIndexed().translate(0.24, 5.6, 0);
    const bandGeo = mergeGeometries([lampBar, mastStrip])!;
    lampBar.dispose();
    mastStrip.dispose();

    const h1 = new THREE.PlaneGeometry(6.2, 6.2).translate(2.05, 10.0, 0);
    const h2 = new THREE.PlaneGeometry(6.2, 6.2).rotateY(Math.PI / 2).translate(2.05, 10.0, 0);
    const h3 = new THREE.PlaneGeometry(5.6, 5.6).rotateX(-Math.PI / 2).translate(2.05, 10.0, 0);
    const haloGeo = mergeGeometries([h1, h2, h3])!;
    h1.dispose();
    h2.dispose();
    h3.dispose();

    const poolGeo = new THREE.PlaneGeometry(16, 16).rotateX(-Math.PI / 2);

    const baseMat = new THREE.MeshStandardMaterial({ color: 0x161d2b, roughness: 0.32, metalness: 0.78 });
    const bandMat = new THREE.MeshBasicMaterial({ color: 0xffffff, toneMapped: false });
    const haloMat = new THREE.MeshBasicMaterial({
      map: createGlowTexture(),
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      transparent: true,
      opacity: 0.48,
      side: THREE.DoubleSide,
      toneMapped: false,
    });
    const poolMat = new THREE.MeshBasicMaterial({
      map: createGlowTexture(),
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      transparent: true,
      opacity: 0.46,
      polygonOffset: true,
      polygonOffsetFactor: -4,
      polygonOffsetUnits: -16,
      toneMapped: false,
    });
    this.pylonBandMat = bandMat;
    this.pylonHaloMat = haloMat;
    this.pylonPoolMat = poolMat;

    const bases = new THREE.InstancedMesh(baseGeo, baseMat, spots.length);
    const bands = new THREE.InstancedMesh(bandGeo, bandMat, spots.length);
    const halos = new THREE.InstancedMesh(haloGeo, haloMat, spots.length);
    const pools = new THREE.InstancedMesh(poolGeo, poolMat, spots.length + archLegs.length);

    const m = new THREE.Matrix4();
    const q = new THREE.Quaternion();
    const p = new THREE.Vector3();
    const s = new THREE.Vector3(1, 1, 1);
    const up = new THREE.Vector3(0, 1, 0);
    const col = new THREE.Color();
    for (let i = 0; i < spots.length; i++) {
      const sp = spots[i];
      q.setFromAxisAngle(up, sp.yaw);
      m.compose(p.set(sp.x, 0, sp.z), q, s);
      bases.setMatrixAt(i, m);
      bands.setMatrixAt(i, m);
      halos.setMatrixAt(i, m);
      bands.setColorAt(i, col.set(sp.color));
      halos.setColorAt(i, col.multiplyScalar(0.85));

      // Project glowing wet-asphalt pool inward beneath the cantilevered floodlight boom
      const inX = Math.cos(sp.yaw), inZ = -Math.sin(sp.yaw);
      m.makeTranslation(sp.x + inX * 3.4, 0.03, sp.z + inZ * 3.4);
      pools.setMatrixAt(i, m);
      pools.setColorAt(i, col.set(sp.color).multiplyScalar(0.82));
    }
    for (let i = 0; i < archLegs.length; i++) {
      const leg = archLegs[i];
      m.makeScale(0.75, 1, 0.75).setPosition(leg.x, 0.035, leg.z);
      pools.setMatrixAt(spots.length + i, m);
      pools.setColorAt(spots.length + i, col.set(leg.color).multiplyScalar(0.75));
    }

    for (const mesh of [bases, bands, halos, pools]) {
      mesh.instanceMatrix.needsUpdate = true;
      if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
      mesh.computeBoundingBox();
      mesh.computeBoundingSphere();
      mesh.castShadow = mesh.receiveShadow = false;
      mesh.frustumCulled = true;
      mesh.matrixAutoUpdate = false;
      mesh.updateMatrix();
    }
    this.group.add(bases, bands, halos, pools);
  }

  /** Live zero-allocation atmosphere intensity adjustment for Deep Night vs Neon Dusk. */
  setAtmosphere(mode: MapAtmosphere) {
    const night = mode === 'night';
    this.paintMat.emissiveIntensity = night ? 0.64 : 0.46;
    this.boundaryMat.emissiveIntensity = night ? 0.95 : 0.78;
    if (this.railNeonMat) this.railNeonMat.color.setScalar(night ? 1 : 0.86);
    if (this.archNeonMat) this.archNeonMat.color.setScalar(night ? 1 : 0.88);
    if (this.archGlowMat) this.archGlowMat.opacity = night ? 0.36 : 0.22;
    if (this.apexMat) this.apexMat.color.setScalar(night ? 1 : 0.86);
    if (this.pylonBandMat) this.pylonBandMat.color.setScalar(night ? 1 : 0.88);
    if (this.pylonHaloMat) this.pylonHaloMat.opacity = night ? 0.48 : 0.32;
    if (this.pylonPoolMat) this.pylonPoolMat.opacity = night ? 0.46 : 0.26;
  }

  private sign(text: string, x: number, z: number, w: number, h: number, color: string, post: THREE.Material) {
    const tex = label(text, w, h, color);
    const face = new THREE.MeshStandardMaterial({
      map: tex,
      emissive: 0xffffff,
      emissiveMap: tex,
      emissiveIntensity: 0.9,
      roughness: 0.45,
    });
    const board = new THREE.Mesh(twoSided(new THREE.BoxGeometry(w, h, 0.05), 5), [post, face]);
    board.position.set(0, 1.6, 0);
    const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.04, 0.04, 1.3), post);
    pole.position.set(0, 0.65, 0);
    board.castShadow = pole.castShadow = false;
    const group = new THREE.Group();
    group.add(board, pole);
    group.position.set(x, 0, z);
    this.group.add(group);
    // Thin sheet-metal post: wider than it looks so it cannot slip between crush nodes.
    const obstacle = new Obstacle({ kind: 'cylinder', radius: 0.12, half: 1 }, new THREE.Vector3(x, 1, z), { breakForce: 9000 });
    this.obstacles.items.push(obstacle);
    this.signs.push({ obstacle, group, loose: null });
  }

  /** Targets from gentle to brutal, all reachable from the start line. */
  private crashArea(post: THREE.Material) {
    const solid = (o: Obstacle, geo: THREE.BufferGeometry, mat: THREE.Material | THREE.Material[]) => {
      const mesh = new THREE.Mesh(geo, mat);
      mesh.position.copy(o.position);
      mesh.quaternion.copy(o.rotation);
      mesh.castShadow = mesh.receiveShadow = true;
      this.group.add(mesh);
      this.obstacles.items.push(o);
      if (o.movable) this.movable.push({ obstacle: o, mesh });
    };
    const block = (x: number, z: number, w: number, h: number, d: number, heading = 0) => {
      const o = new Obstacle({ kind: 'box', half: new THREE.Vector3(w / 2, h / 2, d / 2) }, new THREE.Vector3(x, h / 2, z), { heading });
      const face = new THREE.MeshStandardMaterial({ map: stripes(w, h), roughness: 0.72 });
      const side = new THREE.MeshStandardMaterial({ color: 0x363d4b, roughness: 0.8 });
      solid(o, twoSided(new THREE.BoxGeometry(w, h, d), 4), [side, face]);
    };
    block(20, 75, 8, 1.5, 0.8); // full-width wall
    block(31, 75, 1.6, 1.5, 1.2); // narrow block for offset hits
    block(50, 70, 0.6, 1.0, 26, 0.35); // angled barrier for glancing blows
    const steel = new THREE.MeshStandardMaterial({ color: 0x6c7a90, metalness: 0.72, roughness: 0.32 });
    solid(new Obstacle({ kind: 'cylinder', radius: 0.18, half: 3 }, new THREE.Vector3(39, 3, 75)), new THREE.CylinderGeometry(0.18, 0.18, 6, 24), steel);

    const light = (x: number, z: number, w: number, h: number, d: number, mass: number, geo: THREE.BufferGeometry, mat: THREE.Material) =>
      solid(new Obstacle({ kind: 'box', half: new THREE.Vector3(w / 2, h / 2, d / 2) }, new THREE.Vector3(x, h / 2, z), { mass }), geo, mat);
    const barrel = new THREE.MeshStandardMaterial({ color: 0x165a7e, roughness: 0.42, metalness: 0.45 });
    const wood = new THREE.MeshStandardMaterial({ color: 0x62503e, roughness: 0.82 });
    const plastic = new THREE.MeshStandardMaterial({ color: 0xd8285a, emissive: 0x380818, emissiveIntensity: 0.45, roughness: 0.45 });
    const white = new THREE.MeshStandardMaterial({ color: 0xc2d6e6, roughness: 0.48 });
    for (let i = 0; i < 6; i++) {
      light(-26 + (i % 3) * 0.85, 55 + Math.floor(i / 3) * 1.1, 0.58, 0.88, 0.58, 28, new THREE.CylinderGeometry(0.29, 0.29, 0.88, 24), barrel);
      light(-34 + (i % 3) * 1.15, 55 + Math.floor(i / 3) * 1.3, 0.9, 0.9, 0.9, 70, new THREE.BoxGeometry(0.9, 0.9, 0.9), wood);
    }
    for (let i = 0; i < 4; i++) {
      light(-45 + i * 1.65, 56, 1.55, 0.85, 0.5, 260, new THREE.BoxGeometry(1.55, 0.85, 0.5), i % 2 ? white : plastic);
    }
    this.sign('CRASH TEST', 13, 50, 3.4, 0.8, '#ff2a78', post);
    this.sign('MOVABLE', -21, 40, 2.8, 0.8, '#ff2a78', post);
  }

  private trees() {
    const count = 1100;
    const crown = new THREE.InstancedMesh(
      new THREE.IcosahedronGeometry(1, 1),
      new THREE.MeshStandardMaterial({ roughness: 0.9, flatShading: true }),
      count * 2,
    );
    const trunk = new THREE.InstancedMesh(
      new THREE.CylinderGeometry(0.16, 0.24, 1, 6).translate(0, 0.5, 0),
      new THREE.MeshStandardMaterial({ color: 0x2c282e, roughness: 0.95 }),
      count,
    );
    const m = new THREE.Matrix4();
    const q = new THREE.Quaternion();
    const color = new THREE.Color();
    let n = 0;
    while (n < count) {
      const x = -420 + Math.random() * 1000;
      const z = -480 + Math.random() * 2200;
      if (offRoad(x, z) < 35) continue;
      const s = 0.8 + Math.random() * 0.8;
      this.obstacles.items.push(new Obstacle({ kind: 'cylinder', radius: 0.22 * s, half: 2 }, new THREE.Vector3(x, 2, z)));
      trunk.setMatrixAt(n, m.compose(new THREE.Vector3(x, -0.1, z), q, new THREE.Vector3(s, 3.2 * s, s)));
      for (const [k, y, r] of [[0, 4.4, 2.3], [1, 6.4, 1.6]]) {
        q.setFromEuler(new THREE.Euler(Math.random() * 3, Math.random() * 3, 0));
        crown.setMatrixAt(n * 2 + k, m.compose(new THREE.Vector3(x + k * 0.4, y * s, z), q, new THREE.Vector3(r * s, r * s * 1.15, r * s)));
        crown.setColorAt(n * 2 + k, color.setHSL(0.36 + Math.random() * 0.08, 0.30, 0.10 + Math.random() * 0.06));
      }
      q.identity();
      n++;
    }
    crown.instanceMatrix.needsUpdate = true;
    if (crown.instanceColor) crown.instanceColor.needsUpdate = true;
    trunk.instanceMatrix.needsUpdate = true;
    crown.computeBoundingBox();
    crown.computeBoundingSphere();
    trunk.computeBoundingBox();
    trunk.computeBoundingSphere();
    crown.matrixAutoUpdate = trunk.matrixAutoUpdate = false;
    crown.updateMatrix();
    trunk.updateMatrix();
    this.group.add(crown, trunk);
  }

  lost(at: THREE.Vector3) {
    return at.y < -4;
  }

  reset() {
    this.obstacles.reset();
    for (const s of this.signs) {
      s.loose = null;
      s.group.position.set(s.obstacle.position.x, 0, s.obstacle.position.z);
      s.group.rotation.set(0, 0, 0);
    }
    this.cones.length = 0;
    for (const p of this.coneHome) {
      this.cones.push({
        position: p.clone(), velocity: new THREE.Vector3(), rotation: new THREE.Euler(), spin: new THREE.Vector3(), hit: false,
      });
    }
    this.conesDirty = true;
    this.update(new THREE.Vector3(0, 100, 0), new THREE.Quaternion(), new THREE.Vector3(), 0);
  }

  /** Cones weigh nothing next to a car: they get thrown, the car does not notice. */
  update(carPos: THREE.Vector3, carRot: THREE.Quaternion, carVel: THREE.Vector3, dt: number) {
    for (let i = 0; i < this.movable.length; i++) {
      const { obstacle, mesh } = this.movable[i];
      if (!obstacle.awake && dt > 0) continue;
      mesh.position.copy(obstacle.position);
      mesh.quaternion.copy(obstacle.rotation);
    }
    for (let i = 0; i < this.signs.length; i++) {
      const s = this.signs[i];
      const hit = s.obstacle.broken;
      if (!hit) continue;
      s.loose ??= {
        position: s.group.position.clone(),
        velocity: hit.clone().multiplyScalar(0.7).setY(1.5 + hit.length() * 0.08),
        rotation: new THREE.Euler(),
        spin: new THREE.Vector3(-hit.z, 2, hit.x).multiplyScalar(0.35),
        hit: true,
      };
      tumble(s.loose, groundHeight, dt);
      s.group.position.copy(s.loose.position);
      s.group.rotation.copy(s.loose.rotation);
    }
    const inverse = this._invRot.copy(carRot).invert();
    const m = this._mat;
    const q = this._quat;
    const one = this._one;
    const local = this._local;
    const side = this._side;
    const carSpeed = carVel.length();
    let updated = this.conesDirty;
    for (let i = 0; i < this.cones.length; i++) {
      const c = this.cones[i];
      let moved = this.conesDirty;
      if (carSpeed > 0.3) {
        const dx = c.position.x - carPos.x, dz = c.position.z - carPos.z;
        if (dx * dx + dz * dz < 16) {
          local.copy(c.position).sub(carPos).applyQuaternion(inverse);
          if (Math.abs(local.x) < 1 && Math.abs(local.z) < 2.3 && Math.abs(local.y) < 0.8) {
            c.hit = true;
            side.set(Math.sign(local.x) * 2, 0, 0).applyQuaternion(carRot);
            c.velocity.copy(carVel).multiplyScalar(1.1).add(side);
            c.velocity.y = 1 + carSpeed * 0.12;
            c.spin.set(carVel.z, Math.random() * 6 - 3, -carVel.x).multiplyScalar(0.6);
          }
        }
      }
      if (c.hit) {
        tumble(c, groundHeight, dt);
        moved = true;
      }
      if (moved) {
        this.coneMesh.setMatrixAt(i, m.compose(c.position, q.setFromEuler(c.rotation), one));
        updated = true;
      }
    }
    if (updated) {
      this.coneMesh.instanceMatrix.needsUpdate = true;
      this.conesDirty = false;
    }
  }

  dispose() {
    const glowSingleton = createGlowTexture();
    const geos = new Set<THREE.BufferGeometry>();
    const mats = new Set<THREE.Material>();
    const texs = new Set<THREE.Texture>();
    this.group.traverse((obj) => {
      const mesh = obj as THREE.Mesh;
      if (!mesh.isMesh) return;
      if (mesh.geometry) geos.add(mesh.geometry);
      const list = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
      for (const mat of list) {
        if (!mat) continue;
        mats.add(mat);
        const std = mat as THREE.MeshStandardMaterial;
        if (std.map && std.map !== glowSingleton) texs.add(std.map);
        if (std.emissiveMap) texs.add(std.emissiveMap);
        if (std.roughnessMap) texs.add(std.roughnessMap);
        if (std.bumpMap) texs.add(std.bumpMap);
        if (std.normalMap) texs.add(std.normalMap);
      }
    });
    for (const g of geos) g.dispose();
    for (const m of mats) m.dispose();
    for (const t of texs) t.dispose();
  }
}
