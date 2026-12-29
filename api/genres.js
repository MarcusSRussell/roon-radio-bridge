/*
 * ===========================================================================
 * File:        api/genres.js
 * Application: Roon Radio Bridge
 * Author:      Marcus Russell
 * Date:        29 December 2026
 * Version:     1.0.0
 *
 * Version comment:
 *   1.0.0 - New file. Lets a preset hold a genre as well as a radio station.
 *
 * Description:
 *   Lists and plays Roon genres through the Browse API.
 *
 *   A genre preset is stored as "Genre: <name>" (e.g. "Genre: Jazz") so it
 *   can never be confused with a radio station title.
 *
 *   Roon has no single "play genre" call. The steps are the same as in the
 *   Roon app, one browse level at a time:
 *
 *     Genres > Jazz > Play Genre > Shuffle
 *
 *   Only top-level genres are offered (Jazz, not its sub-genre Bebop).
 * ===========================================================================
 */

const GENRE_PREFIX = 'Genre: ';
const HIERARCHY    = 'genres';
const PAGE_SIZE    = 100;   // Roon returns at most 100 items by default

function isGenrePreset(value) {
  return typeof value === 'string' && value.startsWith(GENRE_PREFIX);
}

// ---------------------------------------------------------------------------
// Promise wrappers round the callback-style Browse API
// ---------------------------------------------------------------------------
function browse(browser, opts) {
  return new Promise((resolve, reject) => {
    browser.browse(opts, (err, r) => {
      if (err) return reject(new Error(`browse failed: ${err}`));
      // Roon can answer "Success" but carry an error message for the user
      if (r && r.action === 'message' && r.is_error) return reject(new Error(r.message));
      resolve(r);
    });
  });
}

// Load every item at the current level, a page at a time
async function loadAll(browser, session) {
  const items = [];
  for (;;) {
    const r = await new Promise((resolve, reject) => {
      browser.load(
        { hierarchy: HIERARCHY, multi_session_key: session, offset: items.length, count: PAGE_SIZE },
        (err, body) => err ? reject(new Error(`load failed: ${err}`)) : resolve(body)
      );
    });
    items.push(...r.items);
    if (r.items.length === 0 || items.length >= r.list.count) return items;
  }
}

async function loadTopLevel(browser, session) {
  await browse(browser, { hierarchy: HIERARCHY, multi_session_key: session, pop_all: true });
  return loadAll(browser, session);
}

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

/** Top-level genre presets for the settings screen, e.g. ["Genre: Jazz", ...] */
async function listGenrePresets(browser) {
  const items = await loadTopLevel(browser, 'settings');
  return items
    .filter(i => i.item_key && i.hint !== 'header')
    .map(i => GENRE_PREFIX + i.title);
}

/**
 * Shuffle a genre on an output. Resolves with the matched genre item, or null
 * if there is no such genre. Rejects if Roon refuses any of the steps.
 */
async function playGenrePreset(browser, presetValue, outputId) {
  const name = presetValue.slice(GENRE_PREFIX.length);
  // One browse session per output, so two controllers cannot disturb each other
  const session = outputId;
  const open = (item) => browse(browser, {
    hierarchy: HIERARCHY, multi_session_key: session,
    item_key: item.item_key, zone_or_output_id: outputId
  });

  const genre = (await loadTopLevel(browser, session)).find(i => i.title === name);
  if (!genre) return null;

  await open(genre);
  const playGenre = (await loadAll(browser, session)).find(i => i.hint === 'action_list');
  if (!playGenre) throw new Error(`Roon offers no play option for genre "${name}"`);

  await open(playGenre);
  const actions = await loadAll(browser, session);
  const shuffle = actions.find(i => i.title === 'Shuffle') ||
                  actions.find(i => i.title === 'Play Now');
  if (!shuffle) {
    throw new Error(`No Shuffle action for genre "${name}" (Roon offers: ${actions.map(i => i.title).join(', ')})`);
  }

  await open(shuffle);
  return genre;
}

module.exports = { isGenrePreset, listGenrePresets, playGenrePreset };
