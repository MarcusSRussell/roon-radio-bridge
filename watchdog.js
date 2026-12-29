/*
 * ===========================================================================
 * File:        watchdog.js
 * Application: Roon Radio Bridge
 * Author:      Marcus Russell
 * Date:        29 December 2026
 * Version:     1.5.0 (Layer 3 v2)
 *
 * Version comment:
 *   1.5.0 - Auto-resume only applies to live radio. Library music (e.g. a
 *           genre) stops when its queue ends, which looked like an
 *           unexplained stop and could have been restarted.
 *   1.4.1 - Core-restart resume no longer requires direct mode (this changes
 *           the 1.4.0 behaviour described below). Verified on 8 Dec 2026: the
 *           resume works (the radio queue survives a Core restart), but
 *           controlMode is not persisted and resets to 'indirect' whenever
 *           the bridge restarts, so a radio started from the touchscreen
 *           before a redeploy was not resumed. "KitchenPi was playing live
 *           radio when the Core dropped" is enough: a stop from the midnight
 *           stop-all, the Roon app, the Arduino or the touchscreen leaves the
 *           zone stopped BEFORE any restart, so it never creates the intent.
 *           Safety is kept by also cancelling if a stop command from any
 *           source (bridge or Roon log) arrives in the settle delay.
 *   1.4.0 - Resume after a Roon Core restart. When the Core goes away
 *           (e.g. a Roon update) KitchenPi was previously left silent until
 *           someone pressed play: the zone disappears and returns already
 *           stopped, so no playing -> stopped transition is ever seen.
 *           Now, if KitchenPi was playing radio in DIRECT mode when the Core
 *           unpaired, the watchdog resumes it CORE_RESUME_DELAY_MS after the
 *           zone reappears, provided that is within CORE_RESUME_WINDOW_MS of
 *           the unpair. Needs AUTO_RESUME_ENABLED=true. Indirect mode, a
 *           stopped zone, or a late return all mean no resume.
 *   1.3.1 - Fix: scheduling an auto-resume now cancels any resume timer
 *           already pending from an earlier stop. Previously each stop in a
 *           rapid burst (Roon retrying a failed live stream, stops ~1.5 s
 *           apart) left its own timer running, so an old timer could resume
 *           mid-burst, the next stop then fell inside REARM_WINDOW_MS and
 *           the watchdog gave up and left the zone stopped. The resume now
 *           fires RESUME_DELAY_MS after the LAST stop in a burst.
 *   1.3.0 - Layer 3 v2: control mode model, late log re-check before resume.
 *
 * Description:
 *   Live radio stream watchdog for the KitchenPi zone. Works around the
 *   suspected RoPieee/AirPlay interaction where live radio streams
 *   sometimes spontaneously pause when Apple devices probe for AirPlay
 *   targets. Roon converts the pause to a stop because live streams
 *   cannot be paused.
 *
 *   Control Mode Model
 *   ------------------
 *   Two modes:
 *
 *     direct   - Radio is under hardware control. Watchdog active.
 *                Entered/maintained by any control action from a Direct
 *                Control surface: the Arduino or RoPieee touchscreen
 *                (preset button, play, pause, stop, playpause).
 *                Volume and mute are not control mode signals.
 *
 *     indirect - Anything else: Roon app, AirPlay, other extensions.
 *                Watchdog dormant.
 *
 *   Classifying commands as Direct vs Indirect:
 *
 *     Commands issued by this bridge itself (recorded in bridgeCommands)
 *     are always Direct Control - the bridge only receives them from
 *     the Arduino and touchscreen.
 *
 *     Commands seen in the Roon log are classified by source IP:
 *
 *       IP in DIRECT_CONTROL_IPS -> Direct Control
 *         - WWMS itself (commands the bridge issues appear here too)
 *         - RoPieee touchscreen
 *
 *       Any other IP -> Indirect Control
 *         - Roon app, other extensions, etc.
 *
 *   Detection Logic on playing -> stopped transition
 *   -------------------------------------------------
 *
 *     1. Did this bridge issue the stop command? (instant, no race)
 *        Yes -> Direct Control stop. Stay in/enter direct, exit here.
 *
 *     2. Does the log show a command from a Direct Control IP?
 *        Yes -> Direct Control stop. Stay in/enter direct, exit here.
 *
 *     3. Does the log show a command from an Indirect Control IP?
 *        Yes -> Indirect Control stop. Switch to indirect, exit here.
 *
 *     4. Was it live radio? If not (e.g. a genre), the queue has simply
 *        ended. No action.
 *
 *     5. No command found anywhere. It is the bug (or similar
 *        invisible source like the Roon app).
 *        If currently in direct mode:
 *          - Two unexplained stops in REARM_WINDOW_MS -> treat as
 *            deliberate, switch to indirect
 *          - Otherwise schedule auto-resume (if AUTO_RESUME_ENABLED)
 *
 *   Diagnostic / AutoResume
 *   -----------------------
 *   AUTO_RESUME_ENABLED = false (default): watchdog detects and logs bug
 *   events prominently but does NOT issue a play command. This allows
 *   the user to capture RoPieee logs at the moment of failure without
 *   the watchdog masking the event.
 *
 *   AUTO_RESUME_ENABLED = true: normal operation - bridge auto-resumes
 *   after RESUME_DELAY_MS.
 *
 *   Resume after Core restart (1.4.0)
 *   ---------------------------------
 *   Separate path from the stop detection above, because a Core restart
 *   produces no stop event. roon.js calls onCoreUnpaired() (before it clears
 *   its zone map) and onZoneAppeared() (when a zone is first seen again).
 *
 *     unpair  : if KitchenPi is playing/loading radio (or had a resume
 *               pending) -> remember the intent. Control mode is NOT
 *               consulted (1.4.1).
 *     appears : if the intent is younger than CORE_RESUME_WINDOW_MS and the
 *               zone is stopped -> play after CORE_RESUME_DELAY_MS.
 *               If the zone is already playing, the intent is dropped.
 *
 *   Why no direct-mode check: a deliberate stop (nightly stop-all, Roon app,
 *   Arduino, touchscreen) leaves the zone stopped before the Core restarts,
 *   so no intent is recorded. A stop that arrives during the settle delay
 *   cancels the resume.
 * ===========================================================================
 */

