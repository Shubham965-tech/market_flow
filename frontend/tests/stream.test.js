import { test } from 'node:test';
import assert from 'node:assert/strict';
import { connectStream } from '../src/stream.js';

test('initial WebSocket handshake gets time to wake the host while open streams retain the heartbeat timeout', t => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout', 'setInterval'] });
  let socket;
  class TestSocket {
    static CONNECTING = 0;
    static OPEN = 1;

    constructor() {
      this.readyState = TestSocket.CONNECTING;
      socket = this;
    }

    close(code) {
      this.closedWith = code;
      this.readyState = 3;
      this.onclose?.({ code });
    }
  }

  const previousSocket = globalThis.WebSocket;
  const previousWindow = globalThis.window;
  globalThis.WebSocket = TestSocket;
  globalThis.window = { location: { origin: 'https://example.test' } };
  t.after(() => {
    globalThis.WebSocket = previousSocket;
    globalThis.window = previousWindow;
  });

  const status = [];
  const stream = connectStream('', '/ws/market', () => {}, (_, message) => {
    if (message) status.push(message);
  });
  t.mock.timers.tick(20000);
  assert.equal(socket.closedWith, undefined);
  socket.readyState = TestSocket.OPEN;
  socket.onopen();
  t.mock.timers.tick(15000);
  assert.equal(socket.closedWith, 4000);
  assert.match(status.at(-1), /No backend stream messages for 15 seconds/);
  stream.close();

  const stalled = connectStream('', '/ws/market', () => {}, (_, message) => {
    if (message) status.push(message);
  });
  t.mock.timers.tick(55000);
  assert.equal(socket.closedWith, undefined);
  t.mock.timers.tick(5000);
  assert.equal(socket.closedWith, 4000);
  assert.match(status.at(-1), /Backend connection timed out after 60 seconds/);
  stalled.close();
});
