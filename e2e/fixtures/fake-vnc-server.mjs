#!/usr/bin/env node
// A deterministic stand-in for a real VNC server in e2e (Story 2.6). The Per-Host
// Agent's `openDesktopStream` broker dials this over plain TCP (DECKHAND_VNC_TARGET)
// and relays its raw RFB bytes to the browser's noVNC client. It implements just
// enough of the RFB 3.8 handshake (ProtocolVersion → Security(None) → SecurityResult
// → ClientInit → ServerInit) that noVNC reaches its `connect` event and stays
// connected; it then ignores subsequent client messages (the framebuffer stays
// blank, which is fine — the journey asserts the stream connects, not its pixels).
//
// Usage: `node fake-vnc-server.mjs <port>` — prints `fake-vnc listening <port>`.
import net from 'node:net';
import process from 'node:process';
import { Buffer } from 'node:buffer';

const port = Number(process.argv[2] ?? 5900);

/** 16-byte RFB PIXEL_FORMAT: 32bpp, depth 24, big-endian 0, true-colour, RGB888. */
function pixelFormat() {
  const b = Buffer.alloc(16);
  b.writeUInt8(32, 0); // bits-per-pixel
  b.writeUInt8(24, 1); // depth
  b.writeUInt8(0, 2); // big-endian-flag
  b.writeUInt8(1, 3); // true-colour-flag
  b.writeUInt16BE(255, 4); // red-max
  b.writeUInt16BE(255, 6); // green-max
  b.writeUInt16BE(255, 8); // blue-max
  b.writeUInt8(16, 10); // red-shift
  b.writeUInt8(8, 11); // green-shift
  b.writeUInt8(0, 12); // blue-shift
  // bytes 13..15 padding (already zero)
  return b;
}

function serverInit() {
  const name = Buffer.from('deckhand-e2e', 'utf8');
  const head = Buffer.alloc(8);
  head.writeUInt16BE(1024, 0); // framebuffer-width
  head.writeUInt16BE(768, 2); // framebuffer-height
  // bytes 4..7 hold the name length, written after the pixel format below.
  const head2 = Buffer.alloc(4);
  head2.writeUInt32BE(name.length, 0);
  return Buffer.concat([
    head.subarray(0, 4),
    pixelFormat(),
    head2,
    name,
  ]);
}

const server = net.createServer((socket) => {
  let state = 'version';
  let buf = Buffer.alloc(0);

  socket.write('RFB 003.008\n'); // server ProtocolVersion

  socket.on('data', (chunk) => {
    buf = Buffer.concat([buf, chunk]);
    // Drive the handshake state machine; consume exactly the bytes each step needs.
    for (;;) {
      if (state === 'version' && buf.length >= 12) {
        buf = buf.subarray(12); // client ProtocolVersion
        socket.write(Buffer.from([0x01, 0x01])); // 1 security type: None(1)
        state = 'security';
        continue;
      }
      if (state === 'security' && buf.length >= 1) {
        buf = buf.subarray(1); // client-selected security type
        socket.write(Buffer.from([0, 0, 0, 0])); // SecurityResult: OK
        state = 'init';
        continue;
      }
      if (state === 'init' && buf.length >= 1) {
        buf = buf.subarray(1); // ClientInit shared-flag
        socket.write(serverInit());
        state = 'running';
        continue;
      }
      // 'running': discard client messages (SetPixelFormat/SetEncodings/etc.).
      if (state === 'running') buf = Buffer.alloc(0);
      break;
    }
  });

  socket.on('error', () => undefined); // a client reset is not fatal to the server
});

server.listen(port, '127.0.0.1', () => {
  process.stdout.write(`fake-vnc listening ${port}\n`);
});