const { state: roonState } = require('./roon');
const logTail              = require('./logTail');
const bridgeCommands        = require('./bridgeCommands');
const config                = require('./config');

// ---------------------------------------------------------------------------
// Configuration (loaded from config.js / env vars)
// ---------------------------------------------------------------------------
const KITCHEN_PI_ZONE_ID   = config.KITCHEN_PI_ZONE_ID;
const KITCHEN_PI_OUTPUT_ID = config.KITCHEN_PI_OUTPUT_ID;
const DIRECT_CONTROL_IPS   = config.DIRECT_CONTROL_IPS;
const AUTO_RESUME_ENABLED  = config.AUTO_RESUME_ENABLED;
const COMMAND_LOOKBACK_MS  = config.COMMAND_LOOKBACK_MS;
const RESUME_DELAY_MS      = config.RESUME_DELAY_MS;
const REARM_WINDOW_MS      = config.REARM_WINDOW_MS;
const CORE_RESUME_ENABLED   = config.CORE_RESUME_ENABLED;
const CORE_RESUME_WINDOW_MS = config.CORE_RESUME_WINDOW_MS;
const CORE_RESUME_DELAY_MS  = config.CORE_RESUME_DELAY_MS;

console.log(`[watchdog] Config: AUTO_RESUME_ENABLED=${AUTO_RESUME_ENABLED}, RESUME_DELAY_MS=${RESUME_DELAY_MS}, REARM_WINDOW_MS=${REARM_WINDOW_MS}`);
console.log(`[watchdog] Core-restart resume: CORE_RESUME_ENABLED=${CORE_RESUME_ENABLED}, CORE_RESUME_WINDOW_MS=${CORE_RESUME_WINDOW_MS}, CORE_RESUME_DELAY_MS=${CORE_RESUME_DELAY_MS}`);
console.log(`[watchdog] Direct Control IPs: ${DIRECT_CONTROL_IPS.join(', ')}`);

