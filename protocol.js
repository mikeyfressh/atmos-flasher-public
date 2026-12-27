// ATMOS Mission 3 Bluetooth firmware protocol (clean reimplementation from notes).
// Packet: 68 bytes = u16 LE opcode, u8 index, u8 length, 64 data bytes.

export const SERVICE_UUID = '1cd80001-a11f-b999-ff4d-5ae5bd486fd0';
export const WRITE_UUID = '1cd80002-a11f-b999-ff4d-5ae5bd486fd0';
export const NOTIFY_UUID = '1cd80003-a11f-b999-ff4d-5ae5bd486fd0';

export const OP = {
  SYNC_START: 1010,
  SYNC_END: 1020,
  ACCESS_DATA: 1207,
  BOOT_FILE: 1400,
  SET_FILE_REQ: 1401,
  SET_FILE_RESP: 1402,
  RESET: 9000,
};

export const OP_NAME = {
  1010: 'SyncStart', 1020: 'SyncEnd', 1207: 'AccessDataBlock', 1400: 'BootFile',
  1401: 'SetFileRequest', 1402: 'SetFileResponse', 9000: 'ResetDevice',
};

export const PACKET_SIZE = 68;
export const BLOCK_SIZE = 4096;
export const CHUNK = 64;
export const OFFICIAL_SIZE = 3284992;
export const M3_MAGIC = 0x55aa0400;

export function makePacket(opcode, index, length, data) {
  const p = new Uint8Array(PACKET_SIZE);
  p[0] = opcode & 0xff;
  p[1] = (opcode >> 8) & 0xff;
  p[2] = index & 0xff;
  p[3] = length & 0xff;
  if (data) p.set(data.subarray(0, Math.min(64, data.length)), 4);
  return p;
}

function putU32(p, off, v) {
  p[off] = v & 0xff;
  p[off + 1] = (v >>> 8) & 0xff;
  p[off + 2] = (v >>> 16) & 0xff;
  p[off + 3] = (v >>> 24) & 0xff;
}

export const syncStart = () => makePacket(OP.SYNC_START, 0, 0);
export const bootFile = () => makePacket(OP.BOOT_FILE, 0, 0);
export const resetDevice = () => makePacket(OP.RESET, 0, 0);
export function syncEnd(success) {
  const p = makePacket(OP.SYNC_END, 0, 8);
  putU32(p, 4, 0); // type 0 = OTA
  putU32(p, 8, success ? 1 : 0);
  return p;
}

export function byteSum(bytes) {
  let s = 0;
  for (let i = 0; i < bytes.length; i++) s = (s + bytes[i]) >>> 0;
  return s;
}

export function setFileRequest(length, checksum) {
  const p = makePacket(OP.SET_FILE_REQ, 0, 16);
  putU32(p, 4, 0); // address always 0 for firmware
  putU32(p, 8, length);
  putU32(p, 12, 0); // delay 0
  putU32(p, 16, checksum >>> 0);
  return p;
}

// Split one block into 1207 packets. Index counts packets inside the block.
export function blockDataPackets(block) {
  const out = [];
  for (let off = 0, idx = 0; off < block.length; off += CHUNK, idx++) {
    const piece = block.subarray(off, Math.min(off + CHUNK, block.length));
    out.push(makePacket(OP.ACCESS_DATA, idx, piece.length, piece));
  }
  return out;
}

export function splitBlocks(file) {
  const blocks = [];
  for (let off = 0; off < file.length; off += BLOCK_SIZE) {
    blocks.push(file.subarray(off, Math.min(off + BLOCK_SIZE, file.length)));
  }
  return blocks;
}

export function parsePacket(bytes) {
  const b = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  if (b.length < 4) return { opcode: -1, index: 0, length: 0, raw: b };
  const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
  return {
    opcode: dv.getUint16(0, true),
    index: b[2],
    length: b[3],
    int4: b.length >= 8 ? dv.getUint32(4, true) : null,
    raw: b,
  };
}

export function hex(bytes, max = 68) {
  const b = bytes.subarray(0, max);
  let s = '';
  for (let i = 0; i < b.length; i++) s += b[i].toString(16).padStart(2, '0');
  return s + (bytes.length > max ? '…' : '');
}

// Container checks (same rules as tool/atmos_fw.py verify, additive byte sums).
export function inspectContainer(file) {
  const issues = [];
  const info = { size: file.length, blocks: Math.ceil(file.length / BLOCK_SIZE), sections: [] };
  if (file.length < 0x1000) { issues.push('File is smaller than 4 KB.'); return { ok: false, issues, info }; }
  if (file.length % BLOCK_SIZE !== 0) issues.push('Size is not a multiple of 4 KB.');
  const dv = new DataView(file.buffer, file.byteOffset, file.byteLength);
  const magic = dv.getUint32(0, true);
  info.magic = magic;
  if (magic !== M3_MAGIC) issues.push('Header magic is not 0x55aa0400 (Mission 3).');
  const tableSize = dv.getUint32(4, true);
  const tableSum = dv.getUint32(8, true);
  if (tableSize % 0x30 !== 0 || 0x0c + tableSize > 0x400) {
    issues.push('Section table size is invalid.');
    return { ok: false, issues, info };
  }
  const calc = byteSum(file.subarray(0x0c, 0x0c + tableSize));
  info.tableSumOk = calc === tableSum;
  if (!info.tableSumOk) issues.push('Section table checksum mismatch.');
  let backupSame = true;
  for (let i = 0; i < 0x400; i++) if (file[i] !== file[0x400 + i]) { backupSame = false; break; }
  info.backupHeaderOk = backupSame;
  if (!backupSame) issues.push('Backup header at 0x400 differs from primary header.');
  let expect = 0x1000;
  for (let i = 0; i < tableSize / 0x30; i++) {
    const r = 0x0c + i * 0x30;
    const type = dv.getUint32(r, true);
    const flash = dv.getUint32(r + 4, true);
    const off = dv.getUint32(r + 8, true);
    const sectors = dv.getUint32(r + 12, true);
    const stored = dv.getUint32(r + 16, true);
    let name = '';
    for (let k = 0; k < 24; k += 2) {
      const c = file[r + 0x18 + k] | (file[r + 0x19 + k] << 8);
      if (!c) break;
      name += String.fromCharCode(c);
    }
    const len = sectors * BLOCK_SIZE;
    const inRange = off + len <= file.length;
    const sumOk = inRange && byteSum(file.subarray(off, off + len)) === stored;
    if (off !== expect) issues.push('Section ' + name + ' is not contiguous.');
    if (!inRange) issues.push('Section ' + name + ' runs past end of file.');
    else if (!sumOk) issues.push('Section ' + name + ' checksum mismatch.');
    info.sections.push({ name, type, flash, off, sectors, len, sumOk });
    expect = off + len;
  }
  if (expect !== file.length) issues.push('Sections do not tile the whole file.');
  if (file.length !== OFFICIAL_SIZE) info.note = 'Size differs from official 1.109 (' + OFFICIAL_SIZE + ' bytes).';
  return { ok: issues.length === 0, issues, info };
}

export function blockChecksums(file) {
  return splitBlocks(file).map((b, i) => ({ index: i, offset: i * BLOCK_SIZE, length: b.length, checksum: byteSum(b) }));
}
