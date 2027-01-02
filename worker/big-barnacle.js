/* The Big Barnacle: a hidden character page (an easter egg). It is not a row
   in D1, so no list, feed, search or sitemap can hold it, and the address is
   a 404 without the botc_crab cookie. Three things hand that out: /random, one
   time in a thousand (worker.js), and in the browser (data.js, barnacle)
   searching for its name or its whole ability, or striking out every filter
   on All Characters. The encounter itself is assets/big-barnacle.js. */
export const BARNACLE_PATH = '/c/the-crab-overlord/big-barnacle';
export const BARNACLE_ODDS = 1 / 1000;
export const BARNACLE_COOKIE = 'botc_crab=1; Path=/; Max-Age=31536000; SameSite=Lax';
export const sawBarnacle = request => /(?:^|;\s*)botc_crab=1(?:;|$)/.test(request.headers.get('Cookie') || '');

const ICON = 'big-barnacle/icon-v1.webp';
export const BARNACLE = {
  slug: 'big-barnacle',
  page: BARNACLE_PATH.slice(1),
  name: 'Big Barnacle',
  team: 'demon',
  // Word for word from the meme: searching for it is a way in, so a changed
  // letter here needs a new number in data.js (a test checks).
  ability: 'Each night*, pick a player. Then pick another player you\'ve not picked before. They both become a Crab. ' +
    'Only Crab nominations on you can kill you. If you pick a Crab at night for a second time, they become a Super Crab. ' +
    'Only 1 minion can be a Super Crab. If a Super Crab nominates a regular Crab, that player instantly dies and loses their ghost vote. ' +
    'If a Super Crab nominates another Super Crab, both Super Crabs must engage in roshambo until one player wins. ' +
    'The winning player remains a Super Crab, while the loser reverts to a regular Crab and is ashamed. ' +
    'Each night, a Crab player may swap seats with an alive neighbor. Each night, also pick another player. ' +
    'They receive the Grimoire, except only 1 role is correct. You are Mad that Crabs are awesome, or you may die. ' +
    'If a player is Mad that Crabs suck and they neighbor a Crab, they may instantly die, lose their dead vote, and be asked to leave the room. ' +
    'Each night, pick a player; they die but register as alive. Start knowing any players who received a number 1. ' +
    'Also, start by choosing 2 players; they start off as Crabs. Crab players lose their previous character ability but are super cool. ' +
    'If a player is executed, then during the night, they receive an "L". ' +
    'During each day, a good player must be Mad that they worship the Crab Overlord; otherwise, evil may win the game. ' +
    'If a player is Mad that they do not understand how the Big Barnacle\'s ability works, they may die but cannot leave the game. ' +
    '[- Other demons on the script.]',
  setup: true,
  // Neither can reach a page that only some readers have.
  hideSnapshot: true, hideCopyLink: true
};

// The dark is there before the first paint, on a first visit only. If the
// script never arrives, the page shows itself.
const HEAD = `<style>
html.bb-on,html.bb-on body{background:#000;overflow:hidden}
html.bb-on body::before,html.bb-on body>*:not(.bb-stage){visibility:hidden!important}
.bb-stage{position:fixed;inset:0;z-index:9999;background:#000;color:#cfd8d3;font-family:'TradeGothicLT','Libre Franklin',sans-serif;overflow:hidden;user-select:none;-webkit-user-select:none}
.bb-stage canvas{position:absolute;inset:0;width:100%;height:100%;display:block}
.bb-music{position:absolute;right:12px;bottom:12px;width:200px;height:200px}
.bb-music iframe{width:100%;height:100%;border:0;display:block}
.bb-asking .bb-music{right:50%;bottom:50%;width:min(320px,90vw);transform:translate(50%,50%)}
.bb-ask{position:absolute;left:0;right:0;top:calc(50% + 116px);margin:0;text-align:center;letter-spacing:.06em}
.bb-ask[hidden]{display:none}
.bb-btn{background:#000;color:#cfd8d3;border:1px solid #55605b;font:inherit;padding:9px 16px;cursor:pointer}
.bb-btn:hover,.bb-btn:focus-visible{border-color:#cfd8d3;outline:0}
.bb-ask .bb-btn{display:block;margin:14px auto 0}
.bb-skip{position:absolute;right:12px;top:12px}
</style><script>try{if(!localStorage.getItem('botc_barnacle')){document.documentElement.classList.add('bb-on');window.__bbWait=setTimeout(function(){document.documentElement.classList.remove('bb-on')},12000)}}catch(e){}</script>`;

// The page: an ordinary character page, drawn by the same code.
export function barnaclePage({ Render, pageShell, origin }) {
  const root = '../../', d = { ...BARNACLE, image: origin + '/assets/' + ICON };
  return pageShell({
    title: d.name, desc: 'Demon', canonicalUrl: origin + BARNACLE_PATH, ogImage: d.image,
    themeColor: Render.TEAM_COLOR.demon, noindex: true, root, draftBanner: HEAD,
    body: Render.renderCharacter(d, root + 'assets/' + ICON, root, {}),
    bootstrap: `window.SSR = true; window.LINK_ROOT = ${JSON.stringify(root)};`,
    scripts: ['reader.js', 'tags.js', 'site.js', 'big-barnacle.js']
  });
}
