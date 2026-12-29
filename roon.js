/*
 * ===========================================================================
 * File:        roon.js
 * Application: Roon Radio Bridge
 * Author:      Marcus Russell
 * Date:        29 December 2026
 * Version:     1.2.0
 *
 * Version comment:
 *   1.2.0 - 12 presets (was 10). Presets from FIRST_GENRE_PRESET (default 11)
 *           up also offer genres. The settings screen is split into
 *           collapsible groups, as Roon has no scrolling option for it.
 *         - Tell the watchdog whether live radio was playing before a stop.
 *   1.1.0 - Tell the watchdog when the Core unpairs and when a zone first
 *           appears (new or after a re-pair), so it can resume KitchenPi
 *           after a Core restart. Zones that reappear after a re-pair have
 *           no previous state, so they never produced a transition before.
 *   1.0.0 - Initial version.
 *
 * Description:
 *   Roon API connection management. Handles core pairing, the transport
 *   zone subscription, and the settings service used to configure radio
 *   presets via the Roon UI.
 *
 *   Exposes a shared `state` object used by the HTTP route handlers under
 *   ./api/. State includes the paired core, the transport and browse
 *   services, the current preset configuration, the fetched station list,
 *   and a zoneStates Map that tracks the current state of every zone.
 *
 *   The zoneStates tracker is the foundation for the future watchdog
 *   module (Layer 3). It maintains per-zone state, previous state, and
 *   whether the zone is playing live radio, so the watchdog can later
 *   detect unexpected transitions from playing -> stopped.
 * ===========================================================================
 */

const RoonApi          = require('node-roon-api');
const RoonApiTransport = require('node-roon-api-transport');
const RoonApiBrowse    = require('node-roon-api-browse');
const RoonApiStatus    = require('node-roon-api-status');
const RoonApiSettings  = require('node-roon-api-settings');

const genres           = require('./api/genres');
const config           = require('./config');

const NO_PRESET_VALUE = 'None (disabled)';
const NUM_PRESETS     = 12;
const PRESETS_PER_GROUP = 5;   // settings screen: 1-5, 6-10, 11-12

// ---------------------------------------------------------------------------
// Shared state exposed to API route handlers
// ---------------------------------------------------------------------------
const state = {
  core:        null,
  browser:     null,
  transport:   null,
  presets:     null,
  stationList: [],
  genreList:   [],
  // zone_id -> { state, prevState, isRadio, displayName, nowPlaying, lastChange }
  zoneStates:  new Map()
};

// Default preset configuration (empty slots — user configures via Roon UI)
const defaultPresets = {};
for (let i = 1; i <= NUM_PRESETS; i++) {
  defaultPresets[`preset_${i}`] = NO_PRESET_VALUE;
}

// ---------------------------------------------------------------------------
// Roon extension definition
// ---------------------------------------------------------------------------
const roon = new RoonApi({
  extension_id:    'marcus.roon-radio-bridge',
  display_name:    'Roon Radio Bridge',
  display_version: '1.0.0',
  publisher:       'Marcus Russell',
  email:           'marcus@glebelands.com',
  log_level:       'none',

  core_paired: (core) => {
    state.core      = core;
    state.transport = core.services.RoonApiTransport;
    state.browser   = core.services.RoonApiBrowse;

    console.log(`[roon] Paired with core: ${core.display_name} (${core.core_id})`);

    // Subscribe to zone updates. This populates the zone state tracker
    // and is the hook point for the future watchdog module.
    state.transport.subscribe_zones((cmd, data) => {
      handleZoneUpdate(cmd, data);
    });
  },

  core_unpaired: (core) => {
    console.log(`[roon] Unpaired from core: ${core.display_name}`);
    // Must run BEFORE zoneStates is cleared: the watchdog needs the last
    // known KitchenPi state to decide whether to resume after the re-pair.
    notifyWatchdog('onCoreUnpaired');
    state.core      = null;
    state.transport = null;
    state.browser   = null;
    state.zoneStates.clear();
  }
});

// Load saved preset configuration from Roon's config store
// The defaults fill in any preset the saved file does not have yet (11 and 12
// on the first run after the upgrade from 10); saved presets are untouched.
state.presets = { ...defaultPresets, ...roon.load_config('settings') };

// ---------------------------------------------------------------------------
// Status service (visible in Roon Settings > Extensions)
// ---------------------------------------------------------------------------
const svcStatus = new RoonApiStatus(roon);

// ---------------------------------------------------------------------------
// Settings service (preset configuration via Roon UI)
// ---------------------------------------------------------------------------
const svcSettings = new RoonApiSettings(roon, {
  get_settings: (cb) => {
    fetchStationList(() => {
      fetchGenreList(() => cb(makeLayout(state.presets)));
    });
  },
  save_settings: (req, isdryrun, settings) => {
    const l = makeLayout(settings.values);
    req.send_complete(l.has_error ? 'NotValid' : 'Success', { settings: l });
    if (!isdryrun && !l.has_error) {
      state.presets = l.values;
      svcSettings.update_settings(l);
      roon.save_config('settings', state.presets);
      console.log('[roon] Preset configuration saved');
    }
  }
});

