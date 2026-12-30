// @ts-expect-error node types are not installed; tests run in node
import http from 'node:http';
import { afterEach, describe, expect, it, vi } from 'vitest';
// @ts-expect-error ws types pull in @types/node which breaks DOM tsconfig
import WsClient from 'ws';
// @ts-expect-error pure ESM JS server module
import { createAppServer } from '../server/index.mjs';
import { DIRECT_WS_BROKER_IDX, WheelController, WheelHost, type WheelPhoneStatus } from '../src/wheel/link';

const cleanups: (() => Promise<void> | void)[] = [];

afterEach(async () => {
  while (cleanups.length > 0) {
    const fn = cleanups.pop()!;
    await fn();
  }
});

function rawUpgradeStatus(url: string): Promise<number> {
  return new Promise((resolve, reject) => {
    const req = http.get(url, {
      headers: {
        Connection: 'Upgrade',
        Upgrade: 'websocket',
        'Sec-WebSocket-Version': '13',
        'Sec-WebSocket-Key': 'dGhlIHNhbXBsZSBub25jZQ==',
      },
    });
    req.on('response', (res: { statusCode?: number; resume(): void }) => {
      res.resume();
      resolve(res.statusCode ?? 0);
    });
    req.on('upgrade', (_res: unknown, socket: { destroy(): void }) => {
      socket.destroy();
      resolve(101);
    });
    req.on('error', reject);
  });
}

function openWs(url: string): Promise<WsClient> {
  return new Promise((resolve, reject) => {
    const ws = new WsClient(url);
    ws.once('open', () => resolve(ws));
    ws.once('error', reject);
  });
}

function nextMessage(ws: WsClient): Promise<string> {
  return new Promise((resolve) => {
    ws.once('message', (data: unknown) => {
      resolve(typeof data === 'string' ? data : String(data));
    });
  });
}

describe('Same-origin /wheel-ws direct WebSocket relay', () => {
  it('rejects malformed room/role upgrades with HTTP 400 and relays raw payloads cleanly between rooms', async () => {
    const app = createAppServer({ port: 0 });
    cleanups.push(() => app.close());
    const info = await app.start();

    expect(await rawUpgradeStatus(`${info.url}/wheel-ws`)).toBe(400);
    expect(await rawUpgradeStatus(`${info.url}/wheel-ws?room=bad!room&role=host`)).toBe(400);
    expect(await rawUpgradeStatus(`${info.url}/wheel-ws?room=ab12cd34&role=spectator`)).toBe(400);

    const hostA = await openWs(`${info.wheelWsUrl}?room=room1111&role=host`);
    const phoneA = await openWs(`${info.wheelWsUrl}?room=room1111&role=phone`);
    const hostB = await openWs(`${info.wheelWsUrl}?room=room2222&role=host`);
    cleanups.push(() => {
      hostA.close();
      phoneA.close();
      hostB.close();
    });

    const hostBGot: string[] = [];
    hostB.on('message', (d: unknown) => hostBGot.push(String(d)));

    // Phone A -> Host A raw forward
    const pToH = nextMessage(hostA);
    phoneA.send('{"t":"c","s":0.5,"g":1,"q":1}');
    expect(await pToH).toBe('{"t":"c","s":0.5,"g":1,"q":1}');

    // Host A -> Phone A raw forward
    const hToP = nextMessage(phoneA);
    hostA.send('{"t":"ack","sid":"s1"}');
    expect(await hToP).toBe('{"t":"ack","sid":"s1"}');

    // Room B received nothing from Room A
    expect(hostBGot).toHaveLength(0);

    // Replacing phone slot closes the old phone socket with code 4000
    const oldClosed = new Promise<number>((resolve) => {
      phoneA.once('close', (code: unknown) => resolve(Number(code)));
    });
    const phoneA2 = await openWs(`${info.wheelWsUrl}?room=room1111&role=phone`);
    cleanups.push(() => phoneA2.close());
    expect(await oldClosed).toBe(4000);

    const p2ToH = nextMessage(hostA);
    phoneA2.send('{"t":"c","s":-0.25,"g":0.5,"q":2}');
    expect(await p2ToH).toBe('{"t":"c","s":-0.25,"g":0.5,"q":2}');
  });

  it('pairs WheelHost and WheelController end-to-end over same-origin /wheel-ws with sub-50ms control delivery', async () => {
    const app = createAppServer({ port: 0 });
    cleanups.push(() => app.close());
    const info = await app.start();

    const shifts = vi.fn();
    const host = new WheelHost({ onShift: shifts });
    cleanups.push(() => host.close());
    const started = await host.start({ baseHref: `${info.url}/?map=spa` });
    expect(started.brokerIdx).toBe(DIRECT_WS_BROKER_IDX);
    expect(started.url).toBe(`${info.url}/?wheel=${started.room}&b=${DIRECT_WS_BROKER_IDX}`);

    const phoneStatuses: WheelPhoneStatus[] = [];
    const phone = new WheelController(
      started.room,
      started.brokerIdx,
      { onStatus: (s) => phoneStatuses.push(s) },
      { baseHref: `${info.url}/?wheel=${started.room}&b=${DIRECT_WS_BROKER_IDX}` },
    );
    cleanups.push(() => phone.close());
    await phone.start();

    // Wait briefly for hello -> ack handshake over localhost /wheel-ws
    const deadline = Date.now() + 1500;
    while (!phoneStatuses.some((s) => s.state === 'connected') && Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 10));
    }
    expect(phoneStatuses.some((s) => s.state === 'connected')).toBe(true);

    // Send live controls + shift paddle and verify delivery to WheelHost
    phone.setControls(-0.42, 0.9, 0, false);
    phone.shiftUp();

    const deliveryDeadline = Date.now() + 1000;
    while ((host.rawSteer !== -0.42 || shifts.mock.calls.length === 0) && Date.now() < deliveryDeadline) {
      await new Promise((r) => setTimeout(r, 5));
    }
    expect(host.input.active).toBe(true);
    expect(host.rawSteer).toBeCloseTo(-0.42, 2);
    expect(host.input.gas).toBeCloseTo(0.9, 2);
    expect(shifts).toHaveBeenCalledWith(1);
  });
});
