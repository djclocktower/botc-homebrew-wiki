/* The badges the wiki gives out by itself: what earns each one, and the
   counting. Giving, messages and the dashboard are in worker.js ("badges").

   A badge row whose id is listed here is automatic. `steps` is the count for
   each level (a badge with one level has gold alone) and `text` is the
   condition, which is ALSO drawn on the picture: after changing a word or a
   number here (no apostrophes: the font has none), run migration/make-badges.py, raise BADGE_ART_V and commit. */
export const BADGE_LEVELS = ['bronze', 'silver', 'gold'];   // stored as 1, 2, 3

// Raised whenever the committed pictures change, since they are cached for good.
export const BADGE_ART_V = 2;

const one = text => ({ steps: { gold: 1 }, text: { gold: text } });
export const AUTO_BADGES = [
  { id: 'almanac', name: 'Almanac', steps: { bronze: 1, silver: 25, gold: 50 },
    text: { bronze: 'Publish a complete character', silver: 'Publish 25 complete characters', gold: 'Publish 50 complete characters' } },
  { id: 'scriptwriter', name: 'Scriptwriter', steps: { bronze: 1, silver: 3, gold: 5 },
    text: { bronze: 'Publish a script', silver: 'Publish 3 scripts', gold: 'Publish 5 scripts' } },
  { id: 'chatterbox', name: 'Chatterbox', steps: { bronze: 10, silver: 25, gold: 50 },
    text: { bronze: 'Leave 10 comments', silver: 'Leave 25 comments', gold: 'Leave 50 comments' } },
  { id: 'editor', name: 'Editor', steps: { bronze: 25, silver: 50, gold: 100 },
    text: { bronze: 'Make 25 edits', silver: 'Make 50 edits', gold: 'Make 100 edits' } },
  { id: 'curata', name: 'Curata', ...one('Own a Curata character') },
  { id: 'helping-hand', name: 'Helping Hand', ...one('Edit a page you did not make') },
  { id: 'matchmaker', name: 'Matchmaker', ...one('Jinx a character you did not make') },
  { id: 'showman', name: 'Showman', ...one('Publish a fancy script') },
  { id: 'regular', name: 'Regular', steps: { gold: 50 }, text: { gold: 'Visit All Characters 50 times' }, event: true },
  { id: 'nothing-left', name: 'Nothing Left', ...one('Strike out every filter at once'), event: true },
  { id: 'icon-smith', name: 'Icon Smith', ...one('Make an icon in Icon Forge'), event: true }
];
export const autoBadge = id => AUTO_BADGES.find(b => b.id === id) || null;

// The level (0-3) a count has reached.
export function levelFor(badge, n) {
  let level = 0;
  BADGE_LEVELS.forEach((l, i) => { if (badge.steps[l] && n >= badge.steps[l]) level = i + 1; });
  return level;
}

/* How far each account has got: Map(userId -> {badgeId: count}).
   `userId` counts one account and `only` (badge ids) skips the rest, which is
   what a save asks for; neither, and it is the nightly pass over everybody.
   deps: parseData(row), lendCurata(chars) (a Curata collection's mark reaches
   its characters), isCurata(d), isPartial(d), isFancy(theme, slug). */