// Build the settings dialog layout shown in the Roon UI
function makeLayout(settings) {
  const l = {
    values:    settings,
    layout:    [],
    has_error: false
  };
  for (let first = 1; first <= NUM_PRESETS; first += PRESETS_PER_GROUP) {
    const last  = Math.min(first + PRESETS_PER_GROUP - 1, NUM_PRESETS);
    const items = [];
    for (let i = first; i <= last; i++) {
      items.push({
        type:    'dropdown',
        title:   `Preset ${i}`,
        values:  presetChoices(i),
        setting: `preset_${i}`
      });
    }
    l.layout.push({
      type:        'group',
      title:       `Presets ${first} to ${last}`,
      collapsable: true,   // Roon's spelling
      items
    });
  }
  return l;
}

// Choices for one preset. Genres are listed first where they are offered.
// The other presets show stations only, to keep their lists short.
function presetChoices(presetNumber) {
  if (presetNumber < config.FIRST_GENRE_PRESET) return state.stationList;
  const [none, ...stations] = state.stationList;
  return [none, ...state.genreList, ...stations];
}

// Fetch the genres for the settings UI. If this fails the screen still opens,
// using the list from last time (or stations only).
function fetchGenreList(cb) {
  if (!state.browser) return cb();
  genres.listGenrePresets(state.browser)
    .then((list) => { state.genreList = list.map(g => ({ title: g, value: g })); })
    .catch((err) => console.log(`[roon] genre list error: ${err.message}`))
    .then(cb);
}

// Fetch the list of available internet radio stations from Roon,
// used to populate the dropdowns in the settings UI.
function fetchStationList(cb) {
  if (!state.browser) {
    state.stationList = [{ title: NO_PRESET_VALUE, value: NO_PRESET_VALUE }];
    cb && cb();
    return;
  }
  const opts = { hierarchy: 'internet_radio', pop_all: true };
  state.browser.browse(opts, (err) => {
    if (err) {
      console.log('[roon] station list browse error:', err);
      cb && cb();
      return;
    }
    state.browser.load(opts, (err, r) => {
      if (err) {
        console.log('[roon] station list load error:', err);
        cb && cb();
        return;
      }
      state.stationList = [{ title: NO_PRESET_VALUE, value: NO_PRESET_VALUE }]
        .concat(r.items.map(item => ({ title: item.title, value: item.title })));
      cb && cb();
    });
  });
}

// ---------------------------------------------------------------------------
// Zone state tracking
//
// Maintains a map of zone_id -> state info, updated on every Roon zone
// change notification. Logs state transitions to the console for
// diagnostics. In Layer 3 the watchdog module will consume transitions
// from this map to detect unexpected stops of live radio streams.
// ---------------------------------------------------------------------------
function handleZoneUpdate(cmd, data) {
  if (cmd === 'Subscribed') {
    for (const zone of data.zones) {
      updateZoneState(zone);
    }
  } else if (cmd === 'Changed') {
    if (data.zones_added) {
      for (const zone of data.zones_added) updateZoneState(zone);
    }
    if (data.zones_changed) {
      for (const zone of data.zones_changed) updateZoneState(zone);
    }
    if (data.zones_removed) {
      for (const zoneId of data.zones_removed) state.zoneStates.delete(zoneId);
    }
  }
}

function updateZoneState(zone) {
  const prev = state.zoneStates.get(zone.zone_id);
  const isRadio = zone.is_seek_allowed === false;
  const nowPlaying = zone.now_playing && zone.now_playing.one_line
                     ? zone.now_playing.one_line.line1
                     : null;

  const current = {
    state:       zone.state,
    prevState:   prev ? prev.state : null,
    isRadio:     isRadio,
    displayName: zone.display_name,
    nowPlaying:  nowPlaying,
    lastChange:  Date.now()
  };
  state.zoneStates.set(zone.zone_id, current);

  // First sight of this zone (startup, or re-pair after the Core came back).
  // There is no previous state, so no transition is logged below.
  if (!prev) {
    notifyWatchdog('onZoneAppeared', zone.zone_id, current.state);
  }

  // Log state transitions for diagnostics
  if (prev && prev.state !== current.state) {
    const radioTag = isRadio ? ' (radio)' : '';
    console.log(`[zone] ${current.displayName}: ${prev.state} -> ${current.state}${radioTag}`);

    // Notify the watchdog (Layer 3). Lazy-require to avoid circular
    // dependency at module load time.
    try {
      const watchdog = require('./watchdog');
      watchdog.onZoneTransition(zone.zone_id, prev.state, current.state, zone, prev.isRadio);
    } catch (err) {
      // Watchdog module not available - no-op
    }
  }
}

// Call a watchdog hook. Lazy-require to avoid a circular dependency at module
// load time. Errors are logged (not swallowed) so a watchdog bug is visible.
function notifyWatchdog(hook, ...args) {
  try {
    const watchdog = require('./watchdog');
    watchdog[hook](...args);
  } catch (err) {
    console.log(`[roon] watchdog.${hook} failed: ${err.message}`);
  }
}

// ---------------------------------------------------------------------------
// Initialise services and start discovery
// ---------------------------------------------------------------------------
roon.init_services({
  required_services: [ RoonApiTransport, RoonApiBrowse ],
  provided_services: [ svcStatus, svcSettings ]
});

svcStatus.set_status('Starting...', false);

function start() {
  roon.start_discovery();
  svcStatus.set_status('Extension running', false);
  console.log('[roon] Discovery started');
}

module.exports = {
  start,
  state,
  NO_PRESET_VALUE
};
