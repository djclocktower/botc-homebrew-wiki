#!/usr/bin/env node
/* Writes worker/official-tags.js, two lists for the tag suggester's examples
   (worker/autotag.js):

   OFFICIAL_ROSTER: every official character's name, team and ability, from
   assets/roles.json. Their TAGS are not here: those were settled by hand and
   live in assets/official-tags.js, which the suggester reads directly.

   OFFICIAL_WIKI_TAGS: the characters only the Chinese edition has, which this
   wiki has pages for (Temple Fair and The Storm Is Coming, filed under
   Festival of Lanterns). Nobody has tagged those by hand, so they take the
   Chinese official wiki's ability categories (角色能力类别总览 on
   clocktower-wiki.gstonegames.com), matched by name in WIKI_PAGES and added
   to those pages' own tags when the suggester shows them.

   Re-run when either side changes:
     NODE_USE_ENV_PROXY=1 node migration/make-official-tags.mjs
   (the proxy flag is only needed where outbound traffic goes through one), or
     node migration/make-official-tags.mjs --roster
   for the roster alone, offline, when only roles.json changed. */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const WIKI = 'https://clocktower-wiki.gstonegames.com/index.php?action=raw&title=';
const INDEX = '角色能力类别总览';

// Category -> wiki tag(s). Only the categories that mean here what they mean
// there: each was compared with the tags the official characters were given by
// hand. Left out for agreeing under 80% of the time: 免死 (Death Modification,
// 6 of 17), 暴露角色 (Ping, 14 of 28), 获取信息 (Information, 45 of 69), 认知覆盖
// (Think, 4 of 6), 获得能力 (Ability Gain, 9 of 12), 设置调整 (Setup, 20 of 26).
// Left out because no wiki tag is the same idea: 回溯型能力 (learns about the
// past), 影响, 持续检测型能力 (ongoing checks), 更换选择目标 (changes a choice),
// 能力效果干扰 (interferes with abilities), 进场能力 (acts on entering play).
const CATEGORY_TAGS = {
  '中毒': ['Poison'], '互动干扰': ['Misregistration'], '保护': ['Protection'],
  '公开触发能力': ['Public'], '处决': ['Execution'], '复活': ['Resurrection'],
  '投票': ['Votes'], '拜访说书人': ['Consult'], '提名': ['Nominations'],
  '死亡触发能力': ['On Death'], '死后能力保留': ['Even If Dead'],
  '特殊胜利失败条件': ['Win/Loss Condition'], '疯狂': ['Madness'],
  '角色变化': ['Character Change'], '邻近': ['Neighbor'], '醉酒': ['Drunkenness'],
  '阵营转变': ['Alignment Change'],
  // "Limited uses": twice per game is in it too, which is not Once Per Game.
  '限次能力': ['Once Per Game'],
  // Extra deaths beyond the Demon's. Death on this wiki is any death in the
  // wording, which the suggester's own rules already add.
  '额外死亡': ['Death'],
};

// Chinese-edition characters -> this wiki's identity for the same character.
// Temple Fair (华灯初上) and The Storm Is Coming (山雨欲来), matched by hand.
const WIKI_PAGES = {
  '书生': 'pedant', '使节': 'ambassador', '养蛊人': 'bug-keeper', '半仙': 'ban-xian', '变脸师': 'face-changer',
  '叫花子': 'pauper', '和尚': 'abbot', '店小二': 'waiter', '悟道者': 'enlightened-one', '戏子': 'actor',
  '打更人': 'firewatcher', '梼杌': 'tao-wu', '歌伶': 'singer', '混沌': 'hun-dun', '煞星': 'lummox',
  '熊孩子': 'rascal', '狐媚娘': 'vixen', '禁卫军': 'imperialist', '穷奇': 'qiong-qi', '赶尸人': 'corpse-walker',
  '逆臣': 'turncoat', '郎中': 'herb-doctor', '钦天监': 'stargazer', '锦衣卫': 'brocadier', '阴阳师': 'yinyang-diviner',
  '饕餮': 'tao-tie', '麒麟': 'qilin',
  '入殓师': 'embalmer', '典狱长': 'warden', '奸佞': 'conspirator', '姑获鸟': 'guhuo', '孟婆': 'meng-po',
  '宠妃': 'consort', '巡察': 'patrol', '引路人': 'guide', '掮客': 'broker', '提刑官': 'prosecutor',
  '方士': 'thaumaturge', '暴君': 'tyrant', '狸猫': 'tabby', '画皮': 'huapi', '知府': 'prefect',
  '秉笔': 'brush-holder', '蛊雕': 'gu-diao', '道士': 'cleric', '酒保': 'server', '酿酒师': 'vintner',
  '驿使': 'courier', '鸩': 'zhen', '赦令承旨': 'messenger', '戏子（改）': 'actor-tsic',
};

async function raw(title) {
  for (let tries = 0; ; tries++) {
    try {
      const res = await fetch(WIKI + encodeURIComponent(title));
      if (res.ok) return await res.text();
      if (res.status === 404) return '';
      throw new Error('HTTP ' + res.status);
    } catch (e) {
      if (tries >= 3) throw new Error(title + ': ' + e.message);
      await new Promise(r => setTimeout(r, 1000 * (tries + 1)));
    }
  }
}
const links = s => [...s.matchAll(/\[\[([^\]|]+)/g)].map(m => m[1].trim());

const FILE = path.join(ROOT, 'worker/official-tags.js');
const roles = JSON.parse(fs.readFileSync(path.join(ROOT, 'assets/roles.json'), 'utf8'));
const TEAMS = ['townsfolk', 'outsider', 'minion', 'demon', 'traveller', 'fabled', 'loric'];
const roster = roles.filter(r => TEAMS.includes(r.team) && r.ability).sort((a, b) => a.id < b.id ? -1 : 1)
  .map(r => ({ id: r.id, name: r.name, team: r.team, ability: r.ability }));

let wikiTags;
if (process.argv.includes('--roster')) {
  ({ OFFICIAL_WIKI_TAGS: wikiTags } = await import(pathToFileURL(FILE)));
} else {
  const found = new Map();
  for (const cat of links(await raw(INDEX))) {
    if (!CATEGORY_TAGS[cat]) continue;
    const page = await raw(cat);
    const at = page.indexOf('相关角色');          // the "related characters" list
    for (const n of at < 0 ? [] : links(page.slice(at))) {
      const slug = WIKI_PAGES[n];
      // Which of these say "once" is not known here, so "limited uses" is kept
      // and the suggester drops Once Per Game where the ability has no "once".
      if (slug) CATEGORY_TAGS[cat].forEach(t => (found.get(slug) || found.set(slug, new Set()).get(slug)).add(t));
    }
  }
  wikiTags = Object.fromEntries([...found].sort().map(([slug, set]) => [slug, [...set].join(', ')]));
}

fs.writeFileSync(FILE, '/* Generated by migration/make-official-tags.mjs from assets/roles.json and the\n' +
  '   Chinese official wiki\'s ability categories. Do not edit by hand. The official\n' +
  '   characters\' tags are in assets/official-tags.js. */\n' +
  'export const OFFICIAL_ROSTER = ' + JSON.stringify(roster, null, 1) + ';\n\n' +
  '// Chinese-edition characters this wiki has a page for: identity -> official tags.\n' +
  'export const OFFICIAL_WIKI_TAGS = ' + JSON.stringify(wikiTags, null, 1) + ';\n');
console.log(roster.length + ' official characters, and ' + Object.keys(wikiTags).length + ' wiki pages of the Chinese edition.');
