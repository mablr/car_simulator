/**
 * Minimal zero-dependency MQTT 3.1.1 over WebSocket client.
 * Used for fast zero-backend WebRTC signaling and automatic WSS relay fallback.
 */

export const BROKERS = [
  'wss://broker.hivemq.com:8884/mqtt',
  'wss://broker.emqx.io:8884/mqtt',
] as const;

const encoder = new TextEncoder();
const decoder = new TextDecoder();

export function encodeVarInt(n: number): number[] {
  const out: number[] = [];
  let x = n;
  do {
    let byte = x & 0x7f;
    x >>>= 7;
    if (x > 0) byte |= 0x80;
    out.push(byte);
  } while (x > 0);
  return out;
}

export function decodeVarInt(buf: Uint8Array, offset: number): { value: number; bytes: number } | null {
  let mult = 1;
  let value = 0;
  let bytes = 0;
  while (offset + bytes < buf.length) {
    const byte = buf[offset + bytes++];
    value += (byte & 0x7f) * mult;
    if ((byte & 0x80) === 0) return { value, bytes };
    mult *= 128;
    if (bytes >= 4) throw new Error('Malformed MQTT remaining length');
  }
  return null;
}

function utf8Field(text: string): Uint8Array<ArrayBuffer> {
  const bytes = encoder.encode(text);
  const out = new Uint8Array(2 + bytes.length);
  out[0] = (bytes.length >>> 8) & 0xff;
  out[1] = bytes.length & 0xff;
  out.set(bytes, 2);
  return out;
}

function buildPacket(headerByte: number, body: Uint8Array): Uint8Array<ArrayBuffer> {
  const lenBytes = encodeVarInt(body.length);
  const out = new Uint8Array(1 + lenBytes.length + body.length);
  out[0] = headerByte;
  out.set(lenBytes, 1);
  out.set(body, 1 + lenBytes.length);
  return out;
}

export function encodeConnect(clientId: string, keepAlive = 60): Uint8Array<ArrayBuffer> {
  const idField = utf8Field(clientId);
  // Protocol Name "MQTT" (6) + Level 4 (1) + CleanSession 0x02 (1) + KeepAlive (2) = 10 bytes
  const body = new Uint8Array(10 + idField.length);
  body.set([0x00, 0x04, 0x4d, 0x51, 0x54, 0x54, 0x04, 0x02, (keepAlive >>> 8) & 0xff, keepAlive & 0xff], 0);
  body.set(idField, 10);
  return buildPacket(0x10, body);
}

export function encodeSubscribe(packetId: number, topic: string): Uint8Array<ArrayBuffer> {
  const topicField = utf8Field(topic);
  const body = new Uint8Array(2 + topicField.length + 1);
  body[0] = (packetId >>> 8) & 0xff;
  body[1] = packetId & 0xff;
  body.set(topicField, 2);
  body[2 + topicField.length] = 0x00; // Requested QoS 0
  return buildPacket(0x82, body);
}

export function encodePublish(topic: string, payload: string | Uint8Array): Uint8Array<ArrayBuffer> {
  const topicField = utf8Field(topic);
  const data = typeof payload === 'string' ? encoder.encode(payload) : payload;
  const body = new Uint8Array(topicField.length + data.length);
  body.set(topicField, 0);
  body.set(data, topicField.length);
  return buildPacket(0x30, body);
}

export function encodePingReq(): Uint8Array<ArrayBuffer> {
  return new Uint8Array([0xc0, 0x00]);
}

export function encodeDisconnect(): Uint8Array<ArrayBuffer> {
  return new Uint8Array([0xe0, 0x00]);
}

export type MqttPacket =
  | { type: 'connack'; code: number }
  | { type: 'suback'; packetId: number }
  | { type: 'publish'; topic: string; payload: string }
  | { type: 'pingresp' }
  | { type: 'other'; packetType: number };

