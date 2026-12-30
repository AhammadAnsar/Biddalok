/**
 * Pure-Node ZKTeco TCP Binary Protocol Adapter (Port 4370)
 * Verified against physical ZKTeco K50-A (JZ4725_TFT, Ver 6.60 May 25 2018).
 *
 * SAFETY INVARIANTS:
 * - Hard-blocks destructive clear commands (CMD_CLEAR_DATA, CMD_CLEAR_ATTLOG, CMD_CLEAR_ADMIN).
 * - Hard-blocks biometric template extraction (FCT_FINGERTMP / opcode 88).
 * - Never auto-clears device attendance logs.
 */
'use strict';

const net = require('net');

const USHRT_MAX = 65535;
const TCP_MAGIC_1 = 0x5050;
const TCP_MAGIC_2 = 0x7d82;

const CMD = Object.freeze({
  CONNECT: 1000,
  EXIT: 1001,
  ENABLEDEVICE: 1002,
  DISABLEDEVICE: 1003,
  ACK_OK: 2000,
  ACK_ERROR: 2001,
  ACK_DATA: 2002,
  ACK_RETRY: 2003,
  ACK_REPEAT: 2004,
  ACK_UNAUTH: 2005,
  PREPARE_DATA: 1500,
  DATA: 1501,
  FREE_DATA: 1502,
  PREPARE_BUFFER: 1503,
  READ_BUFFER: 1504,
  DB_RRQ: 7,
  USER_WRQ: 8,
  USERTEMP_RRQ: 9,
  OPTIONS_RRQ: 11,
  ATTLOG_RRQ: 13,
  CLEAR_DATA: 14,
  CLEAR_ATTLOG: 15,
  DELETE_USER: 18,
  CLEAR_ADMIN: 20,
  GET_FREE_SIZES: 50,
  STARTVERIFY: 60,
  STARTENROLL: 61,
  CANCELCAPTURE: 62,
  GET_USER_TEMPLATE_FORBIDDEN: 88,
  GET_TIME: 201,
  SET_TIME: 202,
  REG_EVENT: 500,
  REFRESHDATA: 1013,
  GET_VERSION: 1100,
  AUTH: 1102,
});

const FCT = Object.freeze({
  ATTLOG: 1,
  FINGERTMP: 2,
  USER: 5,
});

const EF = Object.freeze({
  ATTLOG: 1,
  FINGER: 1 << 1,
  ENROLLUSER: 1 << 2,
  ENROLLFINGER: 1 << 3,
});

const FORBIDDEN_COMMANDS = new Set([
  CMD.CLEAR_DATA,
  CMD.CLEAR_ATTLOG,
  CMD.CLEAR_ADMIN,
  CMD.GET_USER_TEMPLATE_FORBIDDEN,
]);

function createChecksum(buf) {
  let chksum = 0;
  let i = 0;
  const len = buf.length;
  while (i + 1 < len) {
    chksum += buf.readUInt16LE(i);
    if (chksum > USHRT_MAX) chksum -= USHRT_MAX;
    i += 2;
  }
  if (i < len) {
    chksum += buf[i];
    if (chksum > USHRT_MAX) chksum -= USHRT_MAX;
  }
  return (~chksum) & 0xffff;
}

function createZkPacket(command, data, sessionId, replyId) {
  const payload = Buffer.isBuffer(data) ? data : Buffer.from(data || '');
  const zkBuf = Buffer.alloc(8 + payload.length);
  zkBuf.writeUInt16LE(command, 0);
  zkBuf.writeUInt16LE(0, 2);
  zkBuf.writeUInt16LE(sessionId & 0xffff, 4);
  zkBuf.writeUInt16LE(replyId & 0xffff, 6);
  if (payload.length > 0) payload.copy(zkBuf, 8);
  const checksum = createChecksum(zkBuf);
  zkBuf.writeUInt16LE(checksum, 2);

  const tcpBuf = Buffer.alloc(8 + zkBuf.length);
  tcpBuf.writeUInt16LE(TCP_MAGIC_1, 0);
  tcpBuf.writeUInt16LE(TCP_MAGIC_2, 2);
  tcpBuf.writeUInt32LE(zkBuf.length, 4);
  zkBuf.copy(tcpBuf, 8);
  return tcpBuf;
}

