/*
 * ===========================================================================
 * File:        api/radio.js
 * Application: Roon Radio Bridge
 * Author:      Marcus Russell
 * Date:        29 December 2026
 * Version:     1.1.0
 *
 * Version comment:
 *   1.1.0 - A preset can hold a genre (see api/genres.js) as well as a
 *           station; the URL is the same for both.
 *         - Only a preset played on KitchenPi puts the watchdog into direct
 *           mode. Before, a preset played on any output did.
 *         - Each output has its own browse session, so two controllers
 *           pressing presets together cannot disturb each other.
 *   1.0.0 - Original version.
 *
 * Description:
 *   HTTP route handler for preset selection (radio station or genre).
 *
 *   Two modes are supported, matching the original bridge behaviour:
 *
 *     1. By preset number:
 *          /roonAPI/getInternetRadios?preset=N&outputId=...
 *        Plays the station or genre currently configured as preset N in the
 *        extension settings (Roon Settings > Extensions > Roon Radio
 *        Bridge).
 *
 *     2. By search string:
 *          /roonAPI/getInternetRadios?toSearch=NAME&outputId=...
 *        Plays the station whose title matches NAME exactly.
 *
 *   The playback is triggered by browsing the internet radio hierarchy,
 *   matching the station title, then browsing into the matched item with
 *   the target output ID attached — Roon interprets this as a play
 *   request on that zone.
 * ===========================================================================
 */

const { state, NO_PRESET_VALUE } = require('../roon');
const watchdog                   = require('../watchdog');
const bridgeCommands             = require('../bridgeCommands');
const genres                     = require('./genres');

// Preset-initiated play: tell the watchdog, but only if it was KitchenPi.
// The watchdog looks after that zone alone, so a preset played on another
// output (e.g. the preamp's endpoint) must not change its mode.
function notePreset(outputId, presetNumber, title) {
  // Recorded so any state change that follows is attributed to the bridge
  bridgeCommands.note(outputId, 'play');
  if (outputId === watchdog.KITCHEN_PI_OUTPUT_ID) {
    watchdog.notePresetPlay(presetNumber, title);
  }
}

function getInternetRadios(req, res) {
  if (!state.transport || !state.browser) {
    return res.status(503).send({ error: 'Not paired with Roon core' });
  }

  const outputId      = req.query.outputId;
  const presetNumber  = req.query.preset;
  const searchInput   = req.query.toSearch;

  const zone = state.transport.zone_by_output_id(outputId);
  if (!zone) {
    return res.send({ list: `Output ID ${outputId} Invalid` });
  }

  // Determine which station title to look for
  let targetStation;
  if (presetNumber !== undefined && presetNumber !== '') {
    const presetKey = `preset_${presetNumber}`;
    targetStation = state.presets[presetKey];
    if (!targetStation || targetStation === NO_PRESET_VALUE) {
      console.log(`[radio] preset ${presetNumber} is not set`);
      return res.send({ list: `Preset ${presetNumber} is not set` });
    }
  } else if (searchInput) {
    targetStation = searchInput;
  } else {
    return res.status(400).send({ error: 'Must provide preset or toSearch parameter' });
  }

  // Genre preset: handled by api/genres.js. Only presets can hold a genre.
  if (presetNumber && genres.isGenrePreset(targetStation)) {
    genres.playGenrePreset(state.browser, targetStation, outputId)
      .then((genre) => {
        if (!genre) {
          console.log(`[radio] not found: "${targetStation}"`);
          return res.send({ list: `Not found: ${targetStation}` });
        }
        console.log(`[radio] playing "${targetStation}" on ${zone.display_name}`);
        notePreset(outputId, presetNumber, targetStation);
        res.send({ list: [genre] });
      })
      .catch((err) => {
        console.log(`[radio] genre error: ${err.message}`);
        res.status(500).send({ error: `Genre failed: ${err.message}` });
      });
    return;
  }

  // Browse the internet radio hierarchy to get the station list
  const session    = { hierarchy: 'internet_radio', multi_session_key: outputId };
  const browseOpts = { ...session, pop_all: true };
  state.browser.browse(browseOpts, (err) => {
    if (err) {
      console.log('[radio] browse error:', err);
      return res.status(500).send({ error: 'Browse failed' });
    }
    state.browser.load(session, (err, r) => {
      if (err) {
        console.log('[radio] load error:', err);
        return res.status(500).send({ error: 'Load failed' });
      }

      // Find the matching station by title
      const match = r.items.find(item => item.title === targetStation);
      if (!match) {
        console.log(`[radio] station not found: "${targetStation}"`);
        return res.send({ list: `Station not found: ${targetStation}` });
      }

      console.log(`[radio] playing "${targetStation}" on ${zone.display_name}`);

      // Drill into the matched station with the target output ID to
      // trigger playback on that zone.
      const playOpts = {
        ...session,
        item_key:          match.item_key,
        zone_or_output_id: outputId
      };
      state.browser.browse(playOpts, (err) => {
        if (err) {
          console.log('[radio] play-browse error:', err);
          return res.status(500).send({ error: 'Play failed' });
        }
        // Preset-initiated play: put the watchdog into direct control mode.
        // Only triggered when called with ?preset=N (not ?toSearch=), since
        // only preset selection represents a deliberate handover to the
        // Direct Control hardware surface.
        if (presetNumber !== undefined && presetNumber !== '') {
          notePreset(outputId, presetNumber, targetStation);
        }
        res.send({ list: [match] });
      });
    });
  });
}

module.exports = {
  getInternetRadios
};
