/* The wiki's own rules: what is asked of everyone who publishes here.

   They are edited on the dashboard (Site -> Wiki rules) and stored in ONE
   settings row, `site_rules`:
     {version, rules: [{title, body}], at}
   DEFAULT_RULES is what stands until an admin has saved something; after that
   nothing here is read again, so do not edit it expecting the site to change.

   `version` is what a member agrees to on Create and Edit (rules-gate.js keeps
   the one they ticked in their browser). It moves only when an admin asks for
   everyone to agree again, never for a fixed typo.

   Pure functions, no D1: worker.js owns the row and the routes. */

export const RULES_KEY = 'site_rules';
export const RULES_MAX = 50;
export const RULE_TITLE_MAX = 200;
export const RULE_BODY_MAX = 5000;

export const DEFAULT_RULES = {
  version: '2',
  at: '',
  rules: [
    {
      title: 'English only please!',
      body: 'This is an English language wiki. For character collections in different languages, ' +
        'consider asking the community for help translating to English, or hosting on Bloodstar or Klutzbanana.'
    },
    {
      title: 'All characters must have icons.',
      body: 'We recommend using Iconforge for creating character icons.'
    }
  ]
};

function esc(s) {
  return String(s == null ? '' : s)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;')
    .replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

/* What an admin posted, as {rules} or {error}. A blank block is dropped; text
   over its cap is refused, never cut. */
export function readPostedRules(list) {
  const rules = [];
  for (const r of Array.isArray(list) ? list : []) {
    const title = String((r && r.title) || '').replace(/\s+/g, ' ').trim();
    const body = String((r && r.body) || '').replace(/\r\n?/g, '\n').trim();
    if (!title && !body) continue;
    const n = rules.length + 1;
    if (!title) return { error: 'Rule ' + n + ' needs a title.' };
    if (title.length > RULE_TITLE_MAX) return { error: 'The title of rule ' + n + ' is over ' + RULE_TITLE_MAX + ' characters.' };
    if (body.length > RULE_BODY_MAX) return { error: 'The text of rule ' + n + ' is over ' + RULE_BODY_MAX + ' characters.' };
    rules.push({ title, body });
  }
  if (!rules.length) return { error: 'Write at least one rule.' };
  if (rules.length > RULES_MAX) return { error: 'That is over ' + RULES_MAX + ' rules.' };
  return { rules };
}

// The stored row, or the defaults when there is none (or it cannot be read).
export function parseRules(raw) {
  try {
    const d = JSON.parse(raw);
    if (d && Array.isArray(d.rules) && d.rules.length) {
      return { version: String(d.version || '1'), at: String(d.at || ''), rules: d.rules };
    }
  } catch { /* the defaults */ }
  return DEFAULT_RULES;
}

/* The rules as an <ol>. `wiki` is the text engine (render-wiki.js), which
   escapes everything it is given. With `links`, each title links to its own
   place on the page, so one rule can be pointed at. */
export function rulesHTML(rules, wiki, { links = false } = {}) {
  const seen = Object.create(null); // no two rules may use one heading id
  return '<ol class="rules-list">' + rules.map((r, i) => {
    const title = links ? '<a href="#rule-' + (i + 1) + '">' + esc(r.title) + '</a>' : esc(r.title);
    return '<li class="rules-item"' + (links ? ' id="rule-' + (i + 1) + '"' : '') + '>' +
      '<span class="rules-item-title">' + title + '</span>' +
      (r.body ? '<div class="rules-item-body custom-box-body">' + wiki.renderBody(r.body, { linkRoot: '', seen }) + '</div>' : '') +
      '</li>';
  }).join('') + '</ol>';
}

/* /rules: rules.html with its two regions filled, or null when the template
   does not carry them (the static page is served instead). `updatedText` is
   system-text.js's line, with {date} in it. */
export function rulesPageHTML(template, state, listHTML, updatedText) {
  const when = state.at ? new Date(state.at) : null;
  const updated = when && !isNaN(when)
    ? '<p class="rules-updated">' + esc(updatedText.replace('{date}', when.toLocaleDateString('en-US',
      { month: 'long', day: 'numeric', year: 'numeric', timeZone: 'UTC' }))) + '</p>'
    : '';
  let html = template, ok = true;
  for (const [name, content] of [['list', listHTML], ['updated', updated]]) {
    const open = '<!--rules:' + name + '-->', close = '<!--/rules:' + name + '-->';
    const a = html.indexOf(open), b = html.indexOf(close, a);
    if (a < 0 || b < 0) { ok = false; break; }
    html = html.slice(0, a) + content + html.slice(b + close.length);
  }
  return ok ? html : null;
}