function makeCommKey(key, sessionId, ticks = 50) {
  const kInt = Number(key) || 0;
  let k = 0;
  for (let i = 0; i < 32; i++) {
    if (kInt & (1 << i)) {
      k = ((k << 1) | 1) >>> 0;
    } else {
      k = (k << 1) >>> 0;
    }
  }
  k = (k + (sessionId >>> 0)) >>> 0;
  const buf = Buffer.alloc(4);
  buf.writeUInt32LE(k, 0);
  const xorKey = Buffer.from('ZKSO', 'ascii');
  for (let i = 0; i < 4; i++) {
    buf[i] = buf[i] ^ xorKey[i];
  }
  const h0 = buf.readUInt16LE(0);
  const h1 = buf.readUInt16LE(2);
  buf.writeUInt16LE(h1, 0);
  buf.writeUInt16LE(h0, 2);
  const B = ticks & 0xff;
  return Buffer.from([buf[0] ^ B, buf[1] ^ B, B, buf[3] ^ B]);
}

function decodeTime32(t) {
  let v = t >>> 0;
  const second = v % 60; v = Math.floor(v / 60);
  const minute = v % 60; v = Math.floor(v / 60);
  const hour = v % 24; v = Math.floor(v / 24);
  const day = (v % 31) + 1; v = Math.floor(v / 31);
  const month = (v % 12) + 1; v = Math.floor(v / 12);
  const year = v + 2000;
  return formatLocalIso(year, month, day, hour, minute, second);
}

function encodeTime32(date) {
  const d = date instanceof Date ? date : new Date(date);
  return (
    ((d.getFullYear() % 100) * 12 * 31 + ((d.getMonth() + 1) - 1) * 31 + (d.getDate() - 1)) * (24 * 60 * 60) +
    (d.getHours() * 60 + d.getMinutes()) * 60 +
    d.getSeconds()
  ) >>> 0;
}

function decodeTimeHex6(buf) {
  const year = buf[0] + 2000;
  const month = buf[1];
  const day = buf[2];
  const hour = buf[3];
  const minute = buf[4];
  const second = buf[5];
  return formatLocalIso(year, month, day, hour, minute, second);
}

function formatLocalIso(year, month, day, hour, minute, second) {
  const pad = (n) => String(n).padStart(2, '0');
  return `${year}-${pad(month)}-${pad(day)}T${pad(hour)}:${pad(minute)}:${pad(second)}`;
}

function parseNullTermAscii(buf) {
  const idx = buf.indexOf(0);
  const slice = idx >= 0 ? buf.subarray(0, idx) : buf;
  return slice.toString('utf8').trim();
}

class ZKTecoTcpAdapter {
  constructor(config) {
    this.host = String(config.host || '').trim();
    this.port = Number(config.port) || 4370;
    this.commKey = Number(config.commKey) || 0;
    this.timeoutMs = Number(config.timeoutMs) || 8000;
    this.socket = null;
    this.sessionId = 0;
    this.replyId = USHRT_MAX - 1;
    this.connected = false;
    this.userPacketSize = 72;
    this._rxBuf = Buffer.alloc(0);
    this._frameQueue = [];
    this._frameWaiters = [];
    this._liveHandler = null;
    this._onCloseHandler = null;
  }

  _enqueueFrame(frame) {
    if (this._liveHandler && frame.command === CMD.REG_EVENT) {
      // Acknowledge real-time event immediately on the wire
      try {
        this._sendAckOk();
      } catch {}
      this._liveHandler(frame);
      return;
    }
    if (this._frameWaiters.length > 0) {
      const waiter = this._frameWaiters.shift();
      clearTimeout(waiter.timer);
      waiter.resolve(frame);
    } else {
      this._frameQueue.push(frame);
    }
  }

