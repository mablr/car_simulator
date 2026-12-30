import * as THREE from 'three';

const PARTICLE_COUNT = 260;
const GRAVITY = 5.4;
const CONFETTI_DRAG = 1.85;
const SPARK_DRAG = 0.65;
const REBURST_INTERVAL_S = 1.65;
const REBURST_BATCH = 52;

const CINEMATIC_FOV = 46;
const ELEV_MIN = 1.25;
const ELEV_MAX = 2.55;
const DIST_MIN = 4.8;
const DIST_MAX = 6.4;

const GOLD_HEX = '#ffd13b';
const WHITE_HEX = '#fff7e6';
const CRIMSON_HEX = '#e61938';

function createSparkleDiscTexture(): THREE.DataTexture {
  const size = 32;
  const data = new Uint8Array(size * size * 4);
  const half = (size - 1) * 0.5;
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const dx = (x - half) / half;
      const dy = (y - half) / half;
      const r = Math.hypot(dx, dy);
      const alpha = r >= 1 ? 0 : Math.pow(1 - r, 1.35);
      const core = r < 0.45 ? 1 : 0.85;
      const idx = (y * size + x) * 4;
      data[idx] = Math.round(255 * core);
      data[idx + 1] = Math.round(255 * core);
      data[idx + 2] = Math.round(255 * core);
      data[idx + 3] = Math.round(255 * alpha);
    }
  }
  const tex = new THREE.DataTexture(data, size, size, THREE.RGBAFormat);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.minFilter = THREE.LinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.needsUpdate = true;
  return tex;
}

export class WinnerCinematic {
  readonly group = new THREE.Group();

  private readonly positions = new Float32Array(PARTICLE_COUNT * 3);
  private readonly colors = new Float32Array(PARTICLE_COUNT * 3);
  private readonly velocities = new Float32Array(PARTICLE_COUNT * 3);
  private readonly ages = new Float32Array(PARTICLE_COUNT);
  private readonly lifetimes = new Float32Array(PARTICLE_COUNT);
  private readonly phases = new Float32Array(PARTICLE_COUNT);
  private readonly kinds = new Uint8Array(PARTICLE_COUNT);

  private readonly palette: readonly THREE.Color[] = [
    new THREE.Color(GOLD_HEX),
    new THREE.Color(WHITE_HEX),
    new THREE.Color(CRIMSON_HEX),
    new THREE.Color(GOLD_HEX),
  ];

  private readonly lookTarget = new THREE.Vector3();
  private readonly posAttr: THREE.BufferAttribute;
  private readonly colAttr: THREE.BufferAttribute;
  private readonly geometry: THREE.BufferGeometry;
  private readonly texture: THREE.DataTexture;
  private readonly material: THREE.PointsMaterial;
  private readonly points: THREE.Points;

  private elapsed = 0;
  private burstTimer = 0;
  private burstCursor = 0;
  private rngState = 0x9e3779b9;
  private active = false;
  private disposed = false;

  constructor() {
    this.geometry = new THREE.BufferGeometry();
    this.posAttr = new THREE.BufferAttribute(this.positions, 3);
    this.posAttr.setUsage(THREE.DynamicDrawUsage);
    this.colAttr = new THREE.BufferAttribute(this.colors, 3);
    this.colAttr.setUsage(THREE.DynamicDrawUsage);
    this.geometry.setAttribute('position', this.posAttr);
    this.geometry.setAttribute('color', this.colAttr);

    this.texture = createSparkleDiscTexture();
    this.material = new THREE.PointsMaterial({
      size: 0.18,
      map: this.texture,
      vertexColors: true,
      transparent: true,
      opacity: 0.96,
      depthWrite: false,
      sizeAttenuation: true,
    });

    this.points = new THREE.Points(this.geometry, this.material);
    this.points.frustumCulled = false;
    this.points.renderOrder = 9;
    this.group.add(this.points);
    this.group.visible = false;
  }

