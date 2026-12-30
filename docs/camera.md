# Bambu camera (fork RuiLab1994)

Live view of the built-in camera of Bambu **A1 and P1** printers (A1, A1 mini, P1P, P1S), on the printer page and, optionally, on every Fleet card. X1, H2 and P2S printers stream RTSPS on port 322 instead and are not supported yet: their camera panel shows "Camera not available".

Implemented from the protocol documentation, tested against a simulated printer (a local TLS server speaking the same protocol), and **validated on a real P1S on 2026-12-28** (live image on the printer page while printing). A1 and P1P use the same protocol but have not been tried.

## Protocol

Source: [OpenBambuAPI video.md](https://github.com/Doridian/OpenBambuAPI/blob/main/video.md).

- TLS to `{printer ip}:6000`. The printer certificate is self-signed by Bambu, so verification is off, exactly like the MQTT and FTPS connections in `server/drivers/bambu.js`.
- On connect the client sends an 80-byte authentication packet (little-endian): payload size `0x40`, type `0x3000`, flags `0`, `0`, then the username `bblp` and the LAN access code, each null-padded to 32 bytes.
- The printer answers with frames: a 16-byte header whose first 4 bytes are the payload size, followed by a 1280x720 JPEG (`FF D8` ... `FF D9`). About one or two frames per second.

## How it works

| File | Role |
|---|---|
| `server/bambu-camera.js` | One shared camera connection per printer, opened on the first request, closed after 30 s with nobody watching (`IDLE_CLOSE_MS`). Keeps the latest frame; reconnects 5 s after a drop. No database access. |
| `server/routes/camera.js` | `GET /api/printers/:id/camera/snapshot`, the newest JPEG (see docs/api.md). |
| `client/src/components/CameraView.jsx` | Polls the snapshot endpoint and swaps the image; errors show inside the frame, never as toasts. Pauses while the browser tab is hidden. |
| `client/src/pages/PrinterDetail.jsx` | "Camera" card for Bambu printers, refreshed every second. |
| `client/src/pages/Fleet.jsx` | "Show cameras" button (remembered in the browser) adds a thumbnail to every Bambu card, refreshed every 3 s. |

Every viewer reads from the same connection, so ten open pages still use one camera session on the printer.

## Requirements and troubleshooting

- The printer must be reachable from the machine running Print Farm Manager, with the IP and LAN access code already set (the same ones the driver uses).
- If the camera shows "connection refused (port 6000 closed?)", check that LAN mode is on and that nothing blocks port 6000.
- "connection closed (wrong access code?)": the printer refused the authentication. The access code changes each time LAN mode is toggled.
- Bambu Studio or Bambu Handy watching the same printer at the same time may compete for the camera.
- Nothing here touches dispatch, holds or part counts.

## Anycubic (fork)

Anycubic Kobra S1 / S1 Max cameras serve HTTP-FLV on port 18088 (community protocol, see the Anycubic section of [multi-brand.md](multi-brand.md)). Browsers do not play FLV natively, so:

- `GET /api/printers/:id/camera/stream` (server/routes/camera.js) starts the printer's capture through the driver (`startCamera`: stopCapture, 1 s pause, startCapture, as the Anycubic slicer does) and relays the stream from the printer, same origin, so it also works from a phone over Tailscale. Capture is started once and shared; it stops 20 s after the last viewer leaves.
- `client/src/components/FlvCameraView.jsx` plays it with mpegts.js (Media Source Extensions; iPhone needs iOS 17.1 or later). The library is loaded only when an Anycubic camera is shown.
- The printer page and the Fleet "Show cameras" thumbnails use it for Anycubic printers.
- Starting capture turns the printer's chamber light on (community finding).

The stream URL is the one in the printer's startCapture answer if the firmware gives one, else the `info` report's http(s) URL, else `http://<ip>:18088/flv`, always on the entered IP. Not yet validated on hardware.

