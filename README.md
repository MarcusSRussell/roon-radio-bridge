# Roon Radio Bridge

**Application:** Roon Radio Bridge
**Author:** Marcus Russell
**Date:** 29 December 2026
**Version:** README 2.1.0 (describes bridge with watchdog 1.5.0, config 1.6.0)

HTTP bridge between the KitchenPi Arduino controller and the Roon ROCK,
plus a watchdog that keeps the KitchenPi live-radio zone playing. It runs
as a Docker container on WWMS, deployed from this repository by Portainer.

## What it does

- **HTTP API** (`/roonAPI/...`) used by the Arduino, the RoPieee/Verox
  touchscreen integration and Home Assistant: zone/output state, transport
  control, volume/mute, and selection of the 12 presets (radio stations or
  genres) configured in Roon (Settings > Extensions > Roon Radio Bridge).
- **Log tailer** (`logTail.js`) reads `RoonServer_log.txt` from the ROCK's
  SMB share so the bridge can see transport commands from every Roon client.
- **Watchdog** (`watchdog.js`) auto-resumes KitchenPi when a live radio
  stream stops with no command from anyone, and (from 1.4.0) after a Roon
  Core restart. See `KNOWLEDGE.md` for the logic and history.
- **Roon health stats** (`/roonAPI/stats`) parsed from the `[stats]` log
  line, polled by Home Assistant. See `HA_STATS_REPORTING.md`.

## Where things live

| Thing                  | Location                                                       |
|------------------------|----------------------------------------------------------------|
| Source code (master)   | GitHub `MarcusSRussell/roon-radio-bridge`, branch `main`       |
| Local working clone    | `~/Developer/roon-radio-bridge` on the Mac (GitHub Desktop)    |
| Running container      | `roon-radio-bridge` on WWMS, managed by a Portainer stack      |
| Roon pairing state     | `/opt/roon-radio-bridge/roon-config/` on WWMS (**do not delete**) |
| Roon logs (read-only)  | ROCK SMB share, mounted on WWMS at `/mnt/rock-logs`            |
| Status page            | `http://wwms.local:33262/roonAPI/watchdog/status`              |

There is no longer a working copy of the code on WWMS: edit locally, push,
redeploy.

## Making a change

1. Edit in the local clone. Every file starts with a header comment block
   (file name, application, author, date, version comment, description);
   update the version and add a version comment line.
2. Check syntax: `node --check <file>.js`.
3. Commit and push to `main` with GitHub Desktop.
4. In Portainer: **Stacks > roon-radio-bridge > Pull and redeploy**, with
   **Re-pull image and redeploy** ticked (the Dockerfile copies the source
   into the image, so a redeploy without a re-pull runs the old code).
5. Confirm in the container log, e.g. `docker logs roon-radio-bridge`.

Environment variables (watchdog tuning, zone IDs, paths) are changed in the
stack's **Environment variables** panel in Portainer, not in the repo. See
`LAYER4_DEPLOY.md` for the full table.

## Quick test

From any machine on the LAN:

```bash
curl http://wwms.local:33262/roonAPI/listZones
curl http://wwms.local:33262/roonAPI/getCore
curl http://wwms.local:33262/roonAPI/watchdog/status
```

## Presets

Set in Roon: Settings > Extensions > Roon Radio Bridge > Settings. The 12
presets are shared by every controller; the controller says which output to
play on:

```
http://wwms.local:33262/roonAPI/getInternetRadios?preset=11&outputId=<output ID>
```

- Presets 1 to 10 offer radio stations. Presets 11 and 12 also offer Roon's
  top-level genres, shown as `Genre: Jazz` and so on, which are shuffled.
- To allow genres on more presets, lower `FIRST_GENRE_PRESET` in Portainer
  (1 = all of them).
- Output IDs: `http://wwms.local:33262/roonAPI/listOutputs`.

## Watchdog endpoints

| Path                          | Purpose                                      |
|-------------------------------|----------------------------------------------|
| `/roonAPI/watchdog/status`    | Current mode, last events, `coreResume` block |
| `/roonAPI/watchdog/enable`    | Enable the watchdog at runtime               |
| `/roonAPI/watchdog/disable`   | Disable it (cancels pending resumes)         |

A runtime disable is lost when the container restarts.

## Files

| File                  | Version | Purpose                                              |
|-----------------------|---------|------------------------------------------------------|
| `index.js`            | 1.1.0   | Entry point, Express server                          |
| `roon.js`             | 1.2.0   | Roon connection, settings, zone tracker, watchdog hooks |
| `routes.js`           | 1.1.0   | HTTP URL path mapping                                |
| `watchdog.js`         | 1.5.0   | Live radio watchdog and Core-restart resume          |
| `bridgeCommands.js`   | 1.3.0   | Records commands this bridge issued                  |
| `logTail.js`          | 1.2.0   | Roon log tailer                                      |
| `roonStats.js`        | 2.1.0   | Parses `[stats]` log lines for Home Assistant        |
| `config.js`           | 1.6.0   | All settings, read from environment variables        |
| `api/transport.js`    | 1.3.0   | play/pause/stop/volume/mute handlers                 |
| `api/zones.js`        | 1.0.0   | listZones/getOutputState etc.                        |
| `api/radio.js`        | 1.1.0   | Preset selection (station or genre)                  |
| `api/genres.js`       | 1.0.0   | Lists and plays Roon genres                          |
| `Dockerfile`          | -       | Node 20 Alpine image                                 |
| `docker-compose.yml`  | -       | Portainer stack definition and env var defaults      |
| `LAYER4_DEPLOY.md`    | -       | Portainer stack set-up and environment variables     |
| `HA_STATS_REPORTING.md` | -     | Home Assistant stats sensors                         |
| `KNOWLEDGE.md`        | -       | Project knowledge: history, findings, status         |

## History note

The bridge started (April 2026) as a cleaned-up replacement for the
original st0g1e Node.js Roon HTTP API. During migration it ran alongside the
old bridge under a different extension ID (`marcus.roon-radio-bridge` vs
`st0g1e.roon-http-api`). Early versions of this README described installing
Node natively on WWMS and running `node index.js`; that route is obsolete.
