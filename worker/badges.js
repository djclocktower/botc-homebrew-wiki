/* The wiki's badges: what earns each one, and the counting. Giving, messages
   and the dashboard are in worker.js ("badges").

   `steps` is the count for each level (a badge with one step has gold alone)
   and `text` is the condition, which is ALSO drawn on the picture: after
   changing a word or a number here (no apostrophes: the font has none), run
   migration/make-badges.py, raise BADGE_ART_V and commit. `manual` ones are
   only ever given by an admin; the rest are given by awardBadges(). */
export const BADGE_LEVELS = ['bronze', 'silver', 'gold'];   // stored as 1, 2, 3
// Raised whenever the committed pictures change, since they are cached for good.
export const BADGE_ART_V = 4;

// (id, name, colour, steps, text): three steps and three lines, or one of each.
function badge(id, name, colour, steps, text, more) {
  const levels = steps.length === 1 ? ['gold'] : BADGE_LEVELS;
  const by = list => Object.fromEntries(levels.map((l, i) => [l, list[i]]));
  return { id, name, colour, steps: by(steps), text: by(text), ...more };
}
const EVENT = { event: true };     // reported by the reader's browser (/api/badge-event)
const MANUAL = { manual: true };

export const BADGES = [
  // making things
  badge('almanac', 'Almanac', 'purple', [1, 25, 50], ['Publish a complete character', 'Publish 25 complete characters', 'Publish 50 complete characters']),
  badge('full-bag', 'Full Bag', 'brown', [4, 6, 7], ['Publish 4 character types', 'Publish 6 character types', 'Publish all 7 character types']),
  badge('town-square', 'Town Square', 'blue', [13, 25, 50], ['Publish 13 Townsfolk', 'Publish 25 Townsfolk', 'Publish 50 Townsfolk']),
  badge('demon-lord', 'Demon Lord', 'red', [5, 10, 25], ['Publish 5 Demons', 'Publish 10 Demons', 'Publish 25 Demons']),
  badge('two-faced', 'Two-Faced', 'red', [1, 5, 10], ['Give a Traveller good and evil art', 'Give 5 Travellers good and evil art', 'Give 10 Travellers good and evil art']),
  badge('wordsmith', 'Wordsmith', 'blue', [1, 5, 10], ['Write an ability under 40 letters', 'Write 5 abilities under 40 letters', 'Write 10 abilities under 40 letters']),
  badge('scriptwriter', 'Scriptwriter', 'blue', [1, 3, 5], ['Publish a script', 'Publish 3 scripts', 'Publish 5 scripts']),
  badge('showman', 'Showman', 'purple', [1, 3, 5], ['Publish a fancy script', 'Publish 3 fancy scripts', 'Publish 5 fancy scripts']),
  badge('teensy', 'Teensy', 'green', [1, 3, 5], ['Publish a script for Teensyville', 'Publish 3 scripts for Teensyville', 'Publish 5 scripts for Teensyville']),
  badge('collector', 'Collector', 'purple', [1, 3, 5], ['Publish a collection', 'Publish 3 collections', 'Publish 5 collections']),
  badge('scholar', 'Scholar', 'green', [1, 5, 10], ['Publish an article', 'Publish 5 articles', 'Publish 10 articles']),
  badge('editor', 'Editor', 'brown', [25, 50, 100], ['Make 25 edits', 'Make 50 edits', 'Make 100 edits']),
  badge('icon-smith', 'Icon Smith', 'brown', [1, 10, 25], ['Make an icon in Icon Forge', 'Make 10 icons in Icon Forge', 'Make 25 icons in Icon Forge'], EVENT),
  badge('gallerist', 'Gallerist', 'red', [1], ['Run an icon gallery']),
  // other people
  badge('curata', 'Curata', 'red', [1, 5, 10], ['Own a Curata character', 'Own 5 Curata characters', 'Own 10 Curata characters']),
  badge('helping-hand', 'Helping Hand', 'blue', [1, 10, 25], ['Edit a page you did not make', 'Edit 10 pages you did not make', 'Edit 25 pages you did not make']),
  badge('good-advice', 'Good Advice', 'green', [1, 5, 10], ['Have a suggestion approved', 'Have 5 suggestions approved', 'Have 10 suggestions approved']),
  badge('tagger', 'Tagger', 'brown', [10, 25, 50], ['Tag 10 untagged characters', 'Tag 25 untagged characters', 'Tag 50 untagged characters']),
  badge('matchmaker', 'Matchmaker', 'red', [1, 5, 10], ['Jinx a character you did not make', 'Jinx 5 characters you did not make', 'Jinx 10 characters you did not make']),
  badge('ensemble', 'Ensemble', 'blue', [1, 5, 10], ['Be on a script by someone else', 'Be on 5 scripts by other people', 'Be on 10 scripts by other people']),
  badge('chatterbox', 'Chatterbox', 'green', [10, 25, 50], ['Leave 10 comments', 'Leave 25 comments', 'Leave 50 comments']),
  badge('talk-of-the-town', 'Talk of the Town', 'brown', [5, 10, 25], ['Get 5 comments on one page', 'Get 10 comments on one page', 'Get 25 comments on one page']),
  badge('beloved', 'Beloved', 'red', [10, 50, 100], ['Be saved by 10 people', 'Be saved by 50 people', 'Be saved by 100 people']),
  badge('crowd-pleaser', 'Crowd Pleaser', 'purple', [1000, 10000, 50000], ['Get 1,000 views', 'Get 10,000 views', 'Get 50,000 views']),
  // silly
  badge('regular', 'Regular', 'brown', [10, 25, 50], ['Visit All Characters 10 times', 'Visit All Characters 25 times', 'Visit All Characters 50 times'], EVENT),
  badge('gambler', 'Gambler', 'green', [10, 25, 50], ['Press Random Character 10 times', 'Press Random Character 25 times', 'Press Random Character 50 times'], EVENT),
  badge('hoarder', 'Hoarder', 'brown', [10, 25, 50], ['Have 10 drafts at once', 'Have 25 drafts at once', 'Have 50 drafts at once']),
  badge('necromancer', 'Necromancer', 'purple', [1, 5, 10], ['Edit a page untouched for a year', 'Edit 5 pages untouched for a year', 'Edit 10 pages untouched for a year']),
  badge('birthday', 'Birthday', 'red', [1, 2, 3], ['Be a member for a year', 'Be a member for 2 years', 'Be a member for 3 years']),
  badge('night-owl', 'Night Owl', 'blue', [1], ['Save a page at 3 in the morning']),
  badge('lost', 'Lost', 'green', [1], ['Find a page that does not exist'], EVENT),
  badge('nothing-left', 'Nothing Left', 'green', [1], ['Strike out every filter at once'], EVENT),
  // given by an admin
  badge('contest-winner', 'Contest Winner', 'purple', [3, 2, 1], ['Come third in a contest', 'Come second in a contest', 'Win a contest'], MANUAL),
  badge('bug-hunter', 'Bug Hunter', 'green', [1, 5, 10], ['Report a bug', 'Report 5 bugs', 'Report 10 bugs'], MANUAL),
  badge('founder', 'Founder', 'brown', [1], ['Be here from the start'], MANUAL)
];
export const AUTO_BADGES = BADGES.filter(b => !b.manual);
export const badgeDef = id => BADGES.find(b => b.id === id) || null;
export const autoBadge = id => AUTO_BADGES.find(b => b.id === id) || null;

