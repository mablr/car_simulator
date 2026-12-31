import { describe, expect, it, vi } from 'vitest';
import { Driver } from '../src/input';
import { ALPINE_A110 } from '../src/physics/carSpec';
import { FLAT } from '../src/physics/ground';
import { Vehicle } from '../src/physics/vehicle';
import type { Touch } from '../src/ui/touch';
import {
  buildWheelUrl,
  clearWheelSession,
  DIRECT_WS_BROKER_IDX,
  directWheelWsUrl,
  loadWheelSession,
  saveWheelSession,
  WHEEL_SESSION_KEY,
  WheelController,
  WheelHost,
  type BrokerConnector,
  type ControlMsg,
  type WheelPhoneStatus,
} from '../src/wheel/link';
import {
  BROKERS,
  decodeVarInt,
  encodeConnect,
  encodePublish,
  encodeSubscribe,
  encodeVarInt,
  parsePackets,
} from '../src/wheel/mqtt';
import {
  effectiveScreenAngle,
  OneEuroFilter,
  pedalLevelFromPoint,
  shapeWheelSteer,
  sliderNormFromPoint,
} from '../src/wheel/phone';
import { stepWheelSpring } from '../src/render/interior';
import { wheelAngle } from '../src/ui/touch';
import { qrMatrix, qrSvg } from '../src/wheel/qr';

describe('QR code generator (ISO/IEC 18004 Level L)', () => {
  it('encodes short strings in Version 1 with valid finder & timing patterns', () => {
    const m = qrMatrix('HELLO WORLD');
    expect(m.version).toBe(1);
    expect(m.size).toBe(21);
    expect(m.modules.length).toBe(21 * 21);

    // Top-left finder outer border + center 3x3 dark + white separator
    const at = (r: number, c: number) => m.modules[r * m.size + c];
    expect(at(0, 0)).toBe(1);
    expect(at(0, 6)).toBe(1);
    expect(at(3, 3)).toBe(1);
    expect(at(1, 1)).toBe(0);
    expect(at(7, 0)).toBe(0);
    expect(at(0, 7)).toBe(0);
    // Dark module at (size - 8, 8)
    expect(at(m.size - 8, 8)).toBe(1);
    // Timing strip alternating at row 6
    expect(at(6, 8)).toBe(1);
    expect(at(6, 9)).toBe(0);
    expect(at(6, 10)).toBe(1);
  });

  it('encodes realistic wheel pairing URLs cleanly into crisp SVG', () => {
    const url = 'https://mablr.github.io/car_simulator/?wheel=k8m4p2x9&b=0';
    const m = qrMatrix(url);
    expect(m.version).toBe(4);
    expect(m.size).toBe(33);

    const svg = qrSvg(url, 4);
    expect(svg).toContain('viewBox="0 0 41 41"');
    expect(svg).toContain('fill="#ffffff"');
    expect(svg).toContain('fill="#000000"');
    expect(svg).toContain('shape-rendering="crispEdges"');
  });

  it('supports multi-block versions (V6..V10) up to 271 bytes and rejects overflow', () => {
    const v6 = qrMatrix('a'.repeat(120));
    expect(v6.version).toBe(6);
    expect(v6.size).toBe(41);

    const v7 = qrMatrix('b'.repeat(150));
    expect(v7.version).toBe(7);
    expect(v7.size).toBe(45);

    const v10 = qrMatrix('c'.repeat(271));
    expect(v10.version).toBe(10);
    expect(v10.size).toBe(57);

    expect(() => qrMatrix('d'.repeat(272))).toThrow(/too long/i);
  });
});

