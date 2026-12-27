# ATMOS Mission 3 Bluetooth flasher (web app)

A small Web Bluetooth app that sends a firmware update file to an ATMOS Mission 3 dive computer over Bluetooth, using the same update protocol as the official app. It runs in Chrome or Edge on Android or a computer. Web Bluetooth does not work on iPhone.

No firmware files are included in this repo.

## How it works
1. Connect: it scans for devices whose names start with "M3" and pairs (the watch shows a 6-digit PIN).
2. Pick a .bin file. The app checks the container and its checksums before allowing a send.
3. Dry-run is the default. A real send needs the toggle switched on and FLASH typed to confirm.

## Protocol
Service 1cd80001-a11f-b999-ff4d-5ae5bd486fd0, write characteristic 1cd80002-..., notify characteristic 1cd80003-... (same suffix).
Packets are 68 bytes: u16 little-endian command, u8 index, u8 length, then 64 data bytes.
The sequence is SyncStart (1010), then BootFile (1400). The file then goes in 4 KB blocks, each sent as 64 data packets followed by SetFileRequest (1401) with a byte-sum checksum, and acknowledged by SetFileResponse (1402) = 1. It finishes with SyncEnd (1020), then ResetDevice (9000).

## Files
- index.html, style.css, app.js: the UI.
- protocol.js: packet building and container checks.
- transfer.js: the block transfer with retries and timeouts.
- sw.js, manifest.webmanifest, icons/: PWA install and offline support.

## To do
- Send the watch's own progress messages so it shows a sync percentage. Right now it stays on "ready for updating" during the transfer.
- Reconnect and resume after a dropped link.

Use at your own risk. Flashing unofficial firmware can leave a watch needing a USB recovery, and it is not endorsed by ATMOS.
