# Layer 4 Deployment — Dockerised Bridge on WWMS

**Application:** Roon Radio Bridge
**Author:** Marcus Russell
**Date:** 29 December 2026
**Version:** 2.1.0

Version comment:
- 2.1.0 - Added `FIRST_GENRE_PRESET`.
- 2.0.0 - Deployment now builds from the GitHub repository via a Portainer
  "Repository" stack. The original steps (copy a zip to WWMS, extract into
  `/opt/roon-radio-bridge`, `build: /opt/roon-radio-bridge`) are removed:
  that working copy was retired on 7 December 2026. Added the Core-restart
  resume variables.
- 1.0.0 - Original Layer 4 package notes (April 2026).

The bridge runs as a Docker container managed by Portainer: auto-restart,
configuration through the Portainer UI, and no Node.js on the host.

## What's in Layer 4

- **`config.js`** — centralised config. Reads env vars, with baked-in
  defaults.
- **`Dockerfile`** — Node 20 Alpine; copies the source into the image
  (so code changes need a re-pull, see below) and runs from `/app/config`.
- **`docker-compose.yml`** — the stack definition with every tunable value
  exposed as an env var using `${VAR:-default}`.

## Tunable env vars (edit in Portainer's Environment variables panel)

The "Default" column is what the repo uses when Portainer sets nothing.
Values set in Portainer override it; the live values on WWMS are in
Portainer, not in this file.

| Variable                 | Default                                      | Purpose                                                  |
|--------------------------|----------------------------------------------|----------------------------------------------------------|
| `AUTO_RESUME_ENABLED`    | `false`                                      | `true` = watchdog issues resumes (needed for everything below) |
| `RESUME_DELAY_MS`        | `2500`                                       | Delay between an unexplained stop and the resume         |
| `REARM_WINDOW_MS`        | `30000`                                      | A second unexplained stop within this window of a resume = user intent, exit direct mode |
| `COMMAND_LOOKBACK_MS`    | `3000`                                       | How far back to check trackers when attributing a stop   |
| `DIRECT_CONTROL_IPS`     | `192.168.1.103,192.168.1.176`                | WWMS + RoPieee/Verox touchscreen                         |
| `CORE_RESUME_ENABLED`    | `true`                                       | Resume KitchenPi after a Roon Core restart (watchdog 1.4.0) |
| `CORE_RESUME_WINDOW_MS`  | `900000`                                     | Give up if the Core takes longer than this to return     |
| `CORE_RESUME_DELAY_MS`   | `5000`                                       | Settle time after the zone reappears, before `play`      |
| `FIRST_GENRE_PRESET`     | `11`                                         | Presets from this number up can hold a genre (1 = all)   |
| `KITCHEN_PI_ZONE_ID`     | `16012544785f8b36a95b4cf93ed846179af7`       | The KitchenPi zone in Roon                               |
| `KITCHEN_PI_OUTPUT_ID`   | `17012544785f8b36a95b4cf93ed846179af7`       | The KitchenPi output in Roon                             |
| `LOG_PATH`               | `/mnt/rock-logs/RoonServer/Logs/RoonServer_log.txt` | Roon log file path inside the container           |
| `LOG_POLL_INTERVAL_MS`   | `100`                                        | Log tailer poll interval                                 |
| `BRIDGE_PORT`            | `33262`                                      | HTTP port                                                |

On 8 December 2026 the status page showed `autoResumeEnabled: true` and
`rearmWindowMs: 10000`, so both are overridden in Portainer. The status page
always shows the values in use.

## Prerequisites on WWMS

1. SMB share `//rock.local/Data` mounted at `/mnt/rock-logs` (fstab entry,
   `vers=2.0` because the ROCK runs an old Samba). It must be available
   when the container starts, otherwise the log tailer ends up in a broken
   state.
2. `/opt/roon-radio-bridge/roon-config/` exists and holds the Roon pairing
   state (`config.json`). It is mounted into the container at `/app/config`.
   **Never delete it**: it is the only thing left in `/opt/roon-radio-bridge`.
3. Portainer running; port 33262 free.

## Creating the Portainer stack (first time only)

The stack already exists. If it ever has to be recreated:

1. **Stacks > Add stack**, name `roon-radio-bridge`.
2. Build method: **Repository**.
3. Repository URL `https://github.com/MarcusSRussell/roon-radio-bridge`,
   reference `main`, compose path `docker-compose.yml`.
4. Add the environment variable overrides (at least `AUTO_RESUME_ENABLED`
   and `REARM_WINDOW_MS`).
5. **Deploy the stack.**

Recreating the stack orphans the Portainer-integration entity in Home
Assistant (entities are tied to the container ID); reload the integration
and delete the old device.

## Deploying a change

1. Commit and push to `main` from the local clone (GitHub Desktop).
2. Portainer: **Stacks > roon-radio-bridge > Pull and redeploy**, with
   **Re-pull image and redeploy** ticked. Without the re-pull the image is
   not rebuilt and the old code keeps running.
3. Verify: `docker logs -f roon-radio-bridge` on WWMS, and
   `http://wwms.local:33262/roonAPI/watchdog/status`.

A successful start looks like:

```
[bridge] Roon Radio Bridge v1.0.0 listening on port 33262
[watchdog] Config: AUTO_RESUME_ENABLED=true, RESUME_DELAY_MS=2500, REARM_WINDOW_MS=10000
[watchdog] Core-restart resume: CORE_RESUME_ENABLED=true, CORE_RESUME_WINDOW_MS=900000, CORE_RESUME_DELAY_MS=5000
[watchdog] Direct Control IPs: 192.168.1.103, 192.168.1.176
[logTail] Starting tailer on /mnt/rock-logs/RoonServer/Logs/RoonServer_log.txt
[roon] Discovery started
[roon] Paired with core: RoonAlwaysOn
```

(The exact wording of the `[bridge]` and `[logTail]` lines is from the
original Layer 4 notes and may differ slightly.)

## Changing an env var

Portainer: **Stacks > roon-radio-bridge > Environment variables**, edit, then
**Update the stack**. The container restarts with the new value. No code
change or rebuild is needed.

## What doesn't change

- The Arduino points at `wwms.local:33262`; the container uses
  `network_mode: host`, so the address is unchanged.
- The Roon extension ID stays `marcus.roon-radio-bridge`, so pairing persists
  as long as `roon-config/` is kept.
