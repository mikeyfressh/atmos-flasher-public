// Transfer state machine. transport.send(packet, withResponse) and transport.waitNotify(timeoutMs).
import {
  OP, OP_NAME, syncStart, bootFile, syncEnd, resetDevice, setFileRequest,
  blockDataPackets, splitBlocks, byteSum, parsePacket, hex,
} from './protocol.js';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export class Transfer {
  constructor(transport, opts = {}) {
    this.t = transport;
    this.log = opts.log || (() => {});
    this.progress = opts.progress || (() => {});
    this.attempts = opts.attempts ?? 3;
    this.replyTimeout = opts.replyTimeout ?? 5000;
    this.blockPause = opts.blockPause ?? 100;
    this.endPause = opts.endPause ?? 1000;
    this.cancelled = false;
    this.state = 'idle';
  }

  cancel() { this.cancelled = true; }

  async request(packet, label, check) {
    this.log('> ' + label + '  ' + hex(packet));
    await this.t.send(packet, true);
    const reply = parsePacket(await this.t.waitNotify(this.replyTimeout));
    this.log('< ' + (OP_NAME[reply.opcode] || ('opcode ' + reply.opcode)) + '  ' + hex(reply.raw));
    if (check && !check(reply)) throw new Error(label + ' was rejected by the watch.');
    return reply;
  }

  async sendBlock(block, n) {
    const packets = blockDataPackets(block);
    const sum = byteSum(block);
    for (let attempt = 1; attempt <= this.attempts; attempt++) {
      if (this.cancelled) throw new Error('Cancelled.');
      for (const p of packets) await this.t.send(p, false);
      const req = setFileRequest(block.length, sum);
      try {
        await this.request(req, 'SetFileRequest block ' + n + ' (attempt ' + attempt + ', ' + packets.length + ' data packets, sum 0x' + sum.toString(16) + ')',
          (r) => r.opcode === OP.SET_FILE_RESP && r.int4 === 1);
        await sleep(this.blockPause);
        return;
      } catch (e) {
        this.log('! block ' + n + ' failed: ' + e.message);
        if (attempt === this.attempts) throw e;
      }
    }
  }

  async run(file) {
    const blocks = splitBlocks(file);
    let started = false;
    try {
      this.state = 'sync';
      await this.request(syncStart(), 'SyncStart', (r) => r.opcode === OP.SYNC_START);
      this.state = 'boot';
      await this.request(bootFile(), 'BootFile', (r) => r.opcode === OP.BOOT_FILE && r.int4 === 1);
      started = true;
      this.state = 'sending';
      let sent = 0;
      for (let i = 0; i < blocks.length; i++) {
        await this.sendBlock(blocks[i], i);
        sent += blocks[i].length;
        this.progress(sent, file.length, i + 1, blocks.length);
      }
      this.state = 'finish';
      this.log('> SyncEnd finish  ' + hex(syncEnd(true)));
      await this.t.send(syncEnd(true), false);
      await sleep(this.endPause);
      this.log('> ResetDevice  ' + hex(resetDevice()));
      await this.t.send(resetDevice(), false);
      this.state = 'done';
      this.log('Transfer finished. The watch should restart and install the file.');
    } catch (e) {
      this.state = 'error';
      this.log('! ' + e.message);
      if (started) {
        try { this.log('> SyncEnd fail  ' + hex(syncEnd(false))); await this.t.send(syncEnd(false), false); } catch (_) {}
      }
      throw e;
    }
  }
}

// Dry-run transport: logs only, never touches Bluetooth. Simulates OK replies.
export class DryRunTransport {
  constructor(log) { this.log = log; this.writes = 0; this.dataWrites = 0; this.lastOpcode = 0; this.quiet = true; }
  async send(packet, withResponse) {
    this.writes++;
    const op = packet[0] | (packet[1] << 8);
    this.lastOpcode = op;
    if (op === OP.ACCESS_DATA) { this.dataWrites++; return; }
    this.log('  [dry-run] would write ' + (withResponse ? 'with' : 'without') + ' response: ' + (OP_NAME[op] || op) + '  ' + hex(packet, 20));
  }
  async waitNotify() {
    if (this.lastOpcode === OP.SYNC_START) return makeReply(OP.SYNC_START, null);
    if (this.lastOpcode === OP.BOOT_FILE) return makeReply(OP.BOOT_FILE, 1);
    if (this.lastOpcode === OP.SET_FILE_REQ) return makeReply(OP.SET_FILE_RESP, 1);
    return makeReply(this.lastOpcode, 1);
  }
}

function makeReply(op, value) {
  const p = new Uint8Array(68);
  p[0] = op & 0xff; p[1] = op >> 8;
  if (value !== null) p[4] = value;
  return p;
}