  private rand(): number {
    // Fast deterministic xorshift32 PRNG (zero allocations, always finite in [0, 1))
    let x = this.rngState | 0;
    x ^= x << 13;
    x ^= x >>> 17;
    x ^= x << 5;
    this.rngState = x;
    return ((x >>> 0) & 0x7fffffff) / 0x80000000;
  }

  private setAccentColor(accentHex: string): void {
    try {
      this.palette[3].set(accentHex || GOLD_HEX);
    } catch {
      this.palette[3].set(GOLD_HEX);
    }
  }

  private spawnParticle(index: number, originX: number, originY: number, originZ: number, heading: number): void {
    const i3 = index * 3;
    const isChampagne = index % 3 === 0;
    this.kinds[index] = isChampagne ? 1 : 0;

    // Alternate left/right podium fountain jets slightly flanking the winning F1 car
    const side = (index & 1) === 0 ? 1 : -1;
    const cosH = Math.cos(heading);
    const sinH = Math.sin(heading);
    const sideOff = side * (0.55 + this.rand() * 0.45);
    const foreOff = (this.rand() - 0.45) * 1.4;

    this.positions[i3] = originX + cosH * sideOff + sinH * foreOff;
    this.positions[i3 + 1] = originY + 0.55 + this.rand() * 0.35;
    this.positions[i3 + 2] = originZ - sinH * sideOff + cosH * foreOff;

    const az = this.rand() * Math.PI * 2;
    const horizSpeed = isChampagne ? 1.0 + this.rand() * 2.4 : 1.4 + this.rand() * 3.1;
    const upSpeed = isChampagne ? 5.2 + this.rand() * 3.2 : 4.0 + this.rand() * 3.4;

    this.velocities[i3] = Math.cos(az) * horizSpeed;
    this.velocities[i3 + 1] = upSpeed;
    this.velocities[i3 + 2] = Math.sin(az) * horizSpeed;

    this.ages[index] = 0;
    this.lifetimes[index] = isChampagne ? 1.8 + this.rand() * 1.4 : 2.8 + this.rand() * 2.2;
    this.phases[index] = this.rand() * Math.PI * 2;

    // Palette distribution: gold, champagne white, crimson, winner team accent
    const colorIdx = isChampagne ? (index % 2 === 0 ? 0 : 1) : index % 4;
    const c = this.palette[colorIdx];
    this.colors[i3] = c.r;
    this.colors[i3 + 1] = c.g;
    this.colors[i3 + 2] = c.b;
  }

  start(winnerPos: THREE.Vector3, winnerHeading: number, accentHex = GOLD_HEX): void {
    if (this.disposed) return;

    this.elapsed = 0;
    this.burstTimer = 0;
    this.burstCursor = 0;
    this.rngState = 0x9e3779b9;
    this.active = true;
    this.group.visible = true;

    this.setAccentColor(accentHex);

    const ox = Number.isFinite(winnerPos.x) ? winnerPos.x : 0;
    const oy = Number.isFinite(winnerPos.y) ? winnerPos.y : 0;
    const oz = Number.isFinite(winnerPos.z) ? winnerPos.z : 0;
    const h = Number.isFinite(winnerHeading) ? winnerHeading : 0;

    for (let i = 0; i < PARTICLE_COUNT; i++) {
      this.spawnParticle(i, ox, oy, oz, h);
      // Stagger initial ages slightly so the fountain fills the air gracefully right away
      this.ages[i] = this.rand() * 0.25;
    }

    this.posAttr.needsUpdate = true;
    this.colAttr.needsUpdate = true;
  }

