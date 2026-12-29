/*
 * ===========================================================================
 * File:        config.js
 * Application: Roon Radio Bridge
 * Author:      Marcus Russell
 * Date:        29 December 2026
 * Version:     1.6.0 (Layer 4)
 *
 * Version comment:
 *   1.6.0 - Added FIRST_GENRE_PRESET.
 *   1.5.1 - Comment only: Core-restart resume no longer needs direct mode
 *           (watchdog.js 1.4.1).
 *   1.5.0 - Added CORE_RESUME_ENABLED, CORE_RESUME_WINDOW_MS and
 *           CORE_RESUME_DELAY_MS for the watchdog's resume-after-Core-restart
 *           feature (watchdog.js 1.4.0).
 *   1.4.0 - Layer 4: configuration via environment variables.
 *
 * Description:
 *   Centralised configuration. All tunable values can be overridden via
 *   environment variables (set in docker-compose.yml and editable through
 *   the Portainer UI). When no env var is set, the baked-in default is
 *   used - these are the same values that worked during native testing.
 *
 *   This lets the same code run unchanged either natively (using defaults)
 *   or in a container (using env vars from the stack).
 * ===========================================================================
 */

function envBool(name, defaultValue) {
  const v = process.env[name];
  if (v === undefined) return defaultValue;
  return v === '1' || v.toLowerCase() === 'true' || v.toLowerCase() === 'yes';
}

function envInt(name, defaultValue) {
  const v = process.env[name];
  if (v === undefined) return defaultValue;
  const n = parseInt(v, 10);
  return Number.isFinite(n) ? n : defaultValue;
}

function envString(name, defaultValue) {
  return process.env[name] !== undefined ? process.env[name] : defaultValue;
}

function envList(name, defaultValue) {
  const v = process.env[name];
  if (v === undefined) return defaultValue;
  return v.split(',').map(s => s.trim()).filter(Boolean);
}

module.exports = {
  // HTTP port the bridge listens on
  PORT: envInt('BRIDGE_PORT', 33262),

  // Presets from this number up can hold a genre as well as a station.
  // 1 = all of them; 13 or more = none.
  FIRST_GENRE_PRESET: envInt('FIRST_GENRE_PRESET', 11),

  // KitchenPi zone/output IDs
  KITCHEN_PI_ZONE_ID:   envString('KITCHEN_PI_ZONE_ID',   '16012544785f8b36a95b4cf93ed846179af7'),
  KITCHEN_PI_OUTPUT_ID: envString('KITCHEN_PI_OUTPUT_ID', '17012544785f8b36a95b4cf93ed846179af7'),

  // Direct Control IP whitelist - sources whose commands keep/put the
  // watchdog in direct mode. Comma-separated in env var form.
  DIRECT_CONTROL_IPS: envList('DIRECT_CONTROL_IPS', [
    '192.168.1.103',  // WWMS (bridge itself)
    '192.168.1.176'   // RoPieee touchscreen
  ]),

  // Watchdog behaviour
  AUTO_RESUME_ENABLED: envBool('AUTO_RESUME_ENABLED', false),
  RESUME_DELAY_MS:     envInt ('RESUME_DELAY_MS',     2500),
  COMMAND_LOOKBACK_MS: envInt ('COMMAND_LOOKBACK_MS', 3000),
  REARM_WINDOW_MS:     envInt ('REARM_WINDOW_MS',     30000),

  // Resume-after-Core-restart. If the Roon Core goes away while KitchenPi is
  // playing radio (e.g. a Roon update restarts it), resume
  // playback once the Core is back and the zone has reappeared.
  // Only active when AUTO_RESUME_ENABLED is also true.
  CORE_RESUME_ENABLED:   envBool('CORE_RESUME_ENABLED',   true),
  // Give up if the Core takes longer than this to come back (default 15 min),
  // so a ROCK that is off overnight never starts the radio at 3 am.
  CORE_RESUME_WINDOW_MS: envInt ('CORE_RESUME_WINDOW_MS', 900000),
  // Settle time between the zone reappearing and the play command.
  CORE_RESUME_DELAY_MS:  envInt ('CORE_RESUME_DELAY_MS',  5000),

  // Log tailer
  LOG_PATH:             envString('LOG_PATH', '/mnt/rock-logs/RoonServer/Logs/RoonServer_log.txt'),
  LOG_POLL_INTERVAL_MS: envInt('LOG_POLL_INTERVAL_MS', 100),
  LOG_BUFFER_WINDOW_MS: envInt('LOG_BUFFER_WINDOW_MS', 60000)
};
