# Maison Noire Roulette — Dragon Tiger background dealer

This process keeps the shared Dragon Tiger table running even when every browser is closed.
It publishes one shared card result per 12-second round to **wss://nos.lol**.

## Requirements

- Linux VPS
- Node.js 22 or newer (uses Node's built-in WebSocket; no npm packages required)
- Outbound WebSocket access to `wss://nos.lol:443`
- Server clock synchronized with NTP

The browser client uses the same 12-second UTC epoch-based round schedule:
- Betting: first 7 seconds
- Dealing/result: remaining 5 seconds

The browser still has a temporary fallback dealer. If this VPS worker is running, it publishes first and the browsers use its shared result. If the worker is offline, a connected browser can temporarily publish a result so the game does not stop.

## Install and test

From the VPS:

```bash
cd /opt
git clone https://github.com/k-0205/km50-37.git maison-noire
cd /opt/maison-noire/server
node --version
node --check dt-worker.mjs
node dt-worker.mjs
```

The first start creates:
- `server/data/dealer-key.json` — private Nostr signing key
- `server/data/dealer-state.json` — recent published round results

Keep the `data` directory persistent and writable by the service account. Do not upload either generated file to GitHub or share the private key.

You should see `Connected: wss://nos.lol`, then `Synced with nos.lol`, and a published-round message when a round closes. Stop the test process with Ctrl+C.

## Run continuously with systemd

1. Find the Node path with `command -v node`.
2. Copy `maison-noire-dt.service.example` to `/etc/systemd/system/maison-noire-dt.service`.
3. Replace `YOUR_LINUX_USER`, `/opt/maison-noire`, and `/usr/bin/node` with the real service user, install path, and Node path.
4. Ensure that user can write to `/opt/maison-noire/server/data`.
5. Run:

```bash
sudo systemctl daemon-reload
sudo systemctl enable --now maison-noire-dt
sudo systemctl status maison-noire-dt
sudo journalctl -u maison-noire-dt -f
```

Only the Nostr relay `wss://nos.lol` is used by this dealer. It does not use PeerJS, MQTT, Discord, or a market/game API.

If the VPS cannot reach nos.lol, the worker cannot publish shared results. The relay distributes the rounds; it is not itself the process that runs the game.