describe('MQTT 3.1.1 wire codec', () => {
  it('round-trips variable-length integers across 1, 2, and 3 byte boundaries', () => {
    for (const n of [0, 1, 127, 128, 300, 16383, 16384, 65535]) {
      const encoded = new Uint8Array(encodeVarInt(n));
      const decoded = decodeVarInt(encoded, 0);
      expect(decoded).toEqual({ value: n, bytes: encoded.length });
    }
  });

  it('encodes valid CONNECT (with optional auth) and SUBSCRIBE frames and puts port-443 broker first', () => {
    expect(BROKERS[0].url).toBe('wss://public.cloud.shiftr.io');
    expect(BROKERS[1].url).toBe('wss://broker.hivemq.com:8884/mqtt');
    expect(BROKERS[2].url).toBe('wss://broker.emqx.io:8084/mqtt');

    const conn = encodeConnect('csim_test1', 60);
    expect(conn[0]).toBe(0x10);
    // "MQTT" protocol name starts at byte 4
    expect(new TextDecoder().decode(conn.subarray(4, 8))).toBe('MQTT');
    expect(conn[8]).toBe(0x04); // MQTT 3.1.1
    expect(conn[9]).toBe(0x02); // CleanSession

    const connAuth = encodeConnect('csim_test1', 60, 'public', 'public');
    expect(connAuth[0]).toBe(0x10);
    expect(connAuth[9]).toBe(0xc2); // CleanSession (0x02) + User (0x80) + Pass (0x40)
    expect(new TextDecoder().decode(connAuth)).toContain('public');

    const sub = encodeSubscribe(42, 'csim-wheel-v1/abc/h');
    expect(sub[0]).toBe(0x82); // SUBSCRIBE with QoS 1 header bits
    expect((sub[2] << 8) | sub[3]).toBe(42);
    expect(sub[sub.length - 1]).toBe(0x00); // QoS 0 requested
  });

  it('parses small and multi-KB SDP PUBLISH packets across fragmented and coalesced chunks', () => {
    const bigSdp = JSON.stringify({ t: 'offer', sid: 's1', sdp: 'v=0\r\n' + 'a=candidate:'.repeat(280) });
    expect(bigSdp.length).toBeGreaterThan(3000);

    const p1 = new Uint8Array([0x20, 0x02, 0x00, 0x00]); // CONNACK OK
    const p2 = encodePublish('csim-wheel-v1/room1/h', '{"t":"hello","sid":"a"}');
    const p3 = encodePublish('csim-wheel-v1/room1/p', bigSdp);
    const p4 = new Uint8Array([0x90, 0x03, 0x00, 0x07, 0x00]); // SUBACK id 7

    const combined = new Uint8Array(p1.length + p2.length + p3.length + p4.length);
    combined.set(p1, 0);
    combined.set(p2, p1.length);
    combined.set(p3, p1.length + p2.length);
    combined.set(p4, p1.length + p2.length + p3.length);

    // Feed byte-by-byte / small uneven chunks to prove streaming reassembly
    let buf = new Uint8Array(0);
    const out: ReturnType<typeof parsePackets>['packets'] = [];
    for (let i = 0; i < combined.length; i += 37) {
      const slice = combined.subarray(i, Math.min(combined.length, i + 37));
      const merged = new Uint8Array(buf.length + slice.length);
      merged.set(buf, 0);
      merged.set(slice, buf.length);
      const res = parsePackets(merged);
      out.push(...res.packets);
      buf = res.remaining;
    }

    expect(buf.length).toBe(0);
    expect(out).toHaveLength(4);
    expect(out[0]).toEqual({ type: 'connack', code: 0 });
    expect(out[1]).toEqual({ type: 'publish', topic: 'csim-wheel-v1/room1/h', payload: '{"t":"hello","sid":"a"}' });
    expect(out[2]).toEqual({ type: 'publish', topic: 'csim-wheel-v1/room1/p', payload: bigSdp });
    expect(out[3]).toEqual({ type: 'suback', packetId: 7 });
  });
});

