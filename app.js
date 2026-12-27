import {
  SERVICE_UUID, WRITE_UUID, NOTIFY_UUID, inspectContainer, blockChecksums,
} from './protocol.js';
import { Transfer, DryRunTransport } from './transfer.js';

const $ = (id) => document.getElementById(id);
const logEl = $('log');
let device = null, server = null, writeChar = null, notifyChar = null;
let fileBytes = null, fileOk = false;
let running = null;
const notifyQueue = [];
let notifyWaiter = null;

function log(msg) {
  logEl.textContent += msg + '\n';
  logEl.scrollTop = logEl.scrollHeight;
}

function onNotify(ev) {
  const v = ev.target.value;
  const bytes = new Uint8Array(v.buffer, v.byteOffset, v.byteLength).slice();
  if (notifyWaiter) { const w = notifyWaiter; notifyWaiter = null; w(bytes); }
  else notifyQueue.push(bytes);
}

class BleTransport {
  async send(packet, withResponse) {
    if (!writeChar) throw new Error('Not connected.');
    if (withResponse) await writeChar.writeValueWithResponse(packet);
    else await writeChar.writeValueWithoutResponse(packet);
  }
  waitNotify(timeoutMs) {
    if (notifyQueue.length) return Promise.resolve(notifyQueue.shift());
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { notifyWaiter = null; reject(new Error('Timed out waiting for the watch reply.')); }, timeoutMs);
      notifyWaiter = (b) => { clearTimeout(timer); resolve(b); };
    });
  }
}

function setConn(text) { $('connStatus').textContent = text; }

$('btnConnect').addEventListener('click', async () => {
  if (!navigator.bluetooth) { setConn('Web Bluetooth is not available in this browser. Use Chrome on Android.'); return; }
  try {
    device = await navigator.bluetooth.requestDevice({
      filters: [{ namePrefix: 'M3' }],
      optionalServices: [SERVICE_UUID],
    });
    device.addEventListener('gattserverdisconnected', () => {
      server = writeChar = notifyChar = null;
      setConn('Disconnected.');
      $('btnCheck').disabled = true;
      $('btnDisconnect').disabled = true;
      updateStart();
    });
    server = await device.gatt.connect();
    setConn('Connected to ' + (device.name || 'watch') + '. Run Check connection.');
    $('btnCheck').disabled = false;
    $('btnDisconnect').disabled = false;
    log('Connected to ' + (device.name || 'device') + '. No commands sent.');
  } catch (e) {
    setConn('Connect failed: ' + e.message);
  }
});

$('btnCheck').addEventListener('click', async () => {
  try {
    if (!server || !server.connected) throw new Error('Not connected.');
    const svc = await server.getPrimaryService(SERVICE_UUID);
    writeChar = await svc.getCharacteristic(WRITE_UUID);
    notifyChar = await svc.getCharacteristic(NOTIFY_UUID);
    await notifyChar.startNotifications();
    notifyChar.addEventListener('characteristicvaluechanged', onNotify);
    let readInfo = '';
    if (notifyChar.properties.read) {
      try { const v = await notifyChar.readValue(); readInfo = ' Read ' + v.byteLength + ' bytes from notify characteristic.'; } catch (e) { readInfo = ' Read failed: ' + e.message; }
    }
    const wp = writeChar.properties;
    setConn('Service and both characteristics found. Notifications on.' + readInfo);
    log('Check OK. Write props: write=' + wp.write + ' writeWithoutResponse=' + wp.writeWithoutResponse + '. No firmware commands sent.');
  } catch (e) {
    setConn('Check failed: ' + e.message);
    log('Check failed: ' + e.message);
  }
  updateStart();
});

$('btnDisconnect').addEventListener('click', () => {
  if (device && device.gatt.connected) device.gatt.disconnect();
});

