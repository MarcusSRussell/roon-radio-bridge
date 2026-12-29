# Roon Radio Bridge - Knowledge File

**Application:** Roon Radio Bridge
**Author:** Marcus Russell
**Date:** 29 December 2026
**Version:** 2.3.0 (describes bridge with watchdog 1.5.0)

Version comment:
- 2.3.0 - Genres on every preset; first version confirmed working.
- 2.2.0 - 12 presets, genres as presets, watchdog 1.5.0.
- 2.1.0 - 1.4.0 verified on a real Core restart; added watchdog 1.4.1
  (Core-restart resume no longer needs direct mode).
- 2.0.0 - Rewritten. The 1.0.0 file (April 2026) described a Layer 1 bridge
  not yet installed. All four layers are now built and deployed; this file
  records the current state, the diagnosis history of the KitchenPi stops,
  and what is still open. Use it to resume work in a new session.

## Purpose

Bridge between the KitchenPi Arduino controller and the Roon ROCK, plus a
watchdog that keeps the KitchenPi live-radio zone playing. Replaced the
original st0g1e Node.js Roon HTTP API (April 2026).

## System

- **Roon Core:** ROCK on an Intel NUC, 32 GB RAM, `rock.local` /
  192.168.1.122, Core name "RoonAlwaysOn". Roon Server 2.75 (build 1727 =
  the 2.75.1 hotfix, per Roon's release notes, from 8 Dec 2026). Updates are
  installed only when Marcus approves the in-app prompt.
- **KitchenPi:** Raspberry Pi, 192.168.1.176, RAAT endpoint "IQaudIODAC",
  running Verox (formerly RoPieee; 2026.11.1 build 4280 STABLE), with
  touchscreen. Zone ID `16012544785f8b36a95b4cf93ed846179af7`, output ID
  `17012544785f8b36a95b4cf93ed846179af7`.
- **Other zones involved in testing:** "HiFi Altair" (HiFi Altair G1).
- **WWMS:** 192.168.1.103, headless Ubuntu; runs the bridge container.
- **Arduino UNO R4 WiFi:** buttons/encoders, calls the bridge's HTTP API.
  Firmware is in the Arduino project docs, not this repo.
- **Home Assistant:** 192.168.1.100; polls `/roonAPI/stats`.
- **Radio source:** Roon Live Radio (BBC HLS via Akamai).

## Code and deployment

- GitHub `MarcusSRussell/roon-radio-bridge`, branch `main`.
- Local clone: `~/Developer/roon-radio-bridge` (GitHub Desktop).
- Portainer stack of type Repository, "Pull and redeploy" with "Re-pull image
  and redeploy" ticked. See `README.md` and `LAYER4_DEPLOY.md`.
- From 7 December 2026 there is no working copy on WWMS. `/opt/roon-radio-bridge`
  holds only `roon-config/` (Roon pairing state; the container mounts it at
  `/app/config`). Backups taken that day, in Marcus's home folder on WWMS:
  `roon-config-backup-2026-12-07.tgz` and `legacy-config.json.bak` (his
  choice to delete them after a week or so if all is well).
- Container: `roon-radio-bridge` (node:20-alpine, code in `/app`, working
  directory `/app/config`). Log share mounted read-only at `/mnt/rock-logs`
  (SMB `vers=2.0`; the ROCK runs Samba 3.6.25).
- Status page: `http://wwms.local:33262/roonAPI/watchdog/status`.
- Live env overrides in Portainer: `AUTO_RESUME_ENABLED=true`,
  `REARM_WINDOW_MS=10000` (changed from 30000 on 10 Nov 2026).

## Roon setup

- Extension ID `marcus.roon-radio-bridge`; requires Transport and Browse;
  provides Status and Settings (12 preset dropdowns in collapsible groups). Config persisted via Roon's `load_config`/`save_config`.

## Presets (29 December 2026)

- 12 presets, for the 12-button remote on Marcus's preamp, which plays to its
  own endpoint. KitchenPi has 10 buttons. All controllers share the one list.
- Any preset can hold a genre, saved as `Genre: <name>`. Only top-level genres.
  Stations are listed first (13, against 60+ genres).
- Roon has no "play genre" call: the bridge steps through Genres > Jazz >
  Play Genre > Shuffle (`api/genres.js`).
- Roon draws the settings screen. The API has no scroll option, so the
  presets are in collapsible groups (1-4, 5-8, 9-12).
- Each output has its own browse session (`multi_session_key`).
- First version (genres on 11 and 12 only) deployed and confirmed working by
  Marcus on 29 Dec 2026. `roon.js` 1.3.0 then opened genres to every preset
  and changed the list order and groups.

## Watchdog (watchdog.js)

Two control modes. **direct**: radio is under hardware control (Arduino via
the bridge, or touchscreen); watchdog active. **indirect**: anything else
(Roon app, AirPlay, other extensions, the nightly stop-all); watchdog dormant.

On a KitchenPi playing -> stopped transition:
1. Bridge issued a stop-causing command -> direct, done.
2. Log shows a stop-causing command from a Direct Control IP -> direct, done.
3. Log shows one from another IP -> indirect, done.
4. Not live radio (e.g. a genre) -> the queue ended, no action (1.5.0).
5. Nothing found = "UNEXPLAINED STOP". In direct mode: a second unexplained
   stop within `REARM_WINDOW_MS` of an auto-resume is treated as deliberate
   (exit direct); otherwise schedule a resume after `RESUME_DELAY_MS`
   (2500). A late log re-check can cancel the resume.

Known quirk: touchscreen stops that reach the log after the 3 s lookback are
labelled `UNEXPLAINED` and set `lastBugEventTime` (false positives). Not yet
changed in code.

Versions:
- **1.5.0 (29 Dec 2026):** only live radio is auto-resumed. Before, a genre
  whose queue ended while the watchdog was in direct mode was restarted
  (reproduced in the harness). Fixed with it, in `api/radio.js` 1.1.0: a preset
  played on any output put KitchenPi's watchdog into direct mode; now only one
  played on KitchenPi does.
- **1.3.1 (7 Dec 2026):** fixed leaked resume timers. A stop burst (stops ~1.5 s
  apart) left an old timer running that resumed mid-burst; the next stop then
  fell inside the rearm window and the watchdog gave up, leaving the zone
  stopped. Now only one timer is live and the resume fires `RESUME_DELAY_MS`
  after the last stop. Replayed the 09:48 burst in a harness at 1/10 scale:
  old code left the zone stopped, new code resumed once.
- **1.4.1 (8 Dec 2026):** the Core-restart resume no longer requires direct
  mode. Reason: `controlMode` is not persisted and resets to `indirect` on every
  bridge restart, so a radio started from the touchscreen before a redeploy
  was not resumed in the first test (log: `Core unpaired - no resume
  intended (KitchenPi playing, mode indirect)`). A deliberate stop (nightly
  stop-all, Roon app, Arduino, touchscreen) leaves the zone stopped before
  the Core restarts, so it never creates the intent; a stop from the bridge
  or from any client visible in the Roon log during the settle delay cancels
  the resume. Harness-tested (12 scenarios incl. Roon-app stop); not yet
  seen on a real restart. The normal unexplained-stop path still needs direct
  mode.
- **1.4.0 (8 Dec 2026):** resume after a Roon Core restart. A Core restart
  produces no playing -> stopped transition (the zone disappears and returns
  already stopped), so the stop logic never fired. `roon.js` 1.1.0 now calls
  `watchdog.onCoreUnpaired()` (before clearing its zone map) and
  `watchdog.onZoneAppeared()`. If KitchenPi was playing radio (or had a
  resume pending) in direct mode at the unpair, it is resumed
  `CORE_RESUME_DELAY_MS` after the zone returns, if within
  `CORE_RESUME_WINDOW_MS`. Not resumed: indirect mode, already stopped, late
  return, zone returned playing, a bridge stop in the settle window, watchdog
  disabled. A confirmation or `*** ... did NOT start playback ***` is logged
  10 s after `play`; the result is in the status JSON under `coreResume`.
  Tested against a stubbed Roon API (11 scenarios), then on a real Core
  restart on 8 Dec 2026 (13:49): the Core dropped, KitchenPi reappeared
  stopped 21 s later, `play` 5 s after that started the radio and the
  watchdog logged `confirmed - KitchenPi is playing`. **So the KitchenPi radio
  queue survives a Core restart and a plain `play` is enough** (no need to
  replay the last preset). That test used a preset-started radio in direct
  mode; an earlier restart in the same session did not resume because the
  bridge had just been redeployed and was in indirect mode (fixed in 1.4.1).
- **1.3.0:** control-mode model and late log re-check.

## Diagnosis history: why KitchenPi stops

Original hypothesis (April 2026, unconfirmed and not supported by the
evidence below): a rogue pause from a Roon remote reconnecting or AirPlay
probing. An earlier Roon support ticket was mentioned in April; its status is
not recorded here.

Log line meanings: `OnPlayFeedback StoppedEndOfMediaNatural/Unnatural` look
stream-originated; plain `Stopped` looks like a commanded stop. (Reading of
the logs, not confirmed by Roon.)

- **5-10 Nov 2026:** about 20 `EndOfMedia` events on KitchenPi only
  (17 Natural, 3 Unnatural). Marcus had seen no stops for months before.
  Cause unverified; those logs have rolled off. On 10 Nov Marcus
  changed `REARM_WINDOW_MS` from 30000 to 10000.
- **20 Nov - 6 Dec:** about four genuine stream stops in the watchdog log.
- **7 Dec 09:28-09:48:** first symptom "Too many dropouts", then repeated HLS
  404s on the same live-edge segment across all CDN variants, with no Core
  stall (Roon `[stats]` showed continuous small GC pauses). Cause undetermined:
  BBC/Akamai gap, Roon's HLS handling, or the path to the Pi. Within the
  retained logs the HLS failures occurred only in this window. The watchdog
  gave up mid-burst because of the timer bug fixed in 1.3.1.
- **8 Dec 09:38:** the Roon Server process restarted (memory 2874 MB -> 220 MB,
  log gap 09:38:33-09:38:59), preceded by 98 `Updates changed` messages to
  client sessions, and the new process is build 1727. Most likely a Roon
  update install; who triggered it is unknown. `no ipv4` startup lines are
  unexplained, so a full OS reboot is not ruled out. The bridge saw one
  unpair/re-pair; KitchenPi was silent about 11 minutes until Marcus
  restarted it at the touchscreen (09:50:12). This is what 1.4.0 addresses.
  Earlier statements in the investigation that the Core had not restarted,
  that a Core stall or GC pause caused the 7 Dec burst, and that memory was
  exhausted were all retracted.

## Open items

1. **Altair parallel-zone test (running since 09:54 on 8 Dec).** HiFi Altair
   plays the same Radio 2 as KitchenPi, ungrouped. Both stop together with
   404/end-of-media: BBC feed or Roon HLS handling. Only KitchenPi:
   endpoint/Verox/network. Only the Altair: something specific to it. Compare
   with `grep -nE "zone (KitchenPi|HiFi Altair)\] (OnPlayFeedback Stopped|Track Stopped Due)" RoonServer_log*.txt`
   in the Roon Logs folder; ignore stops that coincide with Core outages. If
   both stop together, a canary script on WWMS fetching the same BBC playlist
   and logging non-200 segment responses is the next step.
2. **Roon support request: on hold** until the test and a few days of
   monitoring add evidence. When revised: drop the 8 Dec restart (likely an
   update); drop the claim that the feed was healthy at 21:11:50 on 10 Nov
   (not established); describe the 5-10 Nov cluster, the few events 20 Nov -
   6 Dec, and the 7 Dec 404 burst. Zip the Roon Logs folder first: logs rotate
   (about 4 files/day, about 5 days kept).
3. **Monitor the ROCK** for a few days (no reboot for now, by Marcus's
   choice; a reboot would also disturb the Altair test). Optional checks: link
   status of the ROCK's switch port at 09:38 on 8 Dec; whether anyone approved
   a Roon update that morning.
4. **Verify 1.4.1** on the next real Core restart, ideally with a radio started from the touchscreen (see above).
5. Possible later: fix the `UNEXPLAINED STOP` false positives; classify stops
   from the log's `EndOfMedia` lines instead of the "no command found" test.

## Gotchas

- Roon log format is not stable (the `[stats]` line changed once and flatlined
  the HA sensors).
- The ROCK SMB share must be mounted when the container starts.
- A Portainer redeploy without "Re-pull image" runs the old code.
- Rebuilding the container orphans the Portainer-integration entity in HA.

## Files

See the table in `README.md`.