describe('Steering curve & WheelHost protocol', () => {
  it('shapes phone tilt angle with deadzone, calibration, and left-positive sign', () => {
    expect(shapeWheelSteer(0, 0, 45)).toBe(0);
    expect(shapeWheelSteer(1.1, 0, 45)).toBe(0);
    expect(shapeWheelSteer(-1.1, 0, 45)).toBe(0);

    // Turning phone counter-clockwise (negative wheelAngle) steers LEFT (+1)
    expect(shapeWheelSteer(-45, 0, 45)).toBeCloseTo(1, 5);
    expect(shapeWheelSteer(45, 0, 45)).toBeCloseTo(-1, 5);
    expect(shapeWheelSteer(-90, 0, 45)).toBe(1);

    // Custom center offset
    expect(shapeWheelSteer(10, 10, 45)).toBe(0);
    expect(shapeWheelSteer(-35, 10, 45)).toBeCloseTo(1, 5);
  });

  it('aligns gravity steering angle and touch coordinates when portrait-locked phone is CSS-rotated horizontal', () => {
    // Portrait-locked iOS reports nativeAngle=0, while CSS rotation holds the cockpit horizontal (+90 or -90)
    expect(effectiveScreenAngle(0, 90)).toBe(90);
    expect(effectiveScreenAngle(0, -90)).toBe(-90);
    expect(effectiveScreenAngle(90, 0)).toBe(90);

    // Turning physical landscape-left phone (cssRot=+90) clockwise 30° -> positive raw angle -> steer RIGHT (< 0)
    const cwRight = wheelAngle(30, -70, effectiveScreenAngle(0, 90));
    expect(cwRight).toBeCloseTo(30, 1);
    expect(shapeWheelSteer(cwRight, 0, 45)).toBeLessThan(-0.5);

    // Turning counter-clockwise 30° -> negative raw angle -> steer LEFT (> 0)
    const ccwLeft = wheelAngle(-30, -70, effectiveScreenAngle(0, 90));
    expect(ccwLeft).toBeCloseTo(-30, 1);
    expect(shapeWheelSteer(ccwLeft, 0, 45)).toBeGreaterThan(0.5);

    // Flipped 180° (cssRot=-90, camera on right): turning clockwise 30° still steers RIGHT (< 0)
    const flippedCwRight = wheelAngle(-30, 70, effectiveScreenAngle(0, -90));
    expect(flippedCwRight).toBeCloseTo(30, 1);
    expect(shapeWheelSteer(flippedCwRight, 0, 45)).toBeLessThan(-0.5);

    // Pedal hit-testing across native landscape (0), portrait-locked (+90), and flipped (-90)
    const box = { left: 100, right: 300, top: 50, bottom: 250, width: 200, height: 200 };
    expect(pedalLevelFromPoint(box, 200, 60, 0)).toBeCloseTo(1, 3); // top of vertical pedal
    expect(pedalLevelFromPoint(box, 200, 240, 0)).toBeLessThan(0.3); // bottom of vertical pedal
    expect(pedalLevelFromPoint(box, 290, 150, 90)).toBeCloseTo(1, 3); // visual top = portrait right (+X)
    expect(pedalLevelFromPoint(box, 110, 150, 90)).toBeLessThan(0.3); // visual bottom = portrait left (-X)
    expect(pedalLevelFromPoint(box, 110, 150, -90)).toBeCloseTo(1, 3); // flipped visual top = portrait left (-X)

    // Slider hit-testing across 0, +90, and -90
    expect(sliderNormFromPoint(box, 100, 150, 0)).toBe(-1);
    expect(sliderNormFromPoint(box, 300, 150, 0)).toBe(1);
    expect(sliderNormFromPoint(box, 200, 50, 90)).toBe(-1); // visual left = portrait top (-Y)
    expect(sliderNormFromPoint(box, 200, 250, 90)).toBe(1); // visual right = portrait bottom (+Y)
    expect(sliderNormFromPoint(box, 200, 250, -90)).toBe(-1); // flipped visual left = portrait bottom (+Y)
  });

  it('builds compact wheel pairing URLs stripping map/car query params', () => {
    const url = buildWheelUrl('ab34cd56', 1, 'https://mablr.github.io/car_simulator/?map=portugal&car=quattro#top');
    expect(url).toBe('https://mablr.github.io/car_simulator/?wheel=ab34cd56&b=1');
  });

  it('deduplicates out-of-order UDP control frames, preserves lossless counters, and triggers dead-man switch', () => {
    const onShift = vi.fn();
    const onCamera = vi.fn();
    const onRestart = vi.fn();
    const host = new WheelHost({ onShift, onCamera, onRestart });

    const pkt = (overrides: Partial<ControlMsg>): ControlMsg => ({
      t: 'c', s: 0, g: 0, b: 0, h: 0, u: 0, d: 0, c: 0, r: 0, q: 1, ...overrides,
    });

    // Packet 1 establishes baseline counters and snaps initial steer immediately
    host.handleControl(pkt({ q: 1, s: 0.4, g: 0.8, u: 0, d: 0, c: 0, r: 0 }), 'direct', 1000);
    expect(host.input).toEqual({ steer: 0.4, gas: 0.8, brake: 0, handbrake: 0, active: true });
    expect(host.rawSteer).toBe(0.4);

    // Packet 5 arrives (packets 2..4 dropped!) carrying +2 shift ups and +1 camera
    host.handleControl(pkt({ q: 5, s: -0.6, g: 1.0, b: 0, h: 1, u: 2, d: 0, c: 1, r: 0 }), 'direct', 1050);
    expect(host.rawSteer).toBe(-0.6);
    expect(host.input.gas).toBe(1.0);
    expect(host.input.brake).toBe(0);
    expect(host.input.handbrake).toBe(1);
    expect(host.input.active).toBe(true);
    expect(onShift).toHaveBeenCalledTimes(2);
    expect(onShift).toHaveBeenCalledWith(1);
    expect(onCamera).toHaveBeenCalledTimes(1);

    // Stale packet 3 arrives late: analog values must NOT overwrite packet 5!
    host.handleControl(pkt({ q: 3, s: 0.9, g: 0.1, u: 1, d: 0, c: 0, r: 0 }), 'direct', 1060);
    expect(host.rawSteer).toBe(-0.6);
    expect(host.input.gas).toBe(1.0);
    expect(onShift).toHaveBeenCalledTimes(2);

    // Packet 6 triggers shift down and restart
    host.handleControl(pkt({ q: 6, s: 0, g: 0, b: 0.5, u: 2, d: 1, c: 1, r: 1 }), 'direct', 1100);
    expect(onShift).toHaveBeenLastCalledWith(-1);
    expect(onRestart).toHaveBeenCalledTimes(1);

    // Dead-man's switch: stays active at +300 ms, zeroes everything past +450 ms
    host.poll(1400);
    expect(host.input.active).toBe(true);
    expect(host.input.brake).toBe(0.5);

    host.poll(1600);
    expect(host.input).toEqual({ steer: 0, gas: 0, brake: 0, handbrake: 0, active: false });

    // Single-frame desktop render stall grace: 1 slow frame does not falsely zero active input,
    // but a second consecutive frame with no new packets still trips the dead-man's switch.
    host.handleControl(pkt({ q: 7, g: 0.9 }), 'direct', 2000);
    host.poll(2016); // normal frame
    host.poll(2520); // 504 ms render hitch -> single grace turn
    expect(host.input.active).toBe(true);
    expect(host.input.gas).toBe(0.9);
    host.poll(2540); // still no packet -> trips cleanly
    expect(host.input.active).toBe(false);
    expect(host.input.gas).toBe(0);
  });

  it('OneEuroFilter suppresses hand tremor while tracking fast flicks with minimal lag', () => {
    const f = new OneEuroFilter(2.4, 4.0, 1.0);
    const dt = 1 / 60;

    // Feed 15 Hz ±0.03 hand tremor around 0.25 -> RMS noise must drop by > 60%
    let rawSq = 0;
    let filtSq = 0;
    f.filter(0.25, dt);
    for (let i = 1; i <= 120; i++) {
      const noise = Math.sin(2 * Math.PI * 15 * i * dt) * 0.03;
      const out = f.filter(0.25 + noise, dt);
      if (i > 20) {
        rawSq += noise * noise;
        filtSq += (out - 0.25) * (out - 0.25);
      }
    }
    expect(Math.sqrt(filtSq / 100)).toBeLessThan(Math.sqrt(rawSq / 100) * 0.4);

    // Reset cleanly to 0 and track a rapid 0 -> 1.0 rally flick in 150 ms with minimal residual lag
    f.reset(0);
    let last = 0;
    const steps = 9; // 9 * 16.67 ms = 150 ms
    for (let i = 1; i <= steps; i++) {
      last = f.filter(i / steps, dt);
    }
    expect(last).toBeGreaterThan(0.92);
    expect(last).toBeLessThanOrEqual(1.0);
  });

  it('WheelHost.poll smoothly interpolates steering between 32 ms packets at 120 Hz without stair-stepping', () => {
    const host = new WheelHost();
    const pkt = (q: number, s: number): ControlMsg => ({
      t: 'c', s, g: 0.5, b: 0, h: 0, u: 0, d: 0, c: 0, r: 0, q,
    });

    // Establish initial session at steer = 0
    host.handleControl(pkt(1, 0), 'relay', 1000);
    host.poll(1000);
    expect(host.input.steer).toBe(0);

    // Feed packets every 32 ms stepping from 0 -> 0.6 while polling at 120 Hz (8.33 ms)
    const samples: number[] = [];
    let q = 2;
    for (let step = 1; step <= 16; step++) {
      const t = 1000 + step * (1000 / 120);
      if (step === 4) host.handleControl(pkt(q++, 0.25), 'relay', t);
      if (step === 8) host.handleControl(pkt(q++, 0.5), 'relay', t);
      if (step === 12) host.handleControl(pkt(q++, 0.6), 'relay', t);
      if (step === 16) host.handleControl(pkt(q++, 0.6), 'relay', t);
      host.poll(t);
      samples.push(host.input.steer);
    }

    // After packet at step 4 (index 3), every subsequent frame must advance monotonically without frozen plateaus
    let maxStep = 0;
    for (let i = 4; i < samples.length; i++) {
      const delta = samples[i] - samples[i - 1];
      expect(delta).toBeGreaterThan(0);
      if (delta > maxStep) maxStep = delta;
    }
    expect(maxStep).toBeLessThan(0.12);
    // Keep polling with target held at 0.6 -> converges within 0.02 inside 120 ms
    for (let step = 17; step <= 30; step++) {
      const t = 1000 + step * (1000 / 120);
      if (step % 4 === 0) host.handleControl(pkt(q++, 0.6), 'relay', t);
      host.poll(t);
    }
    expect(Math.abs(host.input.steer - 0.6)).toBeLessThan(0.02);

    // Dead-man's switch resets both smoothed and raw steering once packets stop past DEADMAN_MS
    const endT = 1000 + 30 * (1000 / 120);
    host.poll(endT + 200);
    host.poll(endT + 400);
    host.poll(endT + 500);
    expect(host.input.active).toBe(false);
    expect(host.input.steer).toBe(0);
    expect(host.rawSteer).toBe(0);
  });

  it('stepWheelSpring animates 1st-person wheel rotation monotonically with C1 continuity and zero overshoot', () => {
    const state = { angle: 0, vel: 0 };
    const dt = 1 / 60;
    let prevAngle = 0;
    let peakVel = 0;

    for (let i = 0; i < 12; i++) {
      const next = stepWheelSpring(state, 2.0, dt);
      expect(next).toBeGreaterThanOrEqual(prevAngle);
      expect(next).toBeLessThanOrEqual(2.0);
      if (state.vel > peakVel) peakVel = state.vel;
      prevAngle = next;
    }
    // Velocity rose smoothly then decayed (bell-shaped C1 response)
    expect(peakVel).toBeGreaterThan(10);
    expect(state.vel).toBeLessThan(peakVel);
    // Converged within 1e-3 in < 200 ms (12 frames = 200 ms)
    expect(Math.abs(state.angle - 2.0)).toBeLessThan(0.05);
    for (let i = 0; i < 6; i++) stepWheelSpring(state, 2.0, dt);
    expect(Math.abs(state.angle - 2.0)).toBeLessThan(1e-3);
  });
});