// ---------------------------------------------------------------------------
// State
// ---------------------------------------------------------------------------
let controlMode          = 'indirect';
let lastAutoResumeTime   = 0;
let pendingResumeTimeout = null;
let lastBugEventTime     = null;
let enabled              = true;

// Resume-after-Core-restart state (1.4.0)
let coreResumeIntentAt      = null;  // ms timestamp of the unpair, or null
let coreResumeTimeout       = null;  // settle timer after the zone reappears
let lastCoreResumeTime      = null;  // ISO time of the last Core-restart resume
let lastCoreResumeResult    = null;  // text outcome of the last attempt

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

/**
 * Called by api/radio.js when a preset is successfully played. The
 * strongest possible Direct Control signal.
 */
function notePresetPlay(presetNumber, stationTitle) {
  controlMode = 'direct';
  console.log(`[watchdog] Direct control (preset ${presetNumber}: ${stationTitle})`);
}

/**
 * Called by roon.js on every zone state transition.
 */
function onZoneTransition(zoneId, prevState, newState, zone, wasRadio) {
  if (zoneId !== KITCHEN_PI_ZONE_ID) return;
  if (!enabled) return;

  // When the zone starts playing, check if a Direct Control surface
  // triggered it. This catches touchscreen play/playpause actions and
  // bridge-originated play commands, putting the watchdog into direct
  // mode so it will protect the stream if the bug fires later.
  // We check on loading->playing rather than stopped->loading because
  // the log tailer needs time to read the touchscreen command before
  // we query it (same polling-delay consideration as the stop path).
  if (newState === 'playing' && prevState === 'loading') {
    handlePlayEvent();
  }

  if (prevState === 'playing' && newState === 'stopped') {
    handleStopEvent(zone, wasRadio);
  }
}

function getStatus() {
  return {
    enabled,
    autoResumeEnabled:  AUTO_RESUME_ENABLED,
    controlMode,
    lastAutoResumeTime,
    lastBugEventTime,
    pendingResume:      pendingResumeTimeout !== null,
    coreResume: {
      enabled:           CORE_RESUME_ENABLED,
      armed:             coreResumeIntentAt !== null,
      windowMs:          CORE_RESUME_WINDOW_MS,
      delayMs:           CORE_RESUME_DELAY_MS,
      lastResumeTime:    lastCoreResumeTime,
      lastResult:        lastCoreResumeResult
    },
    kitchenPiZoneId:    KITCHEN_PI_ZONE_ID,
    kitchenPiOutputId:  KITCHEN_PI_OUTPUT_ID,
    directControlIps:   DIRECT_CONTROL_IPS,
    commandLookbackMs:  COMMAND_LOOKBACK_MS,
    resumeDelayMs:      RESUME_DELAY_MS,
    rearmWindowMs:      REARM_WINDOW_MS
  };
}

// ---------------------------------------------------------------------------
// Detection logic
// ---------------------------------------------------------------------------

// Controls that indicate a play action (used by handlePlayEvent to
// detect Direct Control play commands).
const PLAY_CAUSING_CONTROLS = ['play', 'playpause'];

/**
 * Called when KitchenPi transitions from stopped/paused to loading.
 * Checks whether a Direct Control surface (touchscreen, Arduino via
 * bridge) triggered the play. If so, enters direct mode so the watchdog
 * will protect the stream.
 *
 * This handles the common scenario where someone presses play on the
 * touchscreen without having pressed a preset button first.
 */