export function parsePackets(buf: Uint8Array<ArrayBuffer>): { packets: MqttPacket[]; remaining: Uint8Array<ArrayBuffer> } {
  const packets: MqttPacket[] = [];
  let offset = 0;

  while (offset + 2 <= buf.length) {
    const header = buf[offset];
    const lenInfo = decodeVarInt(buf, offset + 1);
    if (!lenInfo) break;
    const bodyStart = offset + 1 + lenInfo.bytes;
    const packetEnd = bodyStart + lenInfo.value;
    if (packetEnd > buf.length) break;

    const packetType = header >>> 4;
    if (packetType === 2 && lenInfo.value >= 2) {
      packets.push({ type: 'connack', code: buf[bodyStart + 1] });
    } else if (packetType === 9 && lenInfo.value >= 2) {
      const packetId = (buf[bodyStart] << 8) | buf[bodyStart + 1];
      packets.push({ type: 'suback', packetId });
    } else if (packetType === 13) {
      packets.push({ type: 'pingresp' });
    } else if (packetType === 3 && lenInfo.value >= 2) {
      const topicLen = (buf[bodyStart] << 8) | buf[bodyStart + 1];
      const topicStart = bodyStart + 2;
      const topicEnd = topicStart + topicLen;
      const qos = (header >>> 1) & 0x03;
      const payloadStart = topicEnd + (qos > 0 ? 2 : 0);
      if (payloadStart <= packetEnd) {
        const topic = decoder.decode(buf.subarray(topicStart, topicEnd));
        const payload = decoder.decode(buf.subarray(payloadStart, packetEnd));
        packets.push({ type: 'publish', topic, payload });
      }
    } else {
      packets.push({ type: 'other', packetType });
    }

    offset = packetEnd;
  }

  return { packets, remaining: offset === 0 ? buf : buf.slice(offset) };
}

function concatBytes(a: Uint8Array<ArrayBuffer>, b: Uint8Array<ArrayBuffer>): Uint8Array<ArrayBuffer> {
  if (a.length === 0) return b;
  const out = new Uint8Array(a.length + b.length);
  out.set(a, 0);
  out.set(b, a.length);
  return out;
}

function randomClientId(): string {
  const chars = 'abcdefghijklmnopqrstuvwxyz0123456789';
  let out = 'csim_';
  const bytes = new Uint8Array(10);
  crypto.getRandomValues(bytes);
  for (let i = 0; i < bytes.length; i++) out += chars[bytes[i] % chars.length];
  return out;
}

export class MqttClient {
  onMessage: (topic: string, payload: string) => void = () => {};
  onClose: () => void = () => {};

  private ws: WebSocket | null = null;
  private rxBuf: Uint8Array<ArrayBuffer> = new Uint8Array(0);
  private pingTimer: ReturnType<typeof setInterval> | null = null;
  private nextPacketId = 1;
  private pendingSub = new Map<number, { resolve: () => void; reject: (err: Error) => void }>();
  private closed = false;
  private _connected = false;

  get connected(): boolean {
    return this._connected && !this.closed && this.ws?.readyState === WebSocket.OPEN;
  }