describe('Phone wheel persistence & seamless reconnect across map/car/quality reloads', () => {
  function makeInMemoryBroker() {
    const subs = new Map<string, Set<{ onMessage: (t: string, p: string) => void; connected: boolean }>>();
    const published: { topic: string; payload: string }[] = [];
    const connect: BrokerConnector = async (preferredIdx) => {
      const myTopics = new Set<string>();
      const client = {
        onMessage: (_t: string, _p: string) => {},
        onClose: () => {},
        connected: true,
        bufferedAmount: 0,
        async subscribe(topic: string) {
          myTopics.add(topic);
          let set = subs.get(topic);
          if (!set) subs.set(topic, (set = new Set()));
          set.add(client);
        },
        publish(topic: string, payload: string) {
          if (!client.connected) return;
          published.push({ topic, payload });
          const targets = subs.get(topic);
          if (!targets) return;
          for (const target of [...targets]) {
            if (target.connected) target.onMessage(topic, payload);
          }
        },
        close() {
          client.connected = false;
          for (const t of myTopics) subs.get(t)?.delete(client);
          myTopics.clear();
        },
      };
      return { client, brokerIdx: preferredIdx ?? 0 };
    };
    return { connect, published };
  }

  it('persists and validates SavedWheelSession in sessionStorage cleanly', () => {
    const store = new Map<string, string>();
    const prev = globalThis.sessionStorage;
    Object.defineProperty(globalThis, 'sessionStorage', {
      configurable: true,
      value: {
        getItem: (k: string) => store.get(k) ?? null,
        setItem: (k: string, v: string) => store.set(k, v),
        removeItem: (k: string) => store.delete(k),
      },
    });
    try {
      expect(loadWheelSession()).toBeNull();
      saveWheelSession({ room: 'k8m4p2x9', brokerIdx: 1, paired: true });
      expect(loadWheelSession()).toEqual({ room: 'k8m4p2x9', brokerIdx: 1, paired: true });

      store.set(WHEEL_SESSION_KEY, '{bad json');
      expect(loadWheelSession()).toBeNull();
      store.set(WHEEL_SESSION_KEY, JSON.stringify({ room: 'bad room!', brokerIdx: 0, paired: true }));
      expect(loadWheelSession()).toBeNull();

      saveWheelSession({ room: 'abcd1234', brokerIdx: 0, paired: false });
      clearWheelSession();
      expect(loadWheelSession()).toBeNull();
    } finally {
      Object.defineProperty(globalThis, 'sessionStorage', { configurable: true, value: prev });
    }
  });

  it('keeps the phone paired across desktop suspend -> reload -> resume without re-scanning QR or re-firing old actions', async () => {
    const broker = makeInMemoryBroker();
    const phoneStatuses: WheelPhoneStatus[] = [];

    const host1Shifts = vi.fn();
    const host1 = new WheelHost({ onShift: host1Shifts });
    const started1 = await host1.start({ brokerIdx: 1, connect: broker.connect });

    const phone = new WheelController(
      started1.room,
      started1.brokerIdx,
      { onStatus: (st) => phoneStatuses.push(st) },
      { connect: broker.connect },
    );
    await phone.start();

    // Paired over relay immediately
    expect(phoneStatuses.some((s) => s.state === 'connected' && s.mode === 'relay')).toBe(true);
    phone.shiftUp();
    phone.shiftUp();
    phone.setControls(0.42, 0.8, 0, false);
    expect(host1.input.active).toBe(true);
    expect(host1Shifts).toHaveBeenCalledTimes(2);

    // Desktop reloads (map / car / quality change): calls suspend() instead of close()
    broker.published.length = 0;
    host1.suspend();
    expect(broker.published.some((p) => JSON.parse(p.payload).t === 'pause')).toBe(true);
    expect(broker.published.some((p) => JSON.parse(p.payload).t === 'bye')).toBe(false);

    // Phone stays alive in waiting state (NEVER transitions to disconnected!)
    const lastAfterPause = phoneStatuses[phoneStatuses.length - 1];
    expect(lastAfterPause.state).toBe('waiting');
    expect(phoneStatuses.some((s) => s.state === 'disconnected')).toBe(false);

    // Reloaded desktop creates Host 2 with the exact saved { room, brokerIdx }
    const host2Shifts = vi.fn();
    const host2Connect = vi.fn();
    const host2 = new WheelHost({ onShift: host2Shifts, onConnect: host2Connect });
    const started2 = await host2.start({
      room: started1.room,
      brokerIdx: started1.brokerIdx,
      connect: broker.connect,
    });
    expect(started2.room).toBe(started1.room);
    expect(started2.brokerIdx).toBe(started1.brokerIdx);
    expect(host2Connect).toHaveBeenCalledWith('relay');
    expect(phoneStatuses[phoneStatuses.length - 1].state).toBe('connected');

    // Phone continues driving on Host 2: steering works and old shiftUp counts do NOT spuriously replay
    phone.setControls(-0.35, 0.65, 0, false);
    // The relay leaves 20 ms between packets: wait for the packet itself, however late the timers run
    await vi.waitFor(() => expect(host2.rawSteer).toBeCloseTo(-0.35, 2), { timeout: 5000, interval: 5 });
    expect(host2.input.active).toBe(true);
    expect(host2.input.gas).toBeCloseTo(0.65, 2);
    expect(host2Shifts).not.toHaveBeenCalled();

    // New shift on Host 2 DOES work cleanly
    phone.shiftUp();
    expect(host2Shifts).toHaveBeenCalledTimes(1);

    // Explicit Disconnect button calls host2.close() -> sends 'bye' -> phone disconnects cleanly
    broker.published.length = 0;
    host2.close();
    expect(broker.published.some((p) => JSON.parse(p.payload).t === 'bye')).toBe(true);
    expect(phoneStatuses[phoneStatuses.length - 1].state).toBe('disconnected');
    phone.close();
  });

  it('announces host_ready if a relay control packet arrives before hello on a reloaded host', async () => {
    const broker = makeInMemoryBroker();
    const host = new WheelHost();
    const started = await host.start({ room: 'z9x8c7v6', brokerIdx: 0, connect: broker.connect });

    broker.published.length = 0;
    // Simulate a stray relay control packet arriving after a super-fast reload where pause was missed
    host.handleControl({ t: 'c', s: 0.5, g: 0.7, b: 0, h: 0, u: 3, d: 1, c: 0, r: 0, q: 50 }, 'relay', 5000);
    expect(host.input.active).toBe(true);
    expect(host.rawSteer).toBe(0.5);
    expect(broker.published.some((p) => p.topic.includes(started.room) && JSON.parse(p.payload).t === 'host_ready')).toBe(true);
    host.close();
  });

  it('builds same-origin /wheel-ws URLs on Railway/localhost and skips them on GitHub Pages', () => {
    expect(DIRECT_WS_BROKER_IDX).toBe(99);
    expect(directWheelWsUrl('ab12cd34', 'host', 'https://carsimulator-production.up.railway.app/?map=spa'))
      .toBe('wss://carsimulator-production.up.railway.app/wheel-ws?room=ab12cd34&role=host');
    expect(directWheelWsUrl('ab12cd34', 'phone', 'http://localhost:3000/?wheel=ab12cd34&b=99'))
      .toBe('ws://localhost:3000/wheel-ws?room=ab12cd34&role=phone');
    expect(directWheelWsUrl('ab12cd34', 'host', 'https://mablr.github.io/car_simulator/?map=spa')).toBeNull();

    const qrUrl = buildWheelUrl('ab12cd34', DIRECT_WS_BROKER_IDX, 'https://carsimulator-production.up.railway.app/?map=spa');
    expect(qrUrl).toBe('https://carsimulator-production.up.railway.app/?wheel=ab12cd34&b=99');
  });

  it('flushes discrete pedal press/release edges immediately with zero throttle delay', async () => {
    const broker = makeInMemoryBroker();
    const host = new WheelHost();
    const started = await host.start({ brokerIdx: DIRECT_WS_BROKER_IDX, connect: broker.connect });
    const phone = new WheelController(started.room, DIRECT_WS_BROKER_IDX, {}, { connect: broker.connect });
    await phone.start();

    broker.published.length = 0;
    // Immediately press gas -> must transmit on the exact synchronous call (0 ms gate)
    phone.setControls(0, 0.75, 0, false);
    expect(broker.published.some((p) => {
      const m = JSON.parse(p.payload);
      return m.t === 'c' && m.g === 0.75;
    })).toBe(true);

    broker.published.length = 0;
    // Immediately release gas and slam brake within the same millisecond -> 0 ms edge flush
    phone.setControls(0, 0, 0.9, false);
    expect(broker.published.some((p) => {
      const m = JSON.parse(p.payload);
      return m.t === 'c' && m.g === 0 && m.b === 0.9;
    })).toBe(true);

    phone.close();
    host.close();
  });

  it('snaps direct-mode WheelHost steering and Driver remote controls with 0 ms delay', () => {
    const host = new WheelHost();
    const pkt = (q: number, s: number, g = 0, b = 0, h: 0 | 1 = 0): ControlMsg => ({
      t: 'c', s, g, b, h, u: 0, d: 0, c: 0, r: 0, q,
    });

    // Direct WebRTC UDP packets must snap steer immediately on arrival and across poll()
    host.handleControl(pkt(1, 0, 0, 0, 0), 'direct', 1000);
    host.handleControl(pkt(2, 0.82, 0.95, 0, 0), 'direct', 1008);
    expect(host.input.steer).toBeCloseTo(0.82, 6);
    host.poll(1012);
    expect(host.input.steer).toBeCloseTo(0.82, 6);

    host.handleControl(pkt(3, -0.65, 0, 0.88, 1), 'direct', 1016);
    expect(host.input.steer).toBeCloseTo(-0.65, 6);
    expect(host.input.brake).toBeCloseTo(0.88, 6);
    expect(host.input.handbrake).toBe(1);

    // Driver applies remote wheel pedals & steering immediately on the very next frame (0 ms ramp)
    const origAdd = globalThis.addEventListener;
    const origNav = globalThis.navigator;
    Object.defineProperty(globalThis, 'addEventListener', { configurable: true, value: () => {} });
    Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { getGamepads: () => [] } });
    try {
      const car = new Vehicle(ALPINE_A110, FLAT);
      car.reset(0, 0, 0);
      const fakeTouch = {
        shown: false,
        state: { steer: 0, gas: 0, brake: 0, handbrake: 0, analog: false },
        onShift: () => {},
      } as unknown as Touch;
      const driver = new Driver(car, fakeTouch, () => {});
      driver.automatic = false;
      driver.remote = host.input;

      driver.update(0.004);
      expect(driver.controls.throttle).toBe(0);
      expect(driver.controls.brake).toBeCloseTo(0.88, 5);
      expect(driver.controls.handbrake).toBe(1);
      expect(driver.controls.steer).toBeCloseTo(-0.65, 3);

      // Flip back to full throttle + opposite lock -> reflected immediately in a single 4 ms tick
      host.handleControl(pkt(4, 0.75, 1, 0, 0), 'direct', 1020);
      driver.update(0.004);
      expect(driver.controls.throttle).toBe(1);
      expect(driver.controls.brake).toBe(0);
      expect(driver.controls.handbrake).toBe(0);
      expect(driver.controls.steer).toBeCloseTo(0.75, 3);
    } finally {
      Object.defineProperty(globalThis, 'addEventListener', { configurable: true, value: origAdd });
      Object.defineProperty(globalThis, 'navigator', { configurable: true, value: origNav });
    }
  });
});
