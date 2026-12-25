import { describe, expect, it, vi } from 'vitest';
import { buildWheelUrl, WheelHost, type ControlMsg } from '../src/wheel/link';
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
  pedalLevelFromPoint,
  shapeWheelSteer,
  sliderNormFromPoint,
} from '../src/wheel/phone';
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

    // Packet 1 establishes baseline counters
    host.handleControl(pkt({ q: 1, s: 0.4, g: 0.8, u: 0, d: 0, c: 0, r: 0 }), 'direct', 1000);
    expect(host.input).toEqual({ steer: 0.4, gas: 0.8, brake: 0, handbrake: 0, active: true });

    // Packet 5 arrives (packets 2..4 dropped!) carrying +2 shift ups and +1 camera
    host.handleControl(pkt({ q: 5, s: -0.6, g: 1.0, b: 0, h: 1, u: 2, d: 0, c: 1, r: 0 }), 'direct', 1050);
    expect(host.input).toEqual({ steer: -0.6, gas: 1.0, brake: 0, handbrake: 1, active: true });
    expect(onShift).toHaveBeenCalledTimes(2);
    expect(onShift).toHaveBeenCalledWith(1);
    expect(onCamera).toHaveBeenCalledTimes(1);

    // Stale packet 3 arrives late: analog values must NOT overwrite packet 5!
    host.handleControl(pkt({ q: 3, s: 0.9, g: 0.1, u: 1, d: 0, c: 0, r: 0 }), 'direct', 1060);
    expect(host.input.steer).toBe(-0.6);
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
});