// What a save by each kind of page's editor could have earned. The ones about
// other people's doings (views, saves, comments received, being on somebody's
// script), the galleries and birthdays wait for the nightly pass.
export const SAVE_BADGES = {
  character: ['almanac', 'full-bag', 'town-square', 'demon-lord', 'two-faced', 'wordsmith', 'curata', 'matchmaker', 'editor', 'helping-hand', 'hoarder'],
  script: ['scriptwriter', 'showman', 'teensy', 'editor', 'helping-hand', 'hoarder'],
  collection: ['collector', 'editor', 'helping-hand', 'hoarder'],
  wikipage: ['scholar', 'editor', 'hoarder']
};

// The level (0-3) a count has reached.
export function levelFor(b, n) {
  let level = 0;
  BADGE_LEVELS.forEach((l, i) => { if (b.steps[l] && n >= b.steps[l]) level = i + 1; });
  return level;
}

// The script page's own cut for "Teensyville" (scripts.html).
const TEENSY_MAX = 15;
const TYPES = ['townsfolk', 'outsider', 'minion', 'demon', 'traveller', 'fabled', 'loric'];

/* How far each account has got: Map(userId -> {badgeId: count}).
   `userId` counts one account and `only` (badge ids) skips the rest, which is
   what a save asks for; neither, and it is the nightly pass over everybody.
   deps: parseData(row), lendCurata(chars) (a Curata collection's mark reaches
   its characters), isCurata(d), isPartial(d), isFancy(theme, slug),
   goodAndEvil(d), articleSQL, galleryTeam(). */