export async function countBadges(env, deps, { userId = null, only = null } = {}) {
  const out = new Map();
  const add = (id, badge, n) => {
    if (id == null || !n) return;
    const key = Number(id);
    if (!out.has(key)) out.set(key, {});
    out.get(key)[badge] = (out.get(key)[badge] || 0) + Number(n);
  };
  const want = (...ids) => !only || ids.some(id => only.includes(id));
  const mine = userId == null ? [] : [userId];
  const who = col => (userId == null ? col + ' IS NOT NULL' : col + '=?');
  // A table nobody has needed yet holds nothing to count.
  const all = async (sql, ...binds) => {
    try { return (await env.DB.prepare(sql).bind(...binds).all()).results || []; }
    catch (e) { if (/no such table/i.test(String((e && e.message) || e))) return []; throw e; }
  };
  const PAGES = "('character','script','collection','wikipage')";

  const jobs = [];
  if (want('chatterbox')) jobs.push((async () => {
    for (const r of await all(`SELECT user_id, COUNT(*) AS n FROM comments WHERE status='visible' AND ${who('user_id')} GROUP BY user_id`, ...mine)) {
      add(r.user_id, 'chatterbox', r.n);
    }
  })());
  // One page saved ten times in a day is one edit.
  if (want('editor')) jobs.push((async () => {
    for (const r of await all(
      `SELECT user_id, COUNT(DISTINCT entity_type || ' ' || entity_slug || ' ' || date(ts)) AS n FROM activity_log
        WHERE action='update' AND entity_type IN ${PAGES} AND ${who('user_id')} GROUP BY user_id`, ...mine)) add(r.user_id, 'editor', r.n);
  })());
  // Somebody else's page: not theirs now, and not one they made and handed over.
  if (want('helping-hand')) jobs.push((async () => {
    for (const r of await all(
      `WITH edited AS (SELECT DISTINCT user_id, entity_type, entity_slug FROM activity_log
                        WHERE action='update' AND entity_type IN ${PAGES} AND ${who('user_id')}),
            made AS (SELECT DISTINCT user_id, entity_type, entity_slug FROM activity_log WHERE action='create' AND ${who('user_id')})
       SELECT e.user_id, COUNT(*) AS n FROM edited e
         LEFT JOIN characters c ON e.entity_type='character' AND c.slug=e.entity_slug
         LEFT JOIN scripts s ON e.entity_type='script' AND s.slug=e.entity_slug
         LEFT JOIN collections k ON e.entity_type='collection' AND k.slug=e.entity_slug
         LEFT JOIN made m ON m.user_id=e.user_id AND m.entity_type=e.entity_type AND m.entity_slug=e.entity_slug
        WHERE m.user_id IS NULL AND (c.slug IS NOT NULL OR s.slug IS NOT NULL OR k.slug IS NOT NULL)
          AND COALESCE(c.owner_id, s.owner_id, k.owner_id, 0) <> e.user_id
        GROUP BY e.user_id`, ...mine, ...mine)) add(r.user_id, 'helping-hand', r.n);
  })());
  if (want('scriptwriter', 'showman')) jobs.push((async () => {
    for (const r of await all(`SELECT slug, owner_id, data FROM scripts WHERE status='published' AND ${who('owner_id')}`, ...mine)) {
      add(r.owner_id, 'scriptwriter', 1);
      if (deps.isFancy(deps.parseData(r).theme, r.slug)) add(r.owner_id, 'showman', 1);
    }
  })());
  if (want('almanac', 'curata', 'matchmaker')) jobs.push((async () => {
    const jinxes = [];
    for (let after = ''; ;) {
      const rows = await all(
        `SELECT slug, owner_id, data FROM characters WHERE status='published' AND ${who('owner_id')} AND slug>? ORDER BY slug LIMIT 250`, ...mine, after);
      if (!rows.length) break;
      after = rows[rows.length - 1].slug;
      const chars = rows.map(r => ({ ...deps.parseData(r), slug: r.slug, _owner: r.owner_id }));
      await deps.lendCurata(chars);
      for (const c of chars) {
        if (deps.isCurata(c)) add(c._owner, 'curata', 1);
        if (c.ability && !deps.isPartial(c)) add(c._owner, 'almanac', 1);
        for (const j of Array.isArray(c.jinxes) ? c.jinxes : []) if (j && j.slug) jinxes.push([c._owner, String(j.slug)]);
      }
      if (rows.length < 250) break;
    }
    if (!jinxes.length || !want('matchmaker')) return;
    const slugs = JSON.stringify([...new Set(jinxes.map(j => j[1]))]);
    const owner = new Map((await all(
      'SELECT slug, owner_id FROM characters WHERE owner_id IS NOT NULL AND slug IN (SELECT value FROM json_each(?))', slugs
    )).map(r => [r.slug, r.owner_id]));
    for (const [id, slug] of jinxes) if (owner.has(slug) && Number(owner.get(slug)) !== Number(id)) add(id, 'matchmaker', 1);
  })());
  if (want(...AUTO_BADGES.filter(b => b.event).map(b => b.id))) jobs.push((async () => {
    for (const r of await all(`SELECT user_id, badge_id, n FROM badge_counts WHERE ${who('user_id')}`, ...mine)) add(r.user_id, r.badge_id, r.n);
  })());
  await Promise.all(jobs);
  return out;
}