  _processRxBuffer() {
    while (this._rxBuf.length >= 8) {
      const magic1 = this._rxBuf.readUInt16LE(0);
      const magic2 = this._rxBuf.readUInt16LE(2);
      if (magic1 !== TCP_MAGIC_1 || magic2 !== TCP_MAGIC_2) {
        // Resync to next magic marker
        const nextIdx = this._rxBuf.indexOf(Buffer.from([0x50, 0x50, 0x82, 0x7d]), 1);
        if (nextIdx === -1) {
          this._rxBuf = Buffer.alloc(0);
          return;
        }
        this._rxBuf = this._rxBuf.subarray(nextIdx);
        continue;
      }
      const zkLen = this._rxBuf.readUInt32LE(4);
      if (this._rxBuf.length < 8 + zkLen) {
        return; // Wait for more TCP bytes
      }
      const zkFrame = this._rxBuf.subarray(8, 8 + zkLen);
      this._rxBuf = this._rxBuf.subarray(8 + zkLen);

      if (zkFrame.length < 8) continue;
      const command = zkFrame.readUInt16LE(0);
      const checksum = zkFrame.readUInt16LE(2);
      const sessionId = zkFrame.readUInt16LE(4);
      const replyId = zkFrame.readUInt16LE(6);
      const data = Buffer.from(zkFrame.subarray(8));
      this._enqueueFrame({ command, checksum, sessionId, replyId, data, rawLen: zkLen });
    }
  }

