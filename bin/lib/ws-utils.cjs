'use strict';

const crypto = require('node:crypto');
const net = require('node:net');

// RFC 6455 WebSocket GUID (Section 1.3). This EXACT value is concatenated with
// the client's Sec-WebSocket-Key before SHA-1 to derive Sec-WebSocket-Accept.
// A wrong GUID yields a wrong accept value, which lenient clients ignore but
// every real browser strictly rejects ("Incorrect Sec-WebSocket-Accept") —
// silently breaking all browser WebSocket UIs. Verified against the RFC test
// vector in test/ws-utils.test.cjs.
const WS_MAGIC = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';

/**
 * Compute the Sec-WebSocket-Accept value per RFC 6455.
 * @param {string} wsKey - Client's Sec-WebSocket-Key
 * @returns {string} Base64-encoded SHA-1 hash
 */
function computeAcceptKey(wsKey) {
  return crypto.createHash('sha1').update(wsKey + WS_MAGIC).digest('base64');
}

/**
 * Parse a WebSocket frame from a buffer per RFC 6455 Section 5.2.
 * Handles all three payload length modes (<=125, 126=2-byte, 127=8-byte).
 * Client-to-server frames MUST be masked.
 * @param {Buffer} buffer
 * @returns {{ fin: boolean, opcode: number, payload: Buffer, totalLength: number }|null}
 */
function parseFrame(buffer) {
  if (buffer.length < 2) return null;

  const firstByte = buffer[0];
  const secondByte = buffer[1];

  const fin = !!(firstByte & 0x80);
  const opcode = firstByte & 0x0F;
  const masked = !!(secondByte & 0x80);
  let payloadLength = secondByte & 0x7F;
  let offset = 2;

  if (payloadLength === 126) {
    if (buffer.length < 4) return null;
    payloadLength = buffer.readUInt16BE(2);
    offset = 4;
  } else if (payloadLength === 127) {
    if (buffer.length < 10) return null;
    // Read as BigUInt64BE, convert to number (safe for practical payload sizes)
    const high = buffer.readUInt32BE(2);
    const low = buffer.readUInt32BE(6);
    payloadLength = high * 0x100000000 + low;
    offset = 10;
  }

  if (payloadLength > 10 * 1024 * 1024) return null;

  const maskSize = masked ? 4 : 0;
  const totalLength = offset + maskSize + payloadLength;
  if (buffer.length < totalLength) return null;

  let payload;
  if (masked) {
    const maskKey = buffer.slice(offset, offset + 4);
    payload = Buffer.alloc(payloadLength);
    for (let i = 0; i < payloadLength; i++) {
      payload[i] = buffer[offset + 4 + i] ^ maskKey[i % 4];
    }
  } else {
    payload = buffer.slice(offset, offset + payloadLength);
  }

  return { fin, opcode, payload, totalLength };
}

/**
 * Build a WebSocket frame for server-to-client transmission.
 * Server frames MUST NOT be masked per RFC 6455.
 * Handles all three payload length modes.
 * @param {string|Buffer} data - Data to send
 * @param {number} opcode - Frame opcode (default 0x01 for text)
 * @returns {Buffer}
 */
function buildFrame(data, opcode = 0x01) {
  const payload = typeof data === 'string' ? Buffer.from(data, 'utf8') : data;
  const len = payload.length;

  let header;
  if (len <= 125) {
    header = Buffer.alloc(2);
    header[0] = 0x80 | opcode; // FIN + opcode
    header[1] = len;
  } else if (len <= 0xFFFF) {
    header = Buffer.alloc(4);
    header[0] = 0x80 | opcode;
    header[1] = 126;
    header.writeUInt16BE(len, 2);
  } else {
    header = Buffer.alloc(10);
    header[0] = 0x80 | opcode;
    header[1] = 127;
    // Write as two 32-bit values for 64-bit length
    header.writeUInt32BE(Math.floor(len / 0x100000000), 2);
    header.writeUInt32BE(len % 0x100000000, 6);
  }

  return Buffer.concat([header, payload]);
}

/**
 * Find an available port by attempting to bind.
 * Handles EADDRINUSE by trying the next port. No pre-check race condition.
 * @param {number} startPort
 * @param {number} maxAttempts
 * @returns {Promise<number>}
 */
function findAvailablePort(startPort, maxAttempts = 10) {
  return new Promise((resolve, reject) => {
    let attempt = 0;

    function tryPort(port) {
      if (attempt >= maxAttempts) {
        reject(new Error(`No available port found after ${maxAttempts} attempts starting from ${startPort}`));
        return;
      }
      attempt++;

      const tester = net.createServer();
      tester.once('error', (err) => {
        if (err.code === 'EADDRINUSE') {
          tryPort(port + 1);
        } else {
          reject(err);
        }
      });
      tester.once('listening', () => {
        tester.close(() => resolve(port));
      });
      tester.listen(port);
    }

    tryPort(startPort);
  });
}

module.exports = { computeAcceptKey, parseFrame, buildFrame, findAvailablePort, WS_MAGIC };