$('fileInput').addEventListener('change', async (ev) => {
  const f = ev.target.files && ev.target.files[0];
  fileBytes = null; fileOk = false;
  $('blockDetails').hidden = true;
  if (!f) { $('fileInfo').textContent = 'No file selected.'; updateStart(); return; }
  const buf = new Uint8Array(await f.arrayBuffer());
  const res = inspectContainer(buf);
  fileBytes = buf;
  fileOk = res.ok;
  const sums = blockChecksums(buf);
  const lines = [
    f.name,
    'Size: ' + buf.length.toLocaleString() + ' bytes, ' + sums.length + ' blocks of 4 KB',
    res.ok ? 'Container checks: OK' : 'Container checks: FAILED',
    ...res.info.sections.map((s) => '  ' + s.name + ': ' + s.sectors + ' blocks, checksum ' + (s.sumOk ? 'OK' : 'BAD')),
    ...res.issues.map((i) => '  - ' + i),
  ];
  if (res.info.note) lines.push(res.info.note);
  $('fileInfo').textContent = lines.join('\n');
  $('fileInfo').style.whiteSpace = 'pre-wrap';
  $('fileInfo').className = 'status ' + (res.ok ? 'ok' : 'bad');
  $('blockList').textContent = sums.map((b) => String(b.index).padStart(3, ' ') + '  0x' + b.offset.toString(16).padStart(6, '0') + '  ' + b.length + '  0x' + b.checksum.toString(16).padStart(8, '0')).join('\n');
  $('blockDetails').hidden = false;
  log('Loaded ' + f.name + ': ' + buf.length + ' bytes, ' + sums.length + ' blocks, checks ' + (res.ok ? 'OK' : 'FAILED'));
  updateStart();
});

function realArmed() {
  return $('realEnable').checked && $('confirmText').value.trim().toUpperCase() === 'FLASH' && !$('dryRun').checked;
}

function updateStart() {
  const dry = $('dryRun').checked;
  const btn = $('btnStart');
  btn.textContent = dry ? 'Start dry-run' : 'Send to watch (REAL)';
  btn.classList.toggle('real', !dry);
  let ok = !!fileBytes && fileOk && !running;
  if (!dry) ok = ok && realArmed() && !!writeChar && !!notifyChar;
  btn.disabled = !ok;
}

$('dryRun').addEventListener('change', () => {
  if ($('dryRun').checked) { $('realEnable').checked = false; $('confirmText').value = ''; }
  syncRealControls();
  updateStart();
});
$('realEnable').addEventListener('change', () => {
  if ($('realEnable').checked) $('dryRun').checked = false;
  else { $('dryRun').checked = true; $('confirmText').value = ''; }
  syncRealControls();
  updateStart();
});
$('confirmText').addEventListener('input', updateStart);

function syncRealControls() {
  $('confirmText').disabled = !$('realEnable').checked;
}

$('btnStart').addEventListener('click', async () => {
  if (!fileBytes || !fileOk) return;
  const dry = $('dryRun').checked;
  if (!dry && !realArmed()) { log('Real send is not armed.'); return; }
  logEl.textContent = '';
  $('barFill').style.width = '0%';
  const transport = dry ? new DryRunTransport(log) : new BleTransport();
  if (!dry) { notifyQueue.length = 0; }
  const t = new Transfer(transport, {
    log,
    blockPause: dry ? 0 : 100,
    endPause: dry ? 0 : 1000,
    progress: (sent, total, n, blocks) => {
      const pct = Math.round((sent / total) * 100);
      $('barFill').style.width = pct + '%';
      $('progressText').textContent = (dry ? 'Dry-run: ' : 'Sending: ') + pct + '% (' + n + '/' + blocks + ' blocks)';
    },
  });
  running = t;
  $('btnCancel').disabled = false;
  updateStart();
  log(dry ? 'Dry-run started. Nothing is sent over Bluetooth.' : 'REAL transfer started.');
  try {
    await t.run(fileBytes);
    $('progressText').textContent = dry
      ? 'Dry-run complete: ' + transport.writes + ' writes simulated (' + transport.dataWrites + ' data packets).'
      : 'Transfer complete.';
    if (dry) log('Dry-run complete. Simulated writes: ' + transport.writes + ', data packets: ' + transport.dataWrites);
  } catch (e) {
    $('progressText').textContent = 'Stopped: ' + e.message;
  } finally {
    running = null;
    $('btnCancel').disabled = true;
    updateStart();
  }
});

$('btnCancel').addEventListener('click', () => { if (running) running.cancel(); });

if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});
syncRealControls();
updateStart();