function handlePlayEvent() {
  // Check bridge command tracker first (Arduino via bridge routes)
  if (bridgeCommands.isRecent(KITCHEN_PI_ZONE_ID,   COMMAND_LOOKBACK_MS, PLAY_CAUSING_CONTROLS) ||
      bridgeCommands.isRecent(KITCHEN_PI_OUTPUT_ID, COMMAND_LOOKBACK_MS, PLAY_CAUSING_CONTROLS)) {
    if (controlMode !== 'direct') {
      controlMode = 'direct';
      console.log('[watchdog] Direct control (bridge play command)');
    }
    return;
  }

  // Check log for play commands from Direct Control IPs
  const logByZone   = logTail.findRecentCommand(KITCHEN_PI_ZONE_ID,   COMMAND_LOOKBACK_MS, PLAY_CAUSING_CONTROLS);
  const logByOutput = logTail.findRecentCommand(KITCHEN_PI_OUTPUT_ID, COMMAND_LOOKBACK_MS, PLAY_CAUSING_CONTROLS);
  const logEntry    = logByZone || logByOutput;

  if (logEntry) {
    const sourceIp = logEntry.clientIp.split(':')[0];
    if (DIRECT_CONTROL_IPS.includes(sourceIp)) {
      if (controlMode !== 'direct') {
        controlMode = 'direct';
        console.log(`[watchdog] Direct control (play from ${sourceIp})`);
      }
    }
    // Play from an indirect IP — don't change mode
  }
  // No play command found in tracker or log — could be auto-radio,
  // Roon app, or similar. Don't change mode.
}

// Controls that could plausibly cause a zone to transition to stopped.
// Used to filter the command trackers so a recent 'play' command does
// not get mistakenly credited as the cause of a stop event.
const STOP_CAUSING_CONTROLS = ['stop', 'pause', 'playpause'];

function handleStopEvent(zone, wasRadio) {
  // Step 1: did this bridge itself issue a stop-causing command?
  if (bridgeCommands.isRecent(KITCHEN_PI_ZONE_ID,   COMMAND_LOOKBACK_MS, STOP_CAUSING_CONTROLS) ||
      bridgeCommands.isRecent(KITCHEN_PI_OUTPUT_ID, COMMAND_LOOKBACK_MS, STOP_CAUSING_CONTROLS)) {
    if (controlMode !== 'direct') {
      controlMode = 'direct';
      console.log('[watchdog] Direct control (bridge command - Arduino)');
    } else {
      console.log('[watchdog] Stop via bridge (Arduino) - staying in direct');
    }
    return;
  }

  // Step 2/3: does the log show a stop-causing command?
  const logByZone   = logTail.findRecentCommand(KITCHEN_PI_ZONE_ID,   COMMAND_LOOKBACK_MS, STOP_CAUSING_CONTROLS);
  const logByOutput = logTail.findRecentCommand(KITCHEN_PI_OUTPUT_ID, COMMAND_LOOKBACK_MS, STOP_CAUSING_CONTROLS);
  const logEntry    = logByZone || logByOutput;

  if (logEntry) {
    const sourceIp = logEntry.clientIp.split(':')[0];
    if (DIRECT_CONTROL_IPS.includes(sourceIp)) {
      if (controlMode !== 'direct') {
        controlMode = 'direct';
        console.log(`[watchdog] Direct control (log: ${sourceIp} ${logEntry.control})`);
      } else {
        console.log(`[watchdog] Stop via Direct Control surface (${sourceIp}) - staying in direct`);
      }
      return;
    } else {
      console.log(`[watchdog] Indirect Control stop from ${sourceIp} - exiting direct mode`);
      controlMode = 'indirect';
      return;
    }
  }

  // Step 4: only live radio is protected. wasRadio describes the zone while it
  // was still playing; a stopped zone no longer shows what it was.
  if (!wasRadio) {
    console.log('[watchdog] Stop was not live radio (end of queue?) - no action taken');
    return;
  }

  // Step 5: no command found - this is the bug (or an invisible source
  // like the Roon app).
  lastBugEventTime = new Date().toISOString();
  console.log(`[watchdog] *** UNEXPLAINED STOP at ${lastBugEventTime} *** (no command from any client)`);

  if (controlMode !== 'direct') {
    console.log('[watchdog] Not in direct mode - no action taken');
    return;
  }

  // Two unexplained stops within the rearm window = user deliberately
  // stopping via an invisible path (e.g. iPhone Roon app). Give up.
  const now = Date.now();
  if (now - lastAutoResumeTime < REARM_WINDOW_MS) {
    console.log('[watchdog] Second unexplained stop within rearm window - treating as deliberate, exiting direct');
    controlMode = 'indirect';
    if (pendingResumeTimeout) {
      clearTimeout(pendingResumeTimeout);
      pendingResumeTimeout = null;
    }
    return;
  }

  if (!AUTO_RESUME_ENABLED) {
    console.log('[watchdog] AUTO_RESUME_ENABLED=false - diagnostic mode, no resume issued');
    console.log('[watchdog] Capture the RoPieee log now if needed, then manually resume');
    return;
  }

  // A resume may already be pending from an earlier stop in the same burst.
  // Cancel it so only ONE timer is ever live and the resume fires
  // RESUME_DELAY_MS after the most recent stop, i.e. once the stream has
  // stopped flapping. (Without this, the orphaned timer cannot be cleared
  // later because pendingResumeTimeout only tracks the newest one.)
  if (pendingResumeTimeout) {
    clearTimeout(pendingResumeTimeout);
    console.log('[watchdog] Earlier pending resume cancelled - delay restarted');
  }

  console.log(`[watchdog] Auto-resume scheduled in ${RESUME_DELAY_MS}ms`);
  pendingResumeTimeout = setTimeout(attemptResume, RESUME_DELAY_MS);
}