export async function countBadges(env, deps, { userId = null, only = null } = {}) {
  const out = new Map();
  const add = (id, badge, n) => {
    if (id == null || !n) return;
    const key = Number(id);
    if (!out.has(key)) out.set(key, {});
    out.get(key)[badge] = (out.get(key)[badge] || 0) + Number(n);
  };
  const want = (...ids) => !only || ids.some(id => only.includes(id));
  const one = userId != null;
  const mine = one ? [userId] : [];
  const who = col => (one ? col + '=?' : col + ' IS NOT NULL');
  // A table nobody has needed yet holds nothing to count.
  const all = async (sql, ...binds) => {
    try { return (await env.DB.prepare(sql).bind(...binds).all()).results || []; }
    catch (e) { if (/no such table/i.test(String((e && e.message) || e))) return []; throw e; }
  };
  // One query giving user_id and n.
  const jobs = [];
  const tally = (id, sql, ...binds) => { if (want(id)) jobs.push(all(sql, ...binds).then(rows => rows.forEach(r => add(r.user_id, id, r.n)))); };
  const PAGES = "('character','script','collection','wikipage')";
  // Whose page `x` (entity_type, slug) is, as p.owner_id; published ones only.
  const OWNED = `(SELECT 'character' AS t, slug, owner_id FROM characters WHERE status='published'
     UNION ALL SELECT 'script', slug, owner_id FROM scripts WHERE status='published'
     UNION ALL SELECT 'collection', slug, owner_id FROM collections WHERE status='published')`;

  tally('chatterbox', `SELECT user_id, COUNT(*) AS n FROM comments WHERE status='visible' AND ${who('user_id')} GROUP BY user_id`, ...mine);
  // One page saved ten times in a day is one edit.
  tally('editor', `SELECT user_id, COUNT(DISTINCT entity_type || ' ' || entity_slug || ' ' || date(ts)) AS n FROM activity_log
     WHERE action='update' AND entity_type IN ${PAGES} AND ${who('user_id')} GROUP BY user_id`, ...mine);
  // Somebody else's page: not theirs now, and not one they made and handed over.
  tally('helping-hand', `WITH edited AS (SELECT DISTINCT user_id, entity_type, entity_slug FROM activity_log
                      WHERE action='update' AND entity_type IN ${PAGES} AND ${who('user_id')}),
          made AS (SELECT DISTINCT user_id, entity_type, entity_slug FROM activity_log WHERE action='create' AND ${who('user_id')})
     SELECT e.user_id, COUNT(*) AS n FROM edited e
       LEFT JOIN characters c ON e.entity_type='character' AND c.slug=e.entity_slug
       LEFT JOIN scripts s ON e.entity_type='script' AND s.slug=e.entity_slug
       LEFT JOIN collections k ON e.entity_type='collection' AND k.slug=e.entity_slug
       LEFT JOIN made m ON m.user_id=e.user_id AND m.entity_type=e.entity_type AND m.entity_slug=e.entity_slug
      WHERE m.user_id IS NULL AND (c.slug IS NOT NULL OR s.slug IS NOT NULL OR k.slug IS NOT NULL)
        AND COALESCE(c.owner_id, s.owner_id, k.owner_id, 0) <> e.user_id
      GROUP BY e.user_id`, ...mine, ...mine);
  tally('good-advice', `SELECT user_id, COUNT(*) AS n FROM suggestions WHERE status='approved' AND ${who('user_id')} GROUP BY user_id`, ...mine);
  tally('collector', `SELECT owner_id AS user_id, COUNT(*) AS n FROM collections WHERE status='published' AND ${who('owner_id')} GROUP BY owner_id`, ...mine);
  tally('scholar', `SELECT owner_id AS user_id, COUNT(*) AS n FROM pages WHERE status='published' AND ${deps.articleSQL} AND ${who('owner_id')} GROUP BY owner_id`, ...mine);
  for (const t of ['characters', 'scripts', 'collections', 'pages']) {
    tally('hoarder', `SELECT owner_id AS user_id, COUNT(*) AS n FROM ${t} WHERE status='draft' AND ${who('owner_id')} GROUP BY owner_id`, ...mine);
  }
  if (!one) {
    tally('birthday', "SELECT id AS user_id, CAST((julianday('now') - julianday(created_at)) / 365.25 AS INTEGER) AS n FROM users");
    // One reader is one, however many of the pages they saved.
    tally('beloved', `SELECT p.owner_id AS user_id, COUNT(DISTINCT f.user_id) AS n FROM favorites f
       JOIN ${OWNED} p ON p.t=f.entity_type AND p.slug=f.slug WHERE p.owner_id<>f.user_id GROUP BY p.owner_id`);
    // page_views is kept for 180 days, so this is the last half year's.
    tally('crowd-pleaser', `WITH v AS (SELECT entity_type, slug, SUM(n) AS n FROM page_views GROUP BY entity_type, slug)
       SELECT p.owner_id AS user_id, SUM(v.n) AS n FROM v JOIN ${OWNED} p ON p.t=v.entity_type AND p.slug=v.slug
        WHERE p.owner_id IS NOT NULL GROUP BY p.owner_id`);
    tally('talk-of-the-town', `WITH c AS (SELECT p.owner_id AS user_id, COUNT(*) AS n FROM comments m
       JOIN ${OWNED} p ON p.t=m.entity_type AND p.slug=m.slug
       WHERE m.status='visible' AND p.owner_id<>m.user_id GROUP BY m.entity_type, m.slug)
       SELECT user_id, MAX(n) AS n FROM c GROUP BY user_id`);
    if (want('gallerist')) jobs.push(deps.galleryTeam().then(ids => ids.forEach(id => add(id, 'gallerist', 1))));
  }
  // Counted as they happen: what a browser reports, and marks a save leaves.
  if (want('regular', 'gambler', 'icon-smith', 'lost', 'nothing-left', 'tagger', 'necromancer', 'night-owl')) jobs.push((async () => {
    for (const r of await all(`SELECT user_id, badge_id, SUM(n) AS n FROM badge_counts WHERE ${who('user_id')} GROUP BY user_id, badge_id`, ...mine)) add(r.user_id, r.badge_id, r.n);
  })());

  const rosters = [];              // [owner, slugs], for ensemble below
  if (want('scriptwriter', 'showman', 'teensy') || (!one && want('ensemble'))) jobs.push((async () => {
    for (const r of await all(`SELECT slug, owner_id, data FROM scripts WHERE status='published' AND ${who('owner_id')}`, ...mine)) {
      const d = deps.parseData(r), roster = Array.isArray(d.characters) ? d.characters : [];
      rosters.push([r.owner_id, roster]);
      add(r.owner_id, 'scriptwriter', 1);
      if (deps.isFancy(d.theme, r.slug)) add(r.owner_id, 'showman', 1);
      if (roster.length && roster.length <= TEENSY_MAX) add(r.owner_id, 'teensy', 1);
    }
  })());
  const ownerOf = new Map();       // published characters, in the nightly pass
  if (want('almanac', 'full-bag', 'town-square', 'demon-lord', 'two-faced', 'wordsmith', 'curata', 'matchmaker') || (!one && want('ensemble'))) jobs.push((async () => {
    const jinxes = new Map();      // owner -> the characters their pages jinx
    const types = new Map();
    for (let after = ''; ;) {
      const rows = await all(
        `SELECT slug, team, owner_id, data FROM characters WHERE status='published' AND ${who('owner_id')} AND slug>? ORDER BY slug LIMIT 250`, ...mine, after);
      if (!rows.length) break;
      after = rows[rows.length - 1].slug;
      const chars = rows.map(r => ({ ...deps.parseData(r), slug: r.slug, team: r.team, _owner: r.owner_id }));
      await deps.lendCurata(chars);
      for (const c of chars) {
        const o = c._owner, ability = String(c.ability || '').trim();
        ownerOf.set(c.slug, o);
        if (deps.isCurata(c)) add(o, 'curata', 1);
        if (ability && !deps.isPartial(c)) add(o, 'almanac', 1);
        if (ability && ability.length < 40) add(o, 'wordsmith', 1);
        if (c.team === 'townsfolk') add(o, 'town-square', 1);
        if (c.team === 'demon') add(o, 'demon-lord', 1);
        if (c.team === 'traveller' && deps.goodAndEvil(c)) add(o, 'two-faced', 1);
        if (TYPES.includes(c.team)) types.set(o, (types.get(o) || new Set()).add(c.team));
        for (const j of Array.isArray(c.jinxes) ? c.jinxes : []) if (j && j.slug) jinxes.set(o, (jinxes.get(o) || new Set()).add(String(j.slug)));
      }
      if (rows.length < 250) break;
    }
    for (const [o, set] of types) add(o, 'full-bag', set.size);
    if (!jinxes.size || !want('matchmaker')) return;
    const slugs = JSON.stringify([...new Set([...jinxes.values()].flatMap(s => [...s]))]);
    const owner = new Map((await all(
      'SELECT slug, owner_id FROM characters WHERE owner_id IS NOT NULL AND slug IN (SELECT value FROM json_each(?))', slugs
    )).map(r => [r.slug, r.owner_id]));
    for (const [o, set] of jinxes) for (const s of set) if (owner.has(s) && Number(owner.get(s)) !== Number(o)) add(o, 'matchmaker', 1);
  })());
  await Promise.all(jobs);

  // In here and not in SQL: json_each over every roster read 23 million rows.
  if (!one && want('ensemble')) for (const [by, roster] of rosters) {
    const cast = new Set(roster.map(s => ownerOf.get(s)).filter(o => o != null && Number(o) !== Number(by)));
    for (const o of cast) add(o, 'ensemble', 1);
  }
  return out;
}
