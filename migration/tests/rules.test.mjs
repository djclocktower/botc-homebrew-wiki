import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { fixture } from './worker-fixture.mjs';

const post = (who, body) => ({
  method: 'POST',
  headers: { Cookie: 'botc_session=' + who, 'Content-Type': 'application/json' },
  body: JSON.stringify(body)
});
async function setup(t) {
  const f = await fixture(); t.after(() => f.finish());
  f.db.prepare("INSERT INTO users(id,username,password_hash,is_admin) VALUES(1,'admin','',1)").run();
  f.db.prepare("INSERT INTO users(id,username,password_hash) VALUES(2,'member','')").run();
  f.state.sessions.set('sess:admin', { userId: 1, username: 'admin', isAdmin: true });
  f.state.sessions.set('sess:member', { userId: 2, username: 'member', isAdmin: false });
  const save = async (who, body) => {
    const r = await f.request('/api/admin/rules', post(who, body));
    return { status: r.status, body: await r.json() };
  };
  const read = async () => (await f.request('/api/rules')).json();
  const text = async path => (await f.request(path)).text();
  return { f, save, read, text };
}

test('until an admin saves something, the built-in rules stand, at the version people already agreed to', async t => {
  const { f, read, text } = await setup(t);
  const d = await read();
  assert.equal(d.version, '2');
  assert.equal(d.at, '');
  assert.equal(d.rules.length, 2);
  const page = await f.request('/rules');
  assert.equal(page.status, 200);
  assert.match(page.headers.get('Content-Type'), /text\/html/);
  const html = await page.text();
  assert.match(html, /<li class="rules-item" id="rule-2">.*All characters must have icons\./);
  assert.doesNotMatch(html, /could not be loaded|Updated |<!--\/?rules:/);
  const head = await f.request('/rules', { method: 'HEAD' });
  assert.equal(head.status, 200);
  assert.equal(await head.text(), '');
  assert.match(await text('/'), /id="home-rules"><ol class="rules-list">/);
});

test('only an admin can save the rules', async t => {
  const { f, save, read } = await setup(t);
  const rules = [{ title: 'Mine', body: '' }];
  assert.ok([401, 403].includes((await save('member', { rules, base: '' })).status));
  assert.ok([401, 403].includes((await save('nobody', { rules, base: '' })).status));
  assert.equal((await read()).rules.length, 2);
  assert.equal(f.db.prepare("SELECT count(*) n FROM settings WHERE key='site_rules'").get().n, 0);
});

test('a save shows on /rules and on the homepage at once, formatted and escaped', async t => {
  const { f, save, read, text } = await setup(t);
  await text('/'); // a cached homepage with the old rules on it
  await Promise.all(f.background);
  const r = await save('admin', { base: '', rules: [
    { title: 'Be <b>kind</b>', body: 'See [the tools](/tools).\n\n- one\n- two\n\n<script>bad()</script>' },
    { title: '', body: '   ' },
    { title: 'Last', body: '' }
  ] });
  assert.equal(r.status, 200);
  assert.equal(r.body.rules.length, 2, 'a blank block is dropped');
  for (const path of ['/rules', '/']) {
    const html = await text(path);
    const list = html.slice(html.indexOf('<ol class="rules-list">'));
    assert.match(list, /Be &lt;b&gt;kind&lt;\/b&gt;/, path);
    assert.match(list, /<a [^>]*href="\/?tools"[^>]*>the tools<\/a>/, path);
    assert.match(list, /<li>one<\/li>/, path);
    assert.doesNotMatch(html, /<script>bad|English only/, path);
  }
  assert.match(await text('/rules'), /Updated \w+ \d+, \d{4}/);
  const d = await read();
  assert.equal(d.at, r.body.at);
  assert.match(d.html, /<ol class="rules-list">/);
  assert.equal(f.db.prepare("SELECT action FROM activity_log").get().action, 'rules');
});

test('[[Name]] in a rule links to the character', async t => {
  const { f, save, text } = await setup(t);
  f.insert('characters', 'witcher', { name: 'Witcher', team: 'minion' });
  await save('admin', { base: '', rules: [{ title: 'A', body: 'Like the [[Witcher]].' }] });
  assert.match(await text('/rules'), /href="c\/test-set\/witcher"/);
});

test('the version moves only when everyone is to agree again', async t => {
  const { save, read } = await setup(t);
  const rules = [{ title: 'One', body: 'x' }];
  let r = await save('admin', { rules, base: '' });
  assert.equal(r.body.version, '2');
  r = await save('admin', { rules, base: r.body.at, ask: true });
  assert.equal(r.body.version, '3');
  assert.equal((await read()).version, '3');
});

test('a save over a newer one is refused, as is an empty list, a rule with no title and text over the limit', async t => {
  const { save, read } = await setup(t);
  const rules = [{ title: 'First', body: '' }];
  assert.equal((await save('admin', { rules, base: '' })).status, 200);
  assert.equal((await save('admin', { rules: [{ title: 'Second' }], base: '' })).status, 409);
  const base = (await read()).at;
  for (const bad of [[], [{ title: ' ', body: ' ' }], [{ title: '', body: 'text' }],
    [{ title: 'x'.repeat(201) }], [{ title: 'x', body: 'y'.repeat(5001) }], 'nonsense',
    Array.from({ length: 51 }, () => ({ title: 'x' }))]) {
    const r = await save('admin', { rules: bad, base });
    assert.equal(r.status, 400);
    assert.ok(r.body.error);
  }
  assert.equal((await read()).rules[0].title, 'First');
});

test('when the rules cannot be read, nothing pretends the built-in ones are in force', async t => {
  const { f, text } = await setup(t);
  f.state.intercept = ({ sql, value }) => {
    if (/SELECT value FROM settings WHERE key=\?$/.test(sql.trim())) throw new Error('D1 down');
    return value;
  };
  assert.equal((await f.request('/api/rules')).status, 503);
  assert.match(await text('/rules'), /could not be loaded/);
  assert.match(await text('/'), /id="home-rules"><p>The rules could not be loaded/);
  await Promise.all(f.background);
  f.state.intercept = null;
  assert.match(await text('/'), /English only/, 'the failed copy was not kept');
});

test('no page loads the old rules file, and /rules is the Worker\'s to answer', async () => {
  const at = p => readFile(new URL('../../' + p, import.meta.url), 'utf8');
  for (const p of ['index.html', 'rules.html', 'create.html', 'edit.html']) assert.doesNotMatch(await at(p), /assets\/rules\.js/, p);
  assert.match(await at('wrangler.toml'), /"\/rules"/);
});