function attemptResume() {
  pendingResumeTimeout = null;

  if (!roonState.transport) {
    console.log('[watchdog] Cannot resume - transport service unavailable');
    return;
  }

  const zone = roonState.transport.zone_by_zone_id(KITCHEN_PI_ZONE_ID);
  if (!zone) {
    console.log('[watchdog] Cannot resume - zone no longer exists');
    return;
  }
  if (zone.state !== 'stopped') {
    console.log(`[watchdog] Resume aborted - zone is now ${zone.state}`);
    return;
  }
  if (controlMode !== 'direct') {
    console.log('[watchdog] Resume aborted - no longer in direct mode');
    return;
  }

  // Re-check the log buffer before resuming. When the stop was first
  // detected, the touchscreen command may not have been read by the
  // log tailer yet (100ms polling delay). By now ~2.5s have passed
  // and any legitimate command will be in the buffer.
  const logByZone   = logTail.findRecentCommand(KITCHEN_PI_ZONE_ID,   COMMAND_LOOKBACK_MS + RESUME_DELAY_MS, STOP_CAUSING_CONTROLS);
  const logByOutput = logTail.findRecentCommand(KITCHEN_PI_OUTPUT_ID, COMMAND_LOOKBACK_MS + RESUME_DELAY_MS, STOP_CAUSING_CONTROLS);
  const lateLogEntry = logByZone || logByOutput;
  if (lateLogEntry) {
    const sourceIp = lateLogEntry.clientIp.split(':')[0];
    console.log(`[watchdog] Resume cancelled - stop command from ${sourceIp} now visible in log`);
    if (DIRECT_CONTROL_IPS.includes(sourceIp)) {
      console.log('[watchdog] Direct Control surface stopped it - staying in direct');
    } else {
      console.log('[watchdog] Indirect Control stopped it - exiting direct mode');
      controlMode = 'indirect';
    }
    return;
  }

  console.log('[watchdog] Auto-resuming KitchenPi');
  lastAutoResumeTime = Date.now();
  bridgeCommands.note(KITCHEN_PI_ZONE_ID, 'play');
  roonState.transport.control(KITCHEN_PI_ZONE_ID, 'play');
}