  update(
    dt: number,
    targetPos: THREE.Vector3,
    targetHeading: number,
    camera: THREE.PerspectiveCamera,
  ): void {
    if (this.disposed) return;
    if (!this.active) {
      this.start(targetPos, targetHeading);
    }

    const safeDt = Number.isFinite(dt) && dt > 0 ? Math.min(dt, 0.1) : 0;
    this.elapsed += safeDt;

    const tx = Number.isFinite(targetPos.x) ? targetPos.x : 0;
    const ty = Number.isFinite(targetPos.y) ? targetPos.y : 0;
    const tz = Number.isFinite(targetPos.z) ? targetPos.z : 0;
    const heading = Number.isFinite(targetHeading) ? targetHeading : 0;

    // Dramatic 360° F1 broadcast hero orbit starting from front-3/4 livery hero angle
    const orbitAngle = heading + 0.58 + this.elapsed * 0.44;
    const elevWave = 0.5 - 0.5 * Math.cos(this.elapsed * 0.58);
    const elevation = ELEV_MIN + elevWave * (ELEV_MAX - ELEV_MIN);
    const distWave = 0.5 + 0.5 * Math.sin(this.elapsed * 0.36 - 0.35);
    const distance = DIST_MIN + distWave * (DIST_MAX - DIST_MIN);

    camera.position.set(
      tx + Math.sin(orbitAngle) * distance,
      ty + elevation,
      tz + Math.cos(orbitAngle) * distance,
    );

    // Focus smoothly on the winning F1 car's nose / cockpit
    this.lookTarget.set(
      tx + Math.sin(heading) * 0.42,
      ty + 0.46,
      tz + Math.cos(heading) * 0.42,
    );
    camera.lookAt(this.lookTarget);

    if (Math.abs(camera.fov - CINEMATIC_FOV) > 0.02) {
      const blend = safeDt > 0 ? Math.min(1, safeDt * 5.5) : 1;
      camera.fov += (CINEMATIC_FOV - camera.fov) * blend;
      camera.updateProjectionMatrix();
    }

    // Periodic celebratory re-burst volley
    this.burstTimer += safeDt;
    if (this.burstTimer >= REBURST_INTERVAL_S) {
      this.burstTimer -= REBURST_INTERVAL_S;
      for (let k = 0; k < REBURST_BATCH; k++) {
        this.spawnParticle(this.burstCursor, tx, ty, tz, heading);
        this.burstCursor = (this.burstCursor + 1) % PARTICLE_COUNT;
      }
      this.colAttr.needsUpdate = true;
    }

    // Advance confetti & champagne particles with air drag, gravity, and flutter (zero allocations)
    const confettiDecay = Math.exp(-CONFETTI_DRAG * safeDt);
    const sparkDecay = Math.exp(-SPARK_DRAG * safeDt);
    const floorY = ty - 0.32;

    for (let i = 0; i < PARTICLE_COUNT; i++) {
      let age = this.ages[i] + safeDt;
      const life = this.lifetimes[i];
      const i3 = i * 3;

      if (age >= life || this.positions[i3 + 1] < floorY) {
        this.spawnParticle(i, tx, ty, tz, heading);
        continue;
      }

      this.ages[i] = age;
      const isSpark = this.kinds[i] === 1;
      const drag = isSpark ? sparkDecay : confettiDecay;
      const grav = isSpark ? GRAVITY * 1.15 : GRAVITY * 0.52;

      let vx = this.velocities[i3] * drag;
      let vy = (this.velocities[i3 + 1] - grav * safeDt) * (isSpark ? 1 : 0.992);
      let vz = this.velocities[i3 + 2] * drag;

      // Confetti lateral flutter drift
      if (!isSpark) {
        const flutterPhase = age * 4.8 + this.phases[i];
        vx += Math.sin(flutterPhase) * 1.45 * safeDt;
        vz += Math.cos(flutterPhase * 0.85) * 1.45 * safeDt;
      }

      this.velocities[i3] = vx;
      this.velocities[i3 + 1] = vy;
      this.velocities[i3 + 2] = vz;

      this.positions[i3] += vx * safeDt;
      this.positions[i3 + 1] += vy * safeDt;
      this.positions[i3 + 2] += vz * safeDt;
    }

    this.posAttr.needsUpdate = true;
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.active = false;
    this.group.visible = false;
    this.group.removeFromParent();
    this.group.clear();
    this.geometry.dispose();
    this.material.dispose();
    this.texture.dispose();
  }
}