  connect(url: string, clientId = randomClientId(), timeoutMs = 4000): Promise<void> {
    return new Promise((resolve, reject) => {
      let settled = false;
      const done = (err?: Error) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        if (err) {
          this.close();
          reject(err);
        } else {
          resolve();
        }
      };

      const timer = setTimeout(() => done(new Error(`MQTT connect timeout (${url})`)), timeoutMs);
      let ws: WebSocket;
      try {
        ws = new WebSocket(url, 'mqtt');
      } catch (e) {
        done(e instanceof Error ? e : new Error(String(e)));
        return;
      }
      ws.binaryType = 'arraybuffer';
      this.ws = ws;

      ws.onopen = () => {
        ws.send(encodeConnect(clientId, 60));
      };

      ws.onerror = () => {
        if (!settled) done(new Error(`MQTT socket error (${url})`));
      };

      ws.onclose = () => {
        const wasConnected = this._connected;
        this._connected = false;
        this.clearPing();
        for (const p of this.pendingSub.values()) p.reject(new Error('MQTT closed'));
        this.pendingSub.clear();
        if (!settled) done(new Error(`MQTT socket closed before CONNACK (${url})`));
        if (wasConnected && !this.closed) this.onClose();
      };

      ws.onmessage = (ev) => {
        const handleBytes = (chunk: Uint8Array<ArrayBuffer>) => {
          this.rxBuf = concatBytes(this.rxBuf, chunk);
          let parsed: { packets: MqttPacket[]; remaining: Uint8Array<ArrayBuffer> };
          try {
            parsed = parsePackets(this.rxBuf);
          } catch (e) {
            done(e instanceof Error ? e : new Error(String(e)));
            return;
          }
          this.rxBuf = parsed.remaining;
          for (const pkt of parsed.packets) {
            if (pkt.type === 'connack') {
              if (pkt.code === 0) {
                this._connected = true;
                this.startPing();
                done();
              } else {
                done(new Error(`MQTT CONNACK refused (${pkt.code})`));
              }
            } else if (pkt.type === 'suback') {
              const p = this.pendingSub.get(pkt.packetId);
              if (p) {
                this.pendingSub.delete(pkt.packetId);
                p.resolve();
              }
            } else if (pkt.type === 'publish') {
              this.onMessage(pkt.topic, pkt.payload);
            }
          }
        };

        if (ev.data instanceof ArrayBuffer) {
          handleBytes(new Uint8Array(ev.data));
        } else if (ev.data instanceof Blob) {
          void ev.data.arrayBuffer().then((ab) => handleBytes(new Uint8Array(ab)));
        }
      };
    });
  }

  subscribe(topic: string, timeoutMs = 4000): Promise<void> {
    if (!this.connected || !this.ws) return Promise.reject(new Error('MQTT not connected'));
    const id = this.nextPacketId;
    this.nextPacketId = (this.nextPacketId % 0xffff) + 1;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pendingSub.delete(id);
        reject(new Error('MQTT SUBACK timeout'));
      }, timeoutMs);
      this.pendingSub.set(id, {
        resolve: () => {
          clearTimeout(timer);
          resolve();
        },
        reject: (err) => {
          clearTimeout(timer);
          reject(err);
        },
      });
      this.ws!.send(encodeSubscribe(id, topic));
    });
  }

  publish(topic: string, payload: string): void {
    if (!this.connected || !this.ws) return;
    try {
      this.ws.send(encodePublish(topic, payload));
    } catch {
      /* ignore transient send error */
    }
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    this._connected = false;
    this.clearPing();
    for (const p of this.pendingSub.values()) p.reject(new Error('MQTT closed'));
    this.pendingSub.clear();
    if (this.ws) {
      try {
        if (this.ws.readyState === WebSocket.OPEN) this.ws.send(encodeDisconnect());
      } catch {
        /* ignore */
      }
      try {
        this.ws.close();
      } catch {
        /* ignore */
      }
      this.ws = null;
    }
  }

  private startPing(): void {
    this.clearPing();
    this.pingTimer = setInterval(() => {
      if (this.ws?.readyState === WebSocket.OPEN) {
        try {
          this.ws.send(encodePingReq());
        } catch {
          /* ignore */
        }
      }
    }, 25_000);
  }

  private clearPing(): void {
    if (this.pingTimer !== null) {
      clearInterval(this.pingTimer);
      this.pingTimer = null;
    }
  }
}

export async function connectAnyBroker(
  preferredIdx?: number,
  timeoutMs = 3500,
): Promise<{ client: MqttClient; brokerIdx: number }> {
  const order: number[] = [];
  if (preferredIdx !== undefined && Number.isInteger(preferredIdx) && preferredIdx >= 0 && preferredIdx < BROKERS.length) {
    order.push(preferredIdx);
  }
  for (let i = 0; i < BROKERS.length; i++) {
    if (!order.includes(i)) order.push(i);
  }

  let lastErr: Error = new Error('No signaling broker reachable');
  for (const idx of order) {
    const client = new MqttClient();
    try {
      await client.connect(BROKERS[idx], undefined, timeoutMs);
      return { client, brokerIdx: idx };
    } catch (e) {
      client.close();
      lastErr = e instanceof Error ? e : new Error(String(e));
    }
  }
  throw lastErr;
}