// ---------------------------------------------------------------------------
// Resume after Roon Core restart (1.4.0)
// ---------------------------------------------------------------------------

function clearCoreResume() {
  coreResumeIntentAt = null;
  if (coreResumeTimeout) {
    clearTimeout(coreResumeTimeout);
    coreResumeTimeout = null;
  }
}

/**
 * Called by roon.js when the Core unpairs, BEFORE it clears its zone map.
 * Decides whether KitchenPi should be resumed once the Core is back.
 */
function onCoreUnpaired() {
  if (!enabled || !AUTO_RESUME_ENABLED || !CORE_RESUME_ENABLED) return;

  const zs = roonState.zoneStates.get(KITCHEN_PI_ZONE_ID);
  // A stop-resume may have been pending when the Core dropped (the Core can
  // report the stop just before it goes). That resume can no longer run
  // (no transport), so carry its intent over instead.
  const hadPendingResume = pendingResumeTimeout !== null;
  if (pendingResumeTimeout) {
    clearTimeout(pendingResumeTimeout);
    pendingResumeTimeout = null;
  }

  // Repeated unpair (Core flapping) before KitchenPi ever reappeared: there is
  // no zone info this time, so keep the intent from the first unpair.
  if (!zs && coreResumeIntentAt !== null) {
    console.log('[watchdog] Core unpaired again before KitchenPi reappeared - keeping resume intent');
    return;
  }

  const wasPlaying = zs && (zs.state === 'playing' || zs.state === 'loading');
  const wasActive  = (zs && zs.isRadio) && (wasPlaying || hadPendingResume);

  if (wasActive) {
    coreResumeIntentAt = Date.now();
    console.log(`[watchdog] Core unpaired while KitchenPi was ${hadPendingResume ? 'stopping (resume pending)' : zs.state} (mode ${controlMode}) - will resume if the Core returns within ${Math.round(CORE_RESUME_WINDOW_MS / 1000)}s`);
  } else {
    clearCoreResume();
    console.log(`[watchdog] Core unpaired - no resume intended (KitchenPi ${zs ? zs.state : 'unknown'}${zs && !zs.isRadio ? ', not radio' : ''})`);
  }
}

/**
 * Called by roon.js when a zone is seen for the first time (startup, or
 * after the Core returns and the zone subscription is rebuilt).
 */
function onZoneAppeared(zoneId, zoneState) {
  if (zoneId !== KITCHEN_PI_ZONE_ID) return;
  if (coreResumeIntentAt === null) return;
  if (!enabled) { clearCoreResume(); return; }

  const age = Date.now() - coreResumeIntentAt;
  if (age > CORE_RESUME_WINDOW_MS) {
    console.log(`[watchdog] KitchenPi back ${Math.round(age / 1000)}s after the Core dropped - outside the ${Math.round(CORE_RESUME_WINDOW_MS / 1000)}s window, not resuming`);
    lastCoreResumeResult = `skipped: back after ${Math.round(age / 1000)}s (window exceeded)`;
    clearCoreResume();
    return;
  }

  if (zoneState === 'playing' || zoneState === 'loading') {
    console.log(`[watchdog] KitchenPi reappeared already ${zoneState} - no Core-restart resume needed`);
    lastCoreResumeResult = `not needed: zone came back ${zoneState}`;
    clearCoreResume();
    return;
  }

  if (coreResumeTimeout) clearTimeout(coreResumeTimeout);
  console.log(`[watchdog] KitchenPi reappeared (${zoneState}) ${Math.round(age / 1000)}s after the Core dropped - resuming in ${CORE_RESUME_DELAY_MS}ms`);
  coreResumeTimeout = setTimeout(attemptCoreResume, CORE_RESUME_DELAY_MS);
}