  _waitForFrame(timeoutMs = this.timeoutMs) {
    if (this._frameQueue.length > 0) {
      return Promise.resolve(this._frameQueue.shift());
    }
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        const idx = this._frameWaiters.findIndex((w) => w.resolve === resolve);
        if (idx >= 0) this._frameWaiters.splice(idx, 1);
        reject(new Error(`ZKTeco TCP timeout after ${timeoutMs}ms (${this.host}:${this.port})`));
      }, timeoutMs);
      this._frameWaiters.push({ resolve, reject, timer });
    });
  }

  _rejectAllWaiters(err) {
    while (this._frameWaiters.length > 0) {
      const w = this._frameWaiters.shift();
      clearTimeout(w.timer);
      w.reject(err);
    }
  }

  _sendAckOk() {
    if (!this.socket || this.socket.destroyed) return;
    const pkt = createZkPacket(CMD.ACK_OK, Buffer.alloc(0), this.sessionId, USHRT_MAX - 1);
    this.socket.write(pkt);
  }

  async _sendCommand(command, data = Buffer.alloc(0), timeoutMs = this.timeoutMs) {
    if (FORBIDDEN_COMMANDS.has(command)) {
      throw new Error(`Security Guard: Forbidden ZKTeco opcode ${command} blocked.`);
    }
    if (command === CMD.DB_RRQ && Buffer.isBuffer(data) && data.length >= 1 && data[0] === FCT.FINGERTMP) {
      throw new Error('Security Guard: Biometric template extraction is forbidden.');
    }
    if (command === CMD.PREPARE_BUFFER && Buffer.isBuffer(data) && data.length >= 4 && data[3] === FCT.FINGERTMP) {
      throw new Error('Security Guard: Biometric template buffer read is forbidden.');
    }
    if (!this.socket || this.socket.destroyed) {
      throw new Error('ZKTeco TCP socket is not connected.');
    }

    this.replyId = (this.replyId + 1) % USHRT_MAX;
    const pkt = createZkPacket(command, data, this.sessionId, this.replyId);
    this.socket.write(pkt);
    const frame = await this._waitForFrame(timeoutMs);
    this.replyId = frame.replyId;
    const status = frame.command === CMD.ACK_OK || frame.command === CMD.ACK_DATA || frame.command === CMD.PREPARE_DATA;
    return { status, code: frame.command, sessionId: frame.sessionId, data: frame.data };
  }

  async connect() {
    if (!this.host) throw new Error('Device IP/host is required.');
    const t0 = Date.now();
    await new Promise((resolve, reject) => {
      const sock = new net.Socket();
      let settled = false;
      const timer = setTimeout(() => {
        if (!settled) {
          settled = true;
          sock.destroy();
          reject(new Error(`Connection timed out (${this.host}:${this.port})`));
        }
      }, this.timeoutMs);

      sock.connect(this.port, this.host, () => {
        if (!settled) {
          settled = true;
          clearTimeout(timer);
          this.socket = sock;
          resolve();
        }
      });

      sock.on('error', (err) => {
        if (!settled) {
          settled = true;
          clearTimeout(timer);
          reject(err);
        } else {
          this.connected = false;
          this._rejectAllWaiters(err);
          if (this._onCloseHandler) this._onCloseHandler(err);
        }
      });

      sock.on('data', (chunk) => {
        this._rxBuf = Buffer.concat([this._rxBuf, chunk]);
        this._processRxBuffer();
      });

      sock.on('close', () => {
        const wasConnected = this.connected;
        this.connected = false;
        this._rejectAllWaiters(new Error('ZKTeco TCP connection closed.'));
        if (wasConnected && this._onCloseHandler) {
          this._onCloseHandler(null);
        }
      });
    });

    this.sessionId = 0;
    this.replyId = USHRT_MAX - 1;
    let res = await this._sendCommand(CMD.CONNECT);
    this.sessionId = res.sessionId;

    if (res.code === CMD.ACK_UNAUTH) {
      const authPayload = makeCommKey(this.commKey, this.sessionId);
      res = await this._sendCommand(CMD.AUTH, authPayload);
    }

    if (!res.status) {
      await this.disconnect().catch(() => {});
      if (res.code === CMD.ACK_UNAUTH) {
        throw new Error('Authentication failed: Invalid Communication Key (Comm Key).');
      }
      throw new Error(`Device rejected connection (code ${res.code}).`);
    }

    this.connected = true;
    return { connectMs: Date.now() - t0 };
  }

  async disconnect() {
    this._liveHandler = null;
    this._onCloseHandler = null;
    if (this.socket && !this.socket.destroyed) {
      try {
        if (this.connected) {
          await this._sendCommand(CMD.EXIT, Buffer.alloc(0), 2000).catch(() => {});
        }
      } finally {
        this.connected = false;
        this.socket.destroy();
        this.socket = null;
      }
    }
    this.connected = false;
  }

  async _getOption(key) {
    const res = await this._sendCommand(CMD.OPTIONS_RRQ, Buffer.from(`${key}\x00`, 'ascii'));
    if (!res.status) return '';
    const str = parseNullTermAscii(res.data);
    const eq = str.indexOf('=');
    return eq >= 0 ? str.slice(eq + 1).trim() : str;
  }

  async readSizes() {
    const res = await this._sendCommand(CMD.GET_FREE_SIZES);
    if (!res.status || res.data.length < 40) {
      throw new Error('Failed to read device storage sizes.');
    }
    // pyzk layout: 20 x int32LE
    const vals = [];
    for (let i = 0; i + 4 <= res.data.length; i += 4) {
      vals.push(res.data.readInt32LE(i));
    }
    return {
      users: vals[4] || 0,
      fingers: vals[6] || 0,
      records: vals[8] || 0,
      usersCap: vals[15] || 0,
      fingersCap: vals[14] || 0,
      recordsCap: vals[16] || 0,
    };
  }

  async getTime() {
    const res = await this._sendCommand(CMD.GET_TIME);
    if (!res.status || res.data.length < 4) {
      throw new Error('Failed to read device clock.');
    }
    const raw = res.data.readUInt32LE(0);
    return decodeTime32(raw);
  }

  async setTime(date = new Date()) {
    const buf = Buffer.alloc(4);
    buf.writeUInt32LE(encodeTime32(date), 0);
    const res = await this._sendCommand(CMD.SET_TIME, buf);
    if (!res.status) {
      throw new Error('Device rejected clock synchronization.');
    }
    return this.getTime();
  }

  async getDeviceInfo() {
    const verRes = await this._sendCommand(CMD.GET_VERSION);
    const firmware = verRes.status ? parseNullTermAscii(verRes.data) : '';
    const model = await this._getOption('~DeviceName').catch(() => '');
    const serialNumber = await this._getOption('~SerialNumber').catch(() => '');
    const platform = await this._getOption('~Platform').catch(() => '');
    const macAddress = await this._getOption('MAC').catch(() => '');
    const sizes = await this.readSizes();
    const deviceTimeIso = await this.getTime();
    const deviceMs = new Date(deviceTimeIso).getTime();
    const clockOffsetSec = Number.isFinite(deviceMs)
      ? Math.round(((deviceMs - Date.now()) / 1000) * 10) / 10
      : 0;

    return {
      model: model || 'ZKTeco Terminal',
      firmware,
      serialNumber,
      platform,
      macAddress,
      deviceTimeIso,
      clockOffsetSec,
      totalUsersOnDevice: sizes.users,
      totalFingersOnDevice: sizes.fingers,
      totalLogsOnDevice: sizes.records,
      usersCap: sizes.usersCap,
      fingersCap: sizes.fingersCap,
      recordsCap: sizes.recordsCap,
      userPacketSize: this.userPacketSize,
    };
  }

  async _receiveChunk(expectedSize) {
    const chunks = [];
    let received = 0;
    while (received < expectedSize) {
      const frame = await this._waitForFrame(Math.max(this.timeoutMs, 15000));
      if (frame.command === CMD.DATA) {
        chunks.push(frame.data);
        received += frame.data.length;
      } else if (frame.command === CMD.ACK_OK) {
        break;
      } else if (frame.command === CMD.PREPARE_DATA) {
        // Ignore nested prepare header if sent
      } else {
        break;
      }
    }
    // Consume trailing ACK_OK if data finished cleanly
    if (received >= expectedSize && this._frameQueue.length > 0 && this._frameQueue[0].command === CMD.ACK_OK) {
      this._frameQueue.shift();
    }
    return Buffer.concat(chunks).subarray(0, expectedSize);
  }

  async _readWithBuffer(command, fct = 0, ext = 0) {
    if (fct === FCT.FINGERTMP) {
      throw new Error('Security Guard: Reading biometric templates is strictly forbidden.');
    }
    const req = Buffer.alloc(11);
    req.writeInt8(1, 0);
    req.writeInt16LE(command, 1);
    req.writeInt32LE(fct, 3);
    req.writeInt32LE(ext, 7);

    const res = await this._sendCommand(CMD.PREPARE_BUFFER, req, 15000);
    if (!res.status) {
      throw new Error(`Device rejected buffer read (cmd=${command}, fct=${fct}, code=${res.code})`);
    }
    if (res.code === CMD.ACK_DATA) {
      return res.data;
    }
    if (res.data.length < 5) {
      return Buffer.alloc(0);
    }
    const totalSize = res.data.readUInt32LE(1);
    if (totalSize === 0) {
      await this._sendCommand(CMD.FREE_DATA).catch(() => {});
      return Buffer.alloc(0);
    }

    const MAX_CHUNK = 0xffc0; // 65472 bytes
    const parts = [];
    let start = 0;
    while (start < totalSize) {
      const chunkLen = Math.min(MAX_CHUNK, totalSize - start);
      const readReq = Buffer.alloc(8);
      readReq.writeUInt32LE(start, 0);
      readReq.writeUInt32LE(chunkLen, 4);
      const rRes = await this._sendCommand(CMD.READ_BUFFER, readReq, 20000);
      if (rRes.code === CMD.ACK_DATA) {
        parts.push(rRes.data);
      } else if (rRes.code === CMD.PREPARE_DATA) {
        const chunkData = await this._receiveChunk(chunkLen);
        parts.push(chunkData);
        // Drain trailing ACK_OK if pending
        try {
          if (this._frameQueue.length === 0) {
            const ack = await this._waitForFrame(2000);
            if (ack.command !== CMD.ACK_OK) this._frameQueue.unshift(ack);
          } else if (this._frameQueue[0].command === CMD.ACK_OK) {
            this._frameQueue.shift();
          }
        } catch {}
      } else {
        throw new Error(`Unexpected buffer chunk response code ${rRes.code}`);
      }
      start += chunkLen;
    }
    await this._sendCommand(CMD.FREE_DATA).catch(() => {});
    return Buffer.concat(parts).subarray(0, totalSize);
  }

  async getUsers() {
    const sizes = await this.readSizes();
    if (sizes.users === 0) return [];
    const raw = await this._readWithBuffer(CMD.USERTEMP_RRQ, FCT.USER);
    if (raw.length < 4) return [];
    const payload = raw.subarray(4);
    const detectedPacketSize = Math.floor(payload.length / sizes.users);
    if (detectedPacketSize === 28 || detectedPacketSize === 72) {
      this.userPacketSize = detectedPacketSize;
    }
    const users = [];
    let offset = 0;
    if (this.userPacketSize === 28) {
      while (offset + 28 <= payload.length) {
        const rec = payload.subarray(offset, offset + 28);
        offset += 28;
        const uid = rec.readUInt16LE(0);
        const privilege = rec.readUInt8(2);
        const name = parseNullTermAscii(rec.subarray(8, 16));
        const card = rec.readUInt32LE(16);
        const userId = String(rec.readUInt32LE(24));
        users.push({ uid, userId, name, privilege, isAdmin: privilege !== 0, card });
      }
    } else {
      while (offset + 72 <= payload.length) {
        const rec = payload.subarray(offset, offset + 72);
        offset += 72;
        const uid = rec.readUInt16LE(0);
        const privilege = rec.readUInt8(2);
        const name = parseNullTermAscii(rec.subarray(11, 35));
        const card = rec.readUInt32LE(35);
        const userId = parseNullTermAscii(rec.subarray(48, 72)) || String(uid);
        users.push({ uid, userId, name, privilege, isAdmin: privilege !== 0, card });
      }
    }
    return users;
  }

  async upsertUser({ uid, userId, name, privilege = 0, card = 0, password = '', groupId = '' }) {
    const safeUid = Number(uid);
    const safeUserId = String(userId || safeUid).trim();
    const safeName = String(name || '').slice(0, 23);
    const safePriv = privilege === 14 ? 14 : 0;

    let buf;
    if (this.userPacketSize === 28) {
      buf = Buffer.alloc(28);
      buf.writeUInt16LE(safeUid, 0);
      buf.writeUInt8(safePriv, 2);
      Buffer.from(String(password), 'ascii').copy(buf, 3, 0, 5);
      Buffer.from(safeName, 'ascii').copy(buf, 8, 0, 8);
      buf.writeUInt32LE(Number(card) || 0, 16);
      buf.writeUInt8(Number(groupId) || 0, 21);
      buf.writeUInt32LE(Number(safeUserId) || safeUid, 24);
    } else {
      buf = Buffer.alloc(72);
      buf.writeUInt16LE(safeUid, 0);
      buf.writeUInt8(safePriv, 2);
      Buffer.from(String(password), 'ascii').copy(buf, 3, 0, 8);
      Buffer.from(safeName, 'utf8').copy(buf, 11, 0, 24);
      buf.writeUInt32LE(Number(card) || 0, 35);
      Buffer.from(String(groupId), 'ascii').copy(buf, 40, 0, 7);
      Buffer.from(safeUserId, 'ascii').copy(buf, 48, 0, 24);
    }

    const res = await this._sendCommand(CMD.USER_WRQ, buf);
    if (!res.status) {
      throw new Error(`Device rejected user upload for ID ${safeUserId} (code ${res.code}).`);
    }
    await this._sendCommand(CMD.REFRESHDATA).catch(() => {});
    return true;
  }

  async deleteUser(uid) {
    const safeUid = Number(uid);
    if (!Number.isInteger(safeUid) || safeUid <= 0) {
      throw new Error('Invalid device UID for deletion.');
    }
    const buf = Buffer.alloc(2);
    buf.writeInt16LE(safeUid, 0);
    const res = await this._sendCommand(CMD.DELETE_USER, buf);
    if (!res.status) {
      throw new Error(`Device rejected user delete for UID ${safeUid} (code ${res.code}).`);
    }
    await this._sendCommand(CMD.REFRESHDATA).catch(() => {});
    return true;
  }

  async probeAndEnrollFinger({ uid, userId, fingerIdx = 0, timeoutMs = 45000 }) {
    const sizesBefore = await this.readSizes();
    await this._sendCommand(CMD.CANCELCAPTURE).catch(() => {});
    const regBuf = Buffer.alloc(4);
    regBuf.writeUInt32LE(EF.ENROLLFINGER | EF.FINGER, 0);
    await this._sendCommand(CMD.REG_EVENT, regBuf).catch(() => {});

    const payload = Buffer.alloc(26);
    Buffer.from(String(userId), 'ascii').copy(payload, 0, 0, 24);
    payload.writeInt8(Number(fingerIdx) || 0, 24);
    payload.writeInt8(1, 25);

    const startRes = await this._sendCommand(CMD.STARTENROLL, payload);
    if (!startRes.status) {
      await this._cleanupEnroll();
      return {
        supported: false,
        enrolled: false,
        guidedOnDevice: true,
        fingersBefore: sizesBefore.fingers,
        fingersAfter: sizesBefore.fingers,
        message: 'Remote fingerprint enrollment is not supported by this terminal firmware. Please enroll on the terminal menu.',
        messageBn: 'এই ডিভাইস ফার্মওয়্যারে রিমোট ফিঙ্গারপ্রিন্ট এনরোলমেন্ট সমর্থিত নয়। অনুগ্রহ করে ডিভাইস মেনু থেকে ফিঙ্গারপ্রিন্ট যুক্ত করুন।',
      };
    }

    // Listen for enrollment events (if firmware rejects immediately with res=6 like K50-A Ver 6.60, report honestly)
    const deadline = Date.now() + timeoutMs;
    let attemptsLeft = 3;
    let enrolled = false;
    let statusCode = null;
    try {
      while (Date.now() < deadline && attemptsLeft > 0) {
        const frame = await this._waitForFrame(Math.min(15000, Math.max(1000, deadline - Date.now())));
        this._sendAckOk();
        if (frame.command !== CMD.REG_EVENT) continue;
        if (frame.data.length >= 2) {
          const resCode = frame.data.readUInt16LE(0);
          statusCode = resCode;
          if (resCode === 6) {
            await this._cleanupEnroll();
            return {
              supported: false,
              enrolled: false,
              guidedOnDevice: true,
              fingersBefore: sizesBefore.fingers,
              fingersAfter: sizesBefore.fingers,
              statusCode: 6,
              message: 'Firmware rejected remote enrollment (status 6). User is already uploaded — enroll the finger directly on the terminal menu.',
              messageBn: 'ডিভাইস ফার্মওয়্যার রিমোট এনরোলমেন্ট সমর্থন করে না (স্ট্যাটাস ৬)। ব্যবহারকারী ইতোমধ্যে আপলোড হয়েছে — ডিভাইস মেনু থেকে ফিঙ্গারপ্রিন্ট এনরোল করুন।',
            };
          }
          if (resCode === 4 || resCode === 5) {
            break;
          }
          if (resCode === 0x64) {
            attemptsLeft -= 1;
          } else if (resCode === 0) {
            enrolled = true;
            break;
          }
        }
      }
      if (!enrolled && attemptsLeft === 0) {
        const finalFrame = await this._waitForFrame(8000);
        this._sendAckOk();
        if (finalFrame.data.length >= 2 && finalFrame.data.readUInt16LE(0) === 0) {
          enrolled = true;
        }
      }
    } catch {
      // Timeout waiting for finger
    }

    await this._cleanupEnroll();
    const sizesAfter = await this.readSizes();
    const finalEnrolled = enrolled || sizesAfter.fingers > sizesBefore.fingers;
    return {
      supported: true,
      enrolled: finalEnrolled,
      guidedOnDevice: !finalEnrolled,
      fingersBefore: sizesBefore.fingers,
      fingersAfter: sizesAfter.fingers,
      statusCode,
      message: finalEnrolled
        ? 'Fingerprint enrolled and verified on device.'
        : 'Enrollment did not complete within timeout. You may retry or enroll directly on the terminal.',
      messageBn: finalEnrolled
        ? 'ডিভাইসে ফিঙ্গারপ্রিন্ট সফলভাবে এনরোল ও যাচাই হয়েছে।'
        : 'নির্ধারিত সময়ে ফিঙ্গারপ্রিন্ট এনরোল সম্পন্ন হয়নি। পুনরায় চেষ্টা করুন অথবা ডিভাইস মেনু থেকে যুক্ত করুন।',
    };
  }

  async _cleanupEnroll() {
    const zero = Buffer.alloc(4);
    await this._sendCommand(CMD.REG_EVENT, zero).catch(() => {});
    await this._sendCommand(CMD.CANCELCAPTURE).catch(() => {});
    await this._sendCommand(CMD.STARTVERIFY).catch(() => {});
  }

  async getAttendanceLogs() {
    const sizes = await this.readSizes();
    if (sizes.records === 0) return [];
    const raw = await this._readWithBuffer(CMD.ATTLOG_RRQ, 0);
    if (raw.length < 4) return [];
    const payload = raw.subarray(4);
    const logs = [];
    const recSize = sizes.records > 0 ? Math.floor(payload.length / sizes.records) : 40;

    let offset = 0;
    if (recSize >= 40) {
      while (offset + 40 <= payload.length) {
        const rec = payload.subarray(offset, offset + 40);
        offset += 40;
        const uid = rec.readUInt16LE(0);
        const userId = parseNullTermAscii(rec.subarray(2, 26)) || String(uid);
        const verifyMode = rec.readUInt8(26);
        const tsRaw = rec.readUInt32LE(27);
        const punchState = rec.readUInt8(31);
        const punchedAt = decodeTime32(tsRaw);
        logs.push({ uid, userId, punchedAt, verifyMode, punchState });
      }
    } else if (recSize >= 16) {
      while (offset + 16 <= payload.length) {
        const rec = payload.subarray(offset, offset + 16);
        offset += 16;
        const userId = String(rec.readUInt32LE(0));
        const tsRaw = rec.readUInt32LE(4);
        const verifyMode = rec.readUInt8(8);
        const punchState = rec.readUInt8(9);
        logs.push({ uid: Number(userId) || 0, userId, punchedAt: decodeTime32(tsRaw), verifyMode, punchState });
      }
    } else {
      while (offset + 8 <= payload.length) {
        const rec = payload.subarray(offset, offset + 8);
        offset += 8;
        const uid = rec.readUInt16LE(0);
        const verifyMode = rec.readUInt8(2);
        const tsRaw = rec.readUInt32LE(4);
        logs.push({ uid, userId: String(uid), punchedAt: decodeTime32(tsRaw), verifyMode, punchState: 0 });
      }
    }
    return logs;
  }

  async startLiveCapture(onEvent, onClose) {
    this._onCloseHandler = onClose || null;
    this._liveHandler = (frame) => {
      const hostReceivedAt = new Date().toISOString();
      let data = frame.data;
      while (data.length >= 12) {
        let userId;
        let verifyMode;
        let punchState;
        let timeHex;
        if (data.length === 12) {
          userId = String(data.readUInt32LE(0));
          verifyMode = data.readUInt8(4);
          punchState = data.readUInt8(5);
          timeHex = data.subarray(6, 12);
          data = data.subarray(12);
        } else if (data.length === 32) {
          userId = parseNullTermAscii(data.subarray(0, 24));
          verifyMode = data.readUInt8(24);
          punchState = data.readUInt8(25);
          timeHex = data.subarray(26, 32);
          data = data.subarray(32);
        } else if (data.length === 36) {
          userId = parseNullTermAscii(data.subarray(0, 24));
          verifyMode = data.readUInt8(24);
          punchState = data.readUInt8(25);
          timeHex = data.subarray(26, 32);
          data = data.subarray(36);
        } else if (data.length >= 52) {
          userId = parseNullTermAscii(data.subarray(0, 24));
          verifyMode = data.readUInt8(24);
          punchState = data.readUInt8(25);
          timeHex = data.subarray(26, 32);
          data = data.subarray(52);
        } else {
          break;
        }
        const punchedAt = decodeTimeHex6(timeHex);
        if (onEvent) {
          onEvent({ userId, verifyMode, punchState, punchedAt, hostReceivedAt });
        }
      }
    };

    const regBuf = Buffer.alloc(4);
    regBuf.writeUInt32LE(EF.ATTLOG, 0);
    const res = await this._sendCommand(CMD.REG_EVENT, regBuf);
    if (!res.status) {
      this._liveHandler = null;
      throw new Error(`Device rejected live event subscription (code ${res.code}).`);
    }
    return true;
  }
}

module.exports = {
  ZKTecoTcpAdapter,
  CMD,
  FCT,
  EF,
  FORBIDDEN_COMMANDS,
  createChecksum,
  makeCommKey,
  decodeTime32,
  encodeTime32,
  decodeTimeHex6,
};