function attemptCoreResume() {
  coreResumeTimeout = null;
  const intentAt = coreResumeIntentAt;
  coreResumeIntentAt = null;   // one attempt per Core restart

  const fail = (why) => {
    lastCoreResumeResult = `aborted: ${why}`;
    console.log(`[watchdog] Core-restart resume aborted - ${why}`);
  };

  if (intentAt === null)  return fail('intent cleared');
  if (!enabled)           return fail('watchdog disabled');
  if (!roonState.transport)     return fail('transport service unavailable');

  const zone = roonState.transport.zone_by_zone_id(KITCHEN_PI_ZONE_ID);
  if (!zone)                    return fail('zone no longer exists');
  if (zone.state !== 'stopped') return fail(`zone is now ${zone.state}`);

  // A stop from the Arduino/touchscreen in the settle window means "off".
  if (bridgeCommands.isRecent(KITCHEN_PI_ZONE_ID,   CORE_RESUME_DELAY_MS + COMMAND_LOOKBACK_MS, STOP_CAUSING_CONTROLS) ||
      bridgeCommands.isRecent(KITCHEN_PI_OUTPUT_ID, CORE_RESUME_DELAY_MS + COMMAND_LOOKBACK_MS, STOP_CAUSING_CONTROLS)) {
    return fail('stop command from the bridge during the settle delay');
  }

  // A stop from any other client (Roon app, extension) in the settle delay
  // also means "off". Needs the log tailer to have caught up; if it has not,
  // this check simply finds nothing.
  const logStop = logTail.findRecentCommand(KITCHEN_PI_ZONE_ID,   CORE_RESUME_DELAY_MS + COMMAND_LOOKBACK_MS, STOP_CAUSING_CONTROLS) ||
                  logTail.findRecentCommand(KITCHEN_PI_OUTPUT_ID, CORE_RESUME_DELAY_MS + COMMAND_LOOKBACK_MS, STOP_CAUSING_CONTROLS);
  if (logStop) {
    return fail(`stop command from ${logStop.clientIp.split(':')[0]} during the settle delay`);
  }

  console.log('[watchdog] Resuming KitchenPi after Core restart');
  lastCoreResumeTime = new Date().toISOString();
  lastAutoResumeTime = Date.now();
  bridgeCommands.note(KITCHEN_PI_ZONE_ID, 'play');
  roonState.transport.control(KITCHEN_PI_ZONE_ID, 'play');

  // Verify. The queue may not survive a Core restart; if play does nothing
  // we want to know, rather than assume it worked.
  lastCoreResumeResult = 'play sent, awaiting confirmation';
  setTimeout(() => {
    const z = roonState.transport && roonState.transport.zone_by_zone_id(KITCHEN_PI_ZONE_ID);
    const st = z ? z.state : 'missing';
    if (st === 'playing' || st === 'loading') {
      lastCoreResumeResult = `ok: zone ${st} after resume`;
      console.log(`[watchdog] Core-restart resume confirmed - KitchenPi is ${st}`);
    } else {
      lastCoreResumeResult = `FAILED: zone still ${st} 10s after play`;
      console.log(`[watchdog] *** Core-restart resume did NOT start playback - KitchenPi is ${st} (queue may not have survived the restart) ***`);
    }
  }, 10000);
}

// ---------------------------------------------------------------------------
// Runtime enable/disable
// ---------------------------------------------------------------------------
function enable()  { enabled = true;  console.log('[watchdog] Enabled');  }
function disable() {
  enabled = false;
  clearCoreResume();
  if (pendingResumeTimeout) {
    clearTimeout(pendingResumeTimeout);
    pendingResumeTimeout = null;
  }
  console.log('[watchdog] Disabled');
}

module.exports = {
  notePresetPlay,
  onZoneTransition,
  onCoreUnpaired,
  onZoneAppeared,
  getStatus,
  enable,
  disable,
  KITCHEN_PI_ZONE_ID,
  KITCHEN_PI_OUTPUT_ID
};
