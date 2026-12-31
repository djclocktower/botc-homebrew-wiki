/* Tag suggestions through Workers AI (env.AI).

   A model is handed the wiki's tag list (tags.js) with the owner's rulings
   on what each means (RULINGS below), a handful of already-tagged
   characters whose abilities share the most words with this one, and the
   character itself,
   and asked which tags apply. The answer is filtered back down to the tag
   list, so nothing the model invents can ever become a tag, and a tag that
   is about a word is dropped when the ability never says it (NEEDS).

   Nothing here writes. /api/suggest-tags hands the answer to the editor,
   where a person ticks or unticks it before saving, and
   /api/admin/autotag-eval scores it against pages people already tagged.

   The examples are what teach the wiki's own sense of a tag ("Loud" vs
   "Public", what counts as "Death"), which the one-line descriptions cannot.
   They come from the grid feed the Worker already caches, so finding them
   costs no query. */
import Tags from '../assets/tags.js';
import AbilityMatch from '../assets/ability-match.js';
import OFFICIAL_TAGS from '../assets/official-tags.js';
import { OFFICIAL_ROSTER, OFFICIAL_WIKI_TAGS } from './official-tags.js';

// Cheapest capable model on Workers AI that the free plan also allows
// (~25 neurons a call, so the 10,000 free a day is ~400 suggestions).
export const AUTOTAG_MODEL = '@cf/google/gemma-4-26b-a4b-it';

// A machine does not get to call somebody's character a joke.
const NEVER = new Set(['Joke']);
export const SUGGESTABLE = Tags.KNOWN_TAGS.filter(t => !NEVER.has(t));
const BY_LOWER = new Map(SUGGESTABLE.map(t => [t.toLowerCase(), t]));

/* What each tag means, as the model is told it: the owner's rulings,
   settled tag by tag (2026-10), which the CUES below follow. Kept here, not
   in tags.js, so the descriptions readers see on the site can say something
   else. A tag missing here falls back to tags.js. Change a ruling here and
   its cue together. */
const RULINGS = {
  'Ability Gain': 'Gains an ability during the game, or gives one to another player.',
  'Alignment Change': 'A player’s real alignment changes: good becomes evil or evil becomes good. Only registering as the other alignment is Misregistration.',
  'Binary Info': 'Learns information with only two possible answers: yes or no, true or false, this one or that one.',
  'Character Change': 'A player actually becomes a different character. Gaining another character’s ability without becoming it is Ability Gain.',
  'Confirmation': 'Can confirm itself or others.',
  'Consult': 'The player has to visit or talk with the Storyteller to use the ability.',
  'Day Deaths': 'Causes a player to die during the day by something other than an execution.',
  'Death': 'Mentions death at all: kills players, or cares about players dying or being dead. Working “even if dead” counts too.',
  'Death Modification': 'Bends how death works: deaths that are delayed, moved to another player, ignored, or registered differently.',
  'Demonsbane': 'Its team benefits when this player is killed at night or by the Demon. Never a downside.',
  'Drunkenness': 'Causes drunkenness, or interacts with drunk players.',
  'Even If Dead': 'Keeps working after the player dies, or only works once they are dead.',
  'Execution': 'Causes, prevents, reacts to or mentions executions.',
  'Execution Failure': 'An execution itself fails or cannot happen. Surviving one is Execution Survival.',
  'Execution Survival': 'A player is executed but does not die, including living on while registering as dead.',
  'Extra Evil': 'Adds, or can create, an extra evil player.',
  'False Info': 'Causes or interacts with false info. Being drunk or poisoned does not count on its own.',
  'Duplication': 'More than one of this same character can be in play.',
  'Grim Peeker': 'Shows the Grimoire, or part of it, to any player.',
  'Hidden': 'An Outsider that wants to stay hidden, like the Sweetheart, or doesn’t know it is one, like the Drunk.',
  'Information': 'This character’s own player learns something from their ability. Another player learning about it is Ping.',
  'Joke': ';P',
  'Loud': 'Something everyone in the town knows about, like the Fearmonger.',
  'Madness': 'Creates madness, or interacts with mad players.',
  'Magic': 'Can cause almost anything to happen, or lets the Storyteller break the rules, like the Atheist.',
  'Misregistration': 'Can register as another character, team, or alignment.',
  'Multi-Kill': 'Can kill more than one player in a night. A killer that only sometimes kills two is Multi-Kill, not Single-Kill.',
  'Neighbor': 'Cares about the players sitting next to someone.',
  'Nominations': 'Makes, blocks, reacts to or mentions nominations.',
  'Nonconformist': 'Breaks a core rule, the kind a veteran would say is not how the game works: no Demon, two Demons, an executable Storyteller.',
  'On Death': 'Something happens when a player dies: this one, or another player the ability cares about.',
  'Once Per Game': 'Its ability can only be used once per game.',
  'Outsider Modification': 'Changes the number of Outsiders in play during setup.',
  'Passive': 'Always on: no choices and no waking. Effects that fire by themselves count.',
  'Ping': 'Another player privately learns about this character: that it is in play, who it is, or that it acted. Public reveals are Public, not Ping.',
  'Poison': 'Poisons players, or interacts with poisoning.',
  'Protection': 'Stops a player from dying, all of the time or some of it. Protection from anything other than death does not count.',
  'Public': 'The player does something in front of everyone, like the Gossip.',
  'Quiet': 'An evil character whose work nobody notices, like the Poisoner.',
  'Resurrection': 'Brings a dead player back to life. Never dying in the first place is Death Modification.',
  'Reverse': 'Reverses an effect, a rule, or another character’s ability. Any ability that says “reverse” or “reversed” counts.',
  'Safe': 'Makes a player safe. The word “safe” appears in the ability.',
  'Safety Net': 'Stops the game being won or lost too early, like the Scarlet Woman taking over when the Demon dies.',
  'Setup': 'Changes the game during setup (square-bracket setup text).',
  'Single-Kill': 'Kills one player, each night or once per game, on any team. “A player might die” does not count.',
  'Sober & Healthy': 'Cares about being sober and healthy, or makes a player sober and healthy.',
  'Social': 'Changes how players behave socially: talking, silence, gestures, or who they must interact with.',
  'Subjective Info': 'The Storyteller decides what the information is, rather than a fixed rule.',
  'Think': 'Thinks it is a different character, or makes other players think they are.',
  'Timer': 'A team wins or loses on a set day or night, like “after day 4, evil wins”.',
  'True Info': 'Guarantees true info, or changes whether info is true. Ordinary info does not count.',
  'Votes': 'Interacts with or mentions voting: extra votes, blocked votes, changed counts, vote tokens.',
  'Win/Loss Condition': 'Adds a new way for a player or team to win or lose the game.',
  'You Start Knowing': 'Starts the game knowing something. Any ability that says “start knowing” counts.'
};
const ruling = t => (Object.hasOwn(RULINGS, t) && RULINGS[t]) || Tags.describeTag(t);

const EXAMPLES = 12;
// Of those, up to this many are official characters. Their tags were settled
// by hand (assets/official-tags.js), so they are the surest there are, and most
// homebrew is written as a variation on one of them. They count as checked: the
// model is shown exactly those tags, and Score can be run on them.
const OFFICIAL_EXAMPLES = 3;
export const OFFICIAL_ROWS = OFFICIAL_ROSTER.filter(r => OFFICIAL_TAGS[r.id])
  .map(r => ({ ...r, slug: 'off-' + r.id, tags: OFFICIAL_TAGS[r.id], official: true, checked: true }));

/* Phrases that mean a tag, worked out from how the game's mechanics are
   written ("[+1 Outsider]" is Outsider Modification, "(once)" is Once Per
   Game). Each was measured against the 1,871 tagged pages; nearly every hit
   on a page WITHOUT the tag was a tag its taggers missed, not a wrong cue.
   SURE cues are added to the suggestion whatever the model says: they are
   the tag's own definition written out. HINT cues are handed to the model
   with the words they matched, to keep or drop. A tag with no phrase here
   (Joke) is judgement only. [tag, level, test, teams?]; test is a RegExp or
   (ability, char) => bool; teams limits a cue to those teams. */
const SURE = 'sure', HINT = 'hint', EVIL = ['demon', 'minion'];
// "Even if you're dead" is Death (every official character with it says so),
// but it is not a death happening: nobody is killed by it.
const LASTS = /\beven (if|when|while|though) (you'?re |you are |you'?ve |you have |you |they )?((drunk|poisoned)(,| or| and|\/) ?)*(dead|die|died)\b/gi;
// A phone types a curly apostrophe; the phrases below are written with a straight one.
const straight = s => String(s || '').replace(/[\u2018\u2019\u02bc]/g, "'");
const offLasts = t => String(t).replace(LASTS, ' ');
const sentences = t => String(t).split(/(?<=[.!?])\s/);
// A kill that lands in the day: the Slayer's, the Gunslinger's, the Golem's.
const dayKill = x => !/\b(tonight|at night|night\*?,|(each|next|following|that) night|instead|until (they|you) die|dusk)/i.test(x) &&
  (/\b((each|once per|during the|per) day\b|publicly (choose|guess))[^]*(\b(they|that player|the player|both) (immediately )?dies?\b|\b(to|may) kill (a|an|the|that|1)\b)/i.test(x) ||
    /\bnominat\w*\b[^.]{0,70}\b(they|the nominee|nominees|the nominator|that player) (immediately |might |may )?dies?\b/i.test(x) ||
    /\bkill (anyone|a player|any player|players) who nominates?\b/i.test(x));
const reEsc = s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
export const CUES = [
  ['Ability Gain', SURE, /\b(re)?gains?\b[^.]{0,40}\babilit/i],
  // "The Demon has a Minion ability": given one, as the Alchemist is.
  ['Ability Gain', SURE, /\b(ha(s|ve)|gets?|inherits?) (a|an|the|all|one|their|this|that|your|its) [^.]{0,35}\babilit/i],
  ['Ability Gain', HINT, /\bha(s|ve) (the|their|that|its|an?|another|every)\b[^.]{0,30}\babilit|\bas if (you|they) (were|are)\b|\buses? (their|that|its|this) abilit/i],
  ['Alignment Change', SURE, /\b(becomes?|turns?|is now|are now|switch(es)? to|changes? to) (an? )?(good|evil)\b|\bbecomes? the alignment\b|\b(chang|swap|switch|flip)\w*[^.]{0,20}\balignments?\b|\balignments?[^.]{0,15}\b(chang|swap|flip|switch)/i],
  ['Alignment Change', SURE, /\b(becomes?|changes?|switch(es)?|match(es)?|swaps?) (to )?(their|your|its) alignments?\b/i],
  ['Alignment Change', HINT, /\b(becomes?|is|are) (an?|the) evil (?!player)\w/i],
  ['Binary Info', SURE, /\blearns? (their|its|his|her|that player'?s|a player'?s|the player'?s) alignments?\b/i],
  ['Binary Info', SURE, /\blearns? (if|whether)\b/i],
  ['Binary Info', SURE, /\bask\b[^.]{0,40}\byes(\/| or )no question/i],
  ['Binary Info', HINT, /\bstarts? knowing (if|whether)\b/i],
  ['Binary Info', HINT, /\b(learns?|told|nods?|shakes?)\b[^.]{0,25}\b(if|whether)\b|\byes or no\b|\byes\/no\b|\btrue or false\b/i],
  ['Character Change', SURE, /\bswap\w*[^.]{0,20}\bcharacters?\b|\bchange\w* (their|your|a player'?s?|that player'?s?) character\b/i],
  ['Character Change', SURE, /\b(?<!(can ?not|can't|never|not) )changes? characters?\b/i],
  // "You become the Imp", not "you become the alignment of a neighbour".
  ['Character Change', SURE, /\b(you|they|that player|the player|a player|an? (evil|good) player|a minion|a townsfolk|an outsider) (might |may |also |then )?(becomes?|turns? into) (the|a|an|that|their|your|this|any|one|another|not-in-play|in-play)\b(?! (good|evil|drunk|poisoned|mad|safe|dead|alive|immune|sober|healthy|alignment|allignment|opposite alignment)\b)(?! \w+ alignment)/i],
  // Any subject: "a player becomes a Lab Rat", not "becomes a good player".
  ['Character Change', SURE, /\bbecomes? (a|an) (?!(good|evil|drunk|poisoned|mad|sober|healthy|safe|dead|alive|immune)\b)/i],
  ['Character Change', HINT, /\b(becomes?|turns? into)\b(?! (good|evil|drunk|poisoned|mad|safe|dead|sober|healthy|alive|immune))|\bchange\w* (their|your|a player'?s?|that player'?s?) character|\bswap\w*[^.]{0,20}\bcharacters?\b|\bnew character\b/i],
  ['Confirmation', SURE, /\blearns? (that )?you('re| are) the\b/i],
  ['Confirmation', HINT, /\bconfirm|\bprov(e|es|en)\b|\b(knows?|learns?) (that )?you are (the|good|not)\b|\ball (players )?know (who )?you\b|\beveryone knows\b|\bpublicly\b[^.]{0,40}\b(is|are) (good|evil)\b/i],
  ['Consult', SURE, /\b(visit|ask|tell|inform|consult|speak (to|with)|talk (to|with)) the storyteller\b|\bprivately (ask|visit|tell|speak|talk)/i],
  ['Day Deaths', SURE, /(?<!(can'?t|cannot|not|never|won'?t|don'?t) )\b(dies?|die) (immediately|at dusk)\b|\bimmediately (dies?|die)\b/i],
  ['Day Deaths', SURE, t => /\bdie at any time\b/i.test(t) || sentences(t).some(dayKill)],
  ['Day Deaths', HINT, /\b(during the day|by day|at dusk|immediately)\b[^.]{0,40}\b(dies?|die|killed)\b|\b(dies?|die|killed)\b[^.]{0,30}\b(during the day|immediately|at dusk|at any time)\b|\bmay choose to die\b/i],
  ['Death', SURE, /\bdies?\b|\bdied\b|\bdying\b|\bdead\b|\bdeaths?\b|\bkill/i],
  ['Death Modification', SURE, /\bregisters? as (alive|dead)\b/i],
  ['Death Modification', SURE, /\btime (you|they|a player|an? \w+ player|evil|good|the demon) (would )?dies?, (you|they|he|she|it) (don't|doesn't|do not|does not)\b/i],
  ['Death Modification', HINT, /\b(do(es)? ?n[o']t|can ?no?t|can't|cannot|won'?t|never|might not) die\b|\b(dies?|die) instead\b|\binstead\b[^.]{0,20}\b(dies?|die)\b|\bsurviv|\bregisters? as (alive|dead)\b|\b(you|they) live\b|\btargeted instead\b|\bdeaths are\b|\bonly die\b|\bwould (die|be killed)\b/i],
  // The owner's ruling: being killed by the Demon or at night.
  ['Demonsbane', SURE, /\b(if|when) (the|a) demon (kills|attacks|chooses) you\b|(?<!even )\b(if|when|once) you (would |might )?(die|are killed|get killed) (at night|in the night|by night|during the night)\b|\byou (would |might )?(die|are killed|were killed|died|get killed) (at night|in the night|by night|during the night)\b(?<!even if you (die|are killed|get killed) \w+ night)/i],
  ['Demonsbane', HINT, /\bif (the|a) demon (kills|attacks|chooses|targets) you|\bif you (die|are killed) (at night|by the demon|tonight)|\bkilled by (the|a) demon\b/i],
  ['Drunkenness', SURE, /\bdrunk/i],
  ['Duplication', SURE, /\[[^\]]*\+0 to \+\d+ (?!(outsiders?|minions?|townsfolk|demons?|travell?ers?|evil|good|players?|fabled|lorics?)\b)\w|\bsame character\b/i],
  // Copies of itself: "[+0 to +2 Legionary]" on the Legionary, "other Hydras".
  ['Duplication', SURE, (t, c) => String(c.name || '').length > 2 &&
    new RegExp('\\[[^\\]]*[+±][^\\]]*(?<![-\u2212\u2013] ?\\d* ?)\\b' + reEsc(straight(c.name)) + '|\\b(other|another|all|every) ' + reEsc(straight(c.name)) + 's?\\b', 'i').test(t)],
  ['Duplication', HINT, /\bcop(y|ies) of (you|yourself|itself|this character)\b|\bmore than one of you\b/i],
  ['Duplication', HINT, /\bduplicates?\b|\bmost players are\b/i],
  ['Even If Dead', SURE, /\beven (if|when|while|though) (you'?re |you are |you'?ve |you have |you |they )?(dead|die|died)\b|\b(while|if|once|when) (you are |you'?re )?dead\b/i],
  ['Execution', SURE, /\bexecut/i],
  ['Execution Failure', SURE, /\bexecutions? fails?\b/i],
  ['Execution Failure', HINT, /\bexecutions? (fails?|is cancelled)|\b(nobody|no one) (is|can be) executed|\b(can'?t|cannot|can not) be executed/i],
  ['Execution Survival', SURE, /\b(do(es)? ?n[o']t|would(n'?t| not)|cannot|can'?t|won'?t|might not) die\b[^.]{0,40}\bexecut|\bexecut\w*[^.]{0,40}\b(do(es)? ?n[o']t|not|n't|might not) die\b|\bsurviv\w*[^.]{0,20}execution/i],
  ['Execution Survival', HINT, /\b(do(es)? ?n[o']t|would(n'?t| not)|cannot|can'?t|won'?t|might not) die\b[^.]{0,40}\bexecut|\bexecut\w*[^.]{0,40}\b(do(es)? ?n[o']t|not|n't|might not) die\b|\bsurviv\w*[^.]{0,20}execution|\bexecut\w*[^.]{0,30}\b(you|they) live\b|\b(can'?t|can\s?not) die\b(?! (at night|tonight|by the demon|from the demon))/i],
  ['Execution Survival', HINT, /\bif executed\b[^.]{0,20}\bonly die if\b/i],
  ['Extra Evil', SURE, /\[[^\]]*[+]\s*\d+\s*(evil )?(minion|demon)s?\b/i],
  // "[+1 evil Warlock]", but not a swap: "[-1 Minion, +1 evil Townsfolk]".
  ['Extra Evil', SURE, /\[(?![^\]]*[-\u2212]\s*\d)[^\]]*\+\s*\d+ (extra )?evil\b/i],
  ['Extra Evil', HINT, /\b(an? )?(extra|additional|another) (evil|minion|demon)\b|\b(becomes?|turns?|made) evil\b|\bevil (townsfolk|outsider|traveller)\b|\b(becomes?|is|are) (an?|the) evil (?!player)\w/i],
  ['Extra Evil', HINT, /\[[^\]]*\b(is|are) (secretly )?evil\b/i],
  ['False Info', SURE, /\bfalse\b|\bmisinformation\b/i],
  ['False Info', HINT, /\bmight be (wrong|incorrect)|\bincorrect\b|\bwrong (info|information|answer)\b|\breversed info/i],
  ['Grim Peeker', SURE, /\bgrimoire\b|\bthe grim\b/i],
  ['Grim Peeker', HINT, /\breminder tokens?\b|\blearn (every|all|each)\b[^.]{0,25}\bcharacters?\b/i],
  ['Hidden', SURE, /\byou (think|do not know|don'?t know)\b[^.]{0,20}\b(you'?re|you are)\b/i, ['outsider']],
  ['Hidden', HINT, /\bhid(e|es|den|ing)\b|\bcovert|\bthinks? (you are|you're|they are) (a|an|the) |\b(don'?t|do not|does ?n[o']t) (know|learn) (you|they|that)\b|\bnot on the sheet\b|\bif (the demon|evil|minions?|a minion|an evil player) (guesses|learns|finds|kills) you\b/i, ['outsider']],
  ['Information', SURE, /\byou (may |might |also )?(privately |secretly |publicly )?learn\b(?! (that )?you (died|have died)\b)|\byou (know|are told|are shown)\b|\byou start knowing\b|^(each|on your|once per|at) [^:.]*(?<!\bplayers),? learn\b|\b(choos|pick|select|guess)\w*\b[^.:]{0,60}?(&|\band\b|,|:) ?(privately |secretly )?learn(ing|s)?\b/i],
  ['Information', SURE, /\bask\b[^.]{0,40}\byes(\/| or )no question|\byou (get|receive) \d+ (extra )?bluffs\b|\byou (may )?see the grimoire\b|\byou both know (which|who|what)\b/i],
  ['Information', HINT, /\b(tells|shows) you\b|\byou (are told|are shown|see|know)\b|(^|[.:,] ?)learn\b/i],
  ['Loud', SURE, /\ball (players )?(learn|know)\b|\beveryone (learns|knows)\b|\bannounc/i],
  ['Loud', SURE, /\b(all players|everyone) starts? (the game )?knowing\b|\bstoryteller\b[^.]{0,80}\bpublicly\b/i],
  ['Loud', HINT, /\bannounce|\bdeclar|\beveryone (learns|knows|is told|hears|sees)|\ball (players )?(learn|know)\b|\bthe (whole )?(town|group) (learns|is told|knows)|\bpublicly (learn|told|revealed|announced)|\bout loud\b|\baloud\b/i],
  ['Madness', SURE, /\bmad(ness)?\b/i],
  // Not "the Storyteller may" or "arbitrary": on tagged pages those are mostly
  // a prompt, a tie-break or random info, and Magic on few of them.
  ['Magic', SURE, /\b(make|makes|made|making|grants?|granted|grant)\b[^.]{0,25}\bwish(es)?\b|\bwish(es)? (made|is granted|are granted|might come true|come true)\b|\bwishes\b/i],
  ['Magic', HINT, /\bsomething (good|bad)\b|\bspells?\b|\bcurses?\b|\bwish(es)?\b|\binvoke\b|\bstoryteller (offers|(will|can|may|might) break)\b/i],
  ['Misregistration', SURE, /\bregister(s|ed|ing)?\b|\bregistration\b/i],
  ['Misregistration', HINT, /\b(might )?(show|appear)s? as\b|\bappears? to be\b/i],
  ['Multi-Kill', SURE, /\bchoose (2|3|two|three|up to (\d|two|three)) (living |alive )?players:? they (all |both )?die\b|\b(2|3|two|three) players die\b|\b(both|all) (of them )?die\b/i],
  ['Multi-Kill', HINT, /\bchoose (2|3|two|three|up to (\d|two|three)|any number of|\d+) (living |alive )?players?\b[^.]{0,30}\b(die|dies|kill)|\b(they both|they all|both|all of them) die\b|\bkills? (2|3|two|three|\d+) players\b|\bkills? (2|3|two|three|all)\b|\banother player (also )?dies\b|\b(choose|kill) (an )?additional\b/i],
  // The Po: one a night, then three.
  ['Multi-Kill', HINT, /\b(they|a player) dies?\b[^]*\bchoose (2|3|two|three|up to (\d|two|three)) players (tonight|instead)\b/i],
  ['Neighbor', SURE, /\bneighbou?r/i],
  ['Neighbor', HINT, /\bnext to\b|\bsat beside\b|\badjacent\b|\b(anti-?|counter-?)?clockwise\b|\bto your (left|right)\b|\bseated\b/i],
  ['Neighbor', HINT, /\b(closest|nearest)\b|\bpairs? of\b|\bin a line\b/i],
  ['Nominations', SURE, /\bnominat/i],
  ['Nonconformist', SURE, /\bunlisted\b|\b(break|breaks|breaking|broke) the rules?\b|\b(new|extra) rules?\b/i],
  ['Nonconformist', HINT, /\bthe rules?\b|\banything goes\b|\bnot on the sheet\b|\bno demon\b|\bmore than one demon|\bgame (continues|does not end|doesn'?t end)\b|\bstoryteller (dies|is executed|can be executed|may break)\b|\bnot a player\b|\brerack\b|\bwhoever (wins|loses),? (wins|loses)\b|\b(non-?|not |un)listed\b|\[[^\]]*\b(no evil|hidden|blank|tokens?|not in the bag|arbitrary|duplicates?|the demon is good|always in play)\b|\bopen (your|their) eyes\b|\boff-script\b/i],
  ['On Death', SURE, /\b(learns?|learned|that) you died\b|\bif you died (today|tonight|yesterday)\b|(?<!even )\b(if|when|after|once) you die\b|(?<!even )\b(if|when) you are (executed|killed)\b|\bupon (your )?death\b|\b(if|when) (the|a) demon kills you\b/i],
  ['On Death', HINT, /\b(if|when|after|once|each time) (a|an|the|any|your|another|that|their|every) [^.]{0,30}\b(?<!about to )(dies|die|died|is killed)\b/i],
  ['On Death', HINT, /\b(if|when) (the|a) demon kills (the|a|an|them)\b|\bwhen they die\b/i],
  // Its own once: not "(once per day)", "at least once per game", or the words
  // quoted as another ability's ("abilities that start with "Once per game"").
  ['Once Per Game', SURE, /(?<!at least )\bonce,? per game\b(?!["\u201d])|\bonly once\b(?! (per|each|a|every) (day|night))|\bonce during the game\b|\(once\b(?! (each )?(per|each|a|every) (day|night))/i],
  ['Outsider Modification', SURE, /\[[^\]]*\d[^\]]*\boutsiders?\b|\[[^\]]*\b(no|extra|fewer|more|all) outsiders?\b/i],
  // Nothing to choose, wake for, guess, visit or learn: always on.
  ['Passive', SURE, t => !/\b(choos\w*|chosen|pick\w*|guess\w*|may|visit\w*|ask|nominat\w*|public\w*|claim\w*|declar\w*|of your choice|wakes?|each (night|day)|once|learn\w*|start knowing)\b/i.test(t)],
  // Someone else privately learns of it. "All players learn" is Loud instead.
  ['Ping', SURE, /\b(a|the|that|each|any|\d+|one|two) (good|evil) players? (also )?(learns?|knows?|is told|are told)\b|\b(the |all |each |any |\d+ )?(minions?|demons?|evil players|good players|evil team|townsfolk|outsiders) (also |each )?(learns?|knows?|is told|are told)\b/i],
  // "The Demon, if chosen, learns who you are", "they learn you are the Nightwatchman".
  ['Ping', SURE, /\b(they|players?|demon|minions?|townsfolk|outsiders?)\b[^.]{0,30}(?<!\byou )\blearns? ((that )?you are\b|who you are\b)|\b(the demon|a minion|minions?|they), if (chosen|[^,.]{0,20}), (also )?learns?\b|\b(they|that player|the demon|a minion) learns? this\b/i],
  ['Ping', HINT, /\bchoose\b[^.]*\bplayers?\b[^.]*\b(is|are) ["'\u201c\u201d]*mad\b/i],
  ['Ping', HINT, /(?<!public\w* [^.]{0,30})\b(they|a (good |evil )?player|that player|the demon|minions?|evil players?|good players?|townsfolk|outsiders?) (also |each )?(learns?|knows?|is told|are told|start knowing)\b|\bknow each other\b|\bknows? you are\b/i],
  ['Poison', SURE, /\bpoison/i],
  ['Protection', SURE, /\bprotect/i],
  // The Monk's and the Soldier's wording, and the Sailor's.
  ['Protection', SURE, /\bsafe from (the|a|all) (demon|attack|kill)|(?<!\beven if [^.]{0,30})\b(can ?not|can't) die\b(?! (any other way|until (both|a|an|the|you)\b))/i],
  ['Protection', HINT, /\bprotect|\b(is|are|you'?re) safe\b|\bsafe from\b|\b(can ?no?t|can't|won'?t|do(es)? ?n[o']t) die\b/i],
  ['Public', SURE, /\bpublic(ly)?\b(?<!\bstoryteller\b[^.]{0,80}\bpublicly)|\bin front of everyone\b|\bout loud\b|\baloud\b/i],
  ['Quiet', HINT, /\bsecret|\bcovert|\bno one (else )?(learns|knows)|\bnobody (learns|knows)|\bunaware|\bwithout (anyone|them|the player) (knowing|learning)|\bpoison|\bdrunk/i, EVIL],
  // "raised" only as a body is raised, never a hand.
  ['Resurrection', SURE, /\bresurrect|\b(rise|rises|risen|rising)\b|\breborn\b|\bregurgitat|\b(is|are|be|was|were|gets?|get) raised\b(?! (their|a|the|your) hand)|\braised from\b|\bback to life|\breviv(e|es|ed)\b|\b(becomes?|is|are) alive again\b|\bno longer dead\b|\breturns? to life/i],
  // The owner's ruling: the word itself is the tag.
  ['Reverse', SURE, /\brevers/i],
  ['Reverse', HINT, /\binvert|\bundo(es|ne)?\b/i],
  ['Reverse', HINT, /\bwhoever (wins|loses),? (loses|wins)\b|\bnegative/i],
  ['Safe', SURE, /\bsafe\b/i],
  ['Safety Net', SURE, /\b(a|another|the|an evil|one) minion becomes the (new )?demon\b|\bif (the|a) demon (dies|would die)\b/i],
  ['Safety Net', HINT, /\b(1st|first) time (the|a) demon (dies|would die)\b|\b(5|five) or more (players|non-travellers|alive)\b|\bif (the|a) demon (dies|would die|is executed)\b|\bif (there is no|no) demon\b|\b(evil|good) would (win|lose)\b|\bgame would end\b|\bbecomes? the (new )?demon\b/i],
  ['Setup', SURE, /\[[^\]]+\]|\bset-?up\b/i],
  ['Single-Kill', SURE, /\bchoose a (living |alive |dead |good |evil )?player[:,]? they die\b/i],
  // "Choose a neighbor: they die", "a character: they die".
  ['Single-Kill', SURE, /\bchoose (a|an|1|one) [^.:,]{0,40}[:,] they die\b/i],
  ['Single-Kill', HINT, /\bchoose (a|an|1|one) [^.:]{0,40}: if [^.:]{0,45}, they die\b|\bto kill (a|an|1|one)\b/i],
  ['Single-Kill', HINT, /\b(kills?|kill) (a|one) player\b|\bchoose a player[^.]{0,30}\bthey die\b/i],
  ['Sober & Healthy', SURE, /\bsober\b|\bhealthy\b/i],
  ['Social', SURE, /\b(speak\w*|spoke|talk\w*|whisper\w*|silen(ces?|ced|cing|t)\b|silently (?!choos)|eye contact|hand signals?|wink\w*|clap\w*|sing|sings|singing|sang|songs?|hug|hugs|hugged|hugging|point(s|ing)? at)\b/i],
  ['Social', HINT, /\bprivate chats?\b|\b(talk|speak|whisper|silen|mute|conversation|wink|clap|sing|hug|hand signal|eye contact|point at|discuss|agree|gender)\w*/i],
  ['Subjective Info', SURE, /\badvice\b|\bclues?\b|\bhints?\b|\blearn something\b|\bstoryteller('s)? (thinks|believes|think|believe)\b/i],
  ['Subjective Info', HINT, /\bstoryteller('s)? (choice|discretion|decides|judge|thinks|opinion)|\b(most|least|best) (beneficial|helpful|interesting|important|suspicious|likely|responsible)\b|\bhelped (your team )?the most\b|\bhints?\b|\bclues?\b|\badvice\b|\briddle|\brelated to\b|\bhow (help|use)ful\b/i],
  ['Subjective Info', HINT, /\bhow (accurate|close) you\b/i],
  // "thinks" on its own too, but "the Storyteller thinks" is Subjective Info.
  ['Think', SURE, /\b(you|they|he|she) (think|thinks|believe|believes) (you|they|he|she|it) (are|is|were)\b|\bthinks? (they are|it is|you are|he is|she is|you're|they're|it's)\b|\bmight think\b|(?<!storyteller )\bthinks\b/i],
  ['Think', HINT, /\bthinks?\b|\bbelieves?\b/i],
  ['Timer', SURE, t => String(t).split(/[.!?]\s/).some(x => /\b(wins?|loses?)\b/i.test(x) &&
    /\b(after|on|by|before|until|at) (the end of )?(day|night|dusk|dawn) (\d+|two|three|four|five|six|x)\b|\b(after|by|on|in) (\d+|two|three|four|five|six|x) (days|nights)\b|\b(\d+(st|nd|rd|th)|third|fourth|fifth|sixth|final) (day|night)\b/i.test(x))],
  ['True Info', SURE, /\btrue info|\btrue information\b/i],
  ['True Info', HINT, /\btrue\b|\baccurate info/i],
  ['Votes', SURE, /\bvot(e|es|ed|ing|er|ers)\b|\bmajority\b/i],
  // A keyword (the owner's ruling): any win or lose wording, except losing
  // an ability, a vote, a token, "it" or a round of roshambo, which is not
  // about the game's outcome.
  ['Win/Loss Condition', SURE, /\b(wins?|winning|winners?|loses?|losing|losers?|victory)\b(?! ((their|its|your|an?|the|this|that|his|her|all|any) )?(\w+ )?(abilit|power|vote|token|ghost))(?<!\blos(e|es|ing)(?= (it|them|roshambo)\b))(?<!\bhelp (you |your team |good |evil )?(to )?win)(?<!\b(is|are) winning)|\bgame ends\b|\bend(s|ing)? the game\b/i],
  ['You Start Knowing', SURE, /\bstarts? (the game )?knowing\b/i],
];

/* Which cues this character's ability trips: {sure: [tag], hint: [{tag, words}]}.
   A sure tag is never also a hint, and a kill that escalates or doubles is
   Multi-Kill, so it does not also count as a sure Single-Kill. */
export function cueTags(char) {
  const text = straight(char.ability), team = String(char.team || '').toLowerCase();
  const sure = new Set(), hint = new Map();
  for (const [tag, level, test, teams] of CUES) {
    if (teams && !teams.includes(team)) continue;
    if (typeof test === 'function') { if (test(text, char)) (level === SURE ? sure.add(tag) : hint.set(tag, hint.get(tag) || '')); continue; }
    const m = text.match(test);
    if (!m) continue;
    if (level === SURE) sure.add(tag); else if (!hint.get(tag)) hint.set(tag, m[0]);
  }
  if (hint.has('Multi-Kill') && sure.delete('Single-Kill')) hint.set('Single-Kill', hint.get('Single-Kill') || '');
  for (const t of sure) hint.delete(t);
  return { sure: [...sure], hint: [...hint].map(([tag, words]) => ({ tag, words })) };
}

/* What an ability has to say before the MODEL may give it a tag. These are
   the rulings that turn on a word ("Mentions death at all", "can only be used
   once"), and the model hands them out without it: over the first 1,071 saves
   it gave Once Per Game to "Once per day" and Information to abilities nobody
   learns anything from. Wide on purpose: they stop only what cannot be right.
   A tag that writers put on invented wording (a "Hangover" for Drunkenness)
   has no row. Nothing here touches the cues. */
const NEEDS = {
  'Binary Info': /\b(learn|know|told|tell|see|sees|show|info|nod|answer|ask|yes|confirm|guess|if\b|whether)/i,
  'Day Deaths': /\b(die|dying|dead|death|kill|murder|sla(y|in)|sacrific|flames)/i,
  'Death': /\b(die|dying|dead|death|kill|murder|sla(y|in)|sacrific|resurrect|reviv|surviv|liv(e|es|ed|ing)\b|alive|execut|flames)/i,
  'Even If Dead': /\b(die|dying|dead|death|kill|execut|alive|liv(e|es|ed|ing)\b|ghost)/i,
  'Execution': /\b(execut|exil|(on|off) the block)/i,
  'Execution Failure': /\b(execut|exil)/i,
  'Information': /\b(learn|know|told|tell|see|sees|seeing|show|info|discover|find|detect|hear|answer|ask|reveal|advice|hint|clue|grimoire|guess|bluffs?\b|(your|their) eyes|wakes? (with|together))/i,
  'Madness': /\b(mad|madness|must|claim|convinc|pretend|act as)\b/i,
  'Misregistration': /\b(regist|appear|seem|show|count|treat|consider|detect|as if|as though)|\bis the demon"/i,
  'Multi-Kill': /\b(die|dying|dead|death|kill|murder|sla(y|in)|sacrific)/i,
  'Nominations': /\b(nomin|exil|(on|off) the block)/i,
  'On Death': /\b(die|dying|dead|death|kill|murder|sla(y|in)|sacrific|execut)/i,
  'Once Per Game': /\bonce\b(?! (each )?(per|each|a|every) (day|night))|\b(1st|first|one|single)[- ](time|use|day|night)\b|\b(on|after|until|by) (day|night) (\d|one|two|three)/i,
  'Outsider Modification': /\boutsider|\[[^\]]*[+\u00b1\u2212-]/i,
  'Safe': /\bsafe/i,
  'Single-Kill': /\b(die|dying|dead|death|kill|murder|sla(y|in)|sacrific)/i,
  'Sober & Healthy': /\b(sober|health|drunk|poison)/i,
  'Timer': /\b(wins?|winning|loses?|losing|victory|game (ends|is over))\b/i,
  'True Info': /\b(true|truth|correct|accura|info|statement|honest)/i,
  'Votes': /\b(vot(e|es|ed|er|ers|ing)\b|majority|ballot|(on|off) the block)/i,
  'Win/Loss Condition': /\b(wins?|won|winning|winners?|loses?|losing|lost|losers?|victory|victorious)\b|\bgame (ends|is over)\b|\bend(s|ing)? the game\b/i,
  'You Start Knowing': /\bstart|\byou know\b|\b(1st|first) (day|night)\b/i
};
// The words above are English: an ability in another language is not held to them.
const ENGLISH = /\b(the|you|your|you're|players?|each|they|evil|good)\b/i;
export function heldUp(char, tags) {
  const text = straight(char.ability);
  if (!ENGLISH.test(text)) return tags;
  return tags.filter(t => !Object.hasOwn(NEEDS, t) || NEEDS[t].test(DYING.has(t) ? offLasts(text) : text));
}
// "Even if you're dead" is not the death these need.
const DYING = new Set(['Day Deaths', 'Multi-Kill', 'On Death', 'Single-Kill']);

/* The tags the model hands out most freely when nothing points to them.
   With no wording hint, and fewer than two of the examples it was shown
   carrying the tag, writers who edited their tags took these off 28 times
   and kept them 6. Every other tag stays the model's to give. */
const BACKED = new Set(['Binary Info', 'Extra Evil', 'Subjective Info']);
export function backedUp(char, tags, examples) {
  // Too few examples to say anything by their silence.
  if (examples.length < EXAMPLES) return tags;
  const hinted = new Set(cueTags(char).hint.map(h => h.tag)), shown = examples.map(exampleTags);
  return tags.filter(t => !BACKED.has(t) || hinted.has(t) || shown.filter(x => x.includes(t)).length > 1);
}

export const splitTags = s => String(s || '').split(',').map(x => x.trim()).filter(Boolean);

/* The tagged rows whose abilities are most like this one, compared the way
   Grimoire Forge's Similar Characters compares them (ability-match.js: word
   stems and pairs of neighbours, "dies" and "is killed" the same). Dividing by
   the square root of an ability's size keeps long ones, which share a word or
   two with everything, from filling the list; dividing by all of it finds
   closer matches but only ever the same few tags. Measured on 767 pages saved
   after the button was used: 80% of the tags that take judgement now appear in
   the examples (71% on shared words alone, eight of them).
   The index is kept per list of rows, and each row's words per row, so only
   the first press on a new feed pays for reading 3,700 abilities. */
const _bags = new WeakMap(), _indexes = new WeakMap();
const bagOf = r => { let b = _bags.get(r); if (!b) _bags.set(r, b = AbilityMatch.read(r.ability, r.name).bag); return b; };
function exampleIndex(rows) {
  let ix = _indexes.get(rows);
  if (ix) return ix;
  const docs = [];
  for (const r of rows) {
    const o = withChineseTags(r);
    if (o.ability && splitTags(o.tags).length) docs.push({ row: o, bag: bagOf(r) });
  }
  for (const r of OFFICIAL_ROWS) docs.push({ row: r, bag: bagOf(r) });
  const found = new Map(); // word -> [[doc, weight in that doc], ...]
  docs.forEach((d, i) => d.bag.forEach((w, k) => { const l = found.get(k); if (l) l.push([i, w]); else found.set(k, [[i, w]]); }));
  const size = new Float64Array(docs.length);
  found.forEach(l => { const rare = Math.log(1 + docs.length / (1 + l.length)); for (const [i, w] of l) size[i] += w * w * rare; });
  _indexes.set(rows, ix = { docs, found, size });
  return ix;
}
export function pickExamples(char, rows, k = EXAMPLES) {
  const { docs, found, size } = exampleIndex(rows);
  const name = String(char.name || '').toLowerCase(), team = String(char.team || '').toLowerCase();
  const same = r => (char.slug && r.slug === char.slug) || (name && String(r.name || '').toLowerCase() === name);
  const score = new Float64Array(docs.length);
  AbilityMatch.read(char.ability, char.name).bag.forEach((w, key) => {
    const l = found.get(key);
    if (!l) return;
    const rare = Math.log(1 + docs.length / (1 + l.length));
    for (const [i, v] of l) score[i] += w * v * rare;
  });
  const ranked = [];
  docs.forEach((d, i) => {
    if (!score[i] || same(d.row)) return;
    // size is the squared length, so its fourth root is the length's square root.
    ranked.push([score[i] / Math.pow(size[i], 0.25) * (d.row.team === team ? 1.15 : 1) *
      // A page an admin checked by hand is the surest example of all.
      (d.row.checked ? 1.5 : 1), d.row]);
  });
  ranked.sort((a, b) => b[0] - a[0]);
  const off = ranked.filter(x => x[1].official).slice(0, Math.min(OFFICIAL_EXAMPLES, k));
  const rest = ranked.filter(x => !x[1].official).slice(0, k - off.length);
  return [...off, ...rest].sort((a, b) => b[0] - a[0]).map(x => x[1]);
}

/* A wiki page that is a Chinese-edition official character (Temple Fair, The
   Storm Is Coming) has the official wiki's tags added to its own. It does not
   count as an official example: nobody has tagged those by hand. "Limited
   uses" only means Once Per Game when it says once. */
function withChineseTags(r) {
  if (r.checked) return r;
  const extra = OFFICIAL_WIKI_TAGS[r.slug];
  if (!extra || !Object.hasOwn(OFFICIAL_WIKI_TAGS, r.slug)) return r;
  const add = splitTags(extra).filter(t => t !== 'Once Per Game' || /\bonce\b/i.test(r.ability || ''));
  return { ...r, tags: [...new Set([...splitTags(r.tags), ...add])].join(', ') };
}

/* An example's tags as the model is shown them: its own, plus what the sure
   cues say, so the examples follow the owner's wording rulings (Death on any
   death, Setup on any [bracket]) even where its taggers missed one. */
export function exampleTags(r) {
  // Checked by hand: those ARE its tags, and the cues were already overruled.
  if (r.checked) return splitTags(r.tags).filter(t => BY_LOWER.has(t.toLowerCase()));
  return [...new Set([...splitTags(r.tags), ...cueTags(r).sure])].filter(t => BY_LOWER.has(t.toLowerCase()));
}

const clip = (s, n) => String(s || '').replace(/\s+/g, ' ').trim().slice(0, n);

export function buildMessages(char, examples) {
  const list = SUGGESTABLE.map(t => '- ' + t + ': ' + ruling(t)).join('\n');
  const ex = examples.map(r => 'Character: ' + clip(r.name, 80) + ' (' + r.team + (r.official ? ', official' : r.checked ? ', checked' : '') + ')\nAbility: ' +
    clip(r.ability, 400) + '\nTags: ' + exampleTags(r).join(', ')).join('\n\n');
  const cues = cueTags(char);
  const cueLine = (cues.sure.length ? '\nAlready certain from its wording (do not repeat): ' + cues.sure.join(', ') + '.' : '') +
    (cues.hint.length ? '\nWording that may point to a tag (keep one only if it really applies): ' +
      cues.hint.map(h => h.tag + (h.words ? ' ("' + clip(h.words, 40) + '")' : '')).join(', ') + '.' : '');
  return [
    { role: 'system', content:
      'You tag homebrew characters for a Blood on the Clocktower wiki. Choose only tags from this list ' +
      'that clearly apply to the character\'s ability. Most characters have 2 to 5 tags.\n\n' + list +
      '\n\nAnswer with JSON only, like {"tags": ["Information", "Neighbor"]}.' },
    { role: 'user', content:
      (ex ? 'Characters already tagged (tags marked checked or official are the most reliable):\n\n' + ex + '\n\nNow this one:\n' : '') + 'Character: ' + clip(char.name, 80) +
      ' (' + clip(char.team, 20) + ')\nAbility: ' + clip(char.ability, 600) + cueLine + '\nTags:' }
  ];
}

/* Whatever came back, reduced to tags on the list. JSON first; if the model
   wrapped or broke it, any tag name it wrote out still counts. */
export function parseTags(text) {
  const s = String(text || '');
  let picked = [];
  const m = s.match(/\{[\s\S]*\}/);
  if (m) { try { picked = JSON.parse(m[0]).tags || []; } catch (e) {} }
  if (!Array.isArray(picked) || !picked.length) {
    picked = SUGGESTABLE.filter(t => new RegExp('"' + t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '"', 'i').test(s));
  }
  return [...new Set(picked.map(t => BY_LOWER.get(String(t).trim().toLowerCase())).filter(Boolean))];
}

/* The model's answer plus the sure cues. With no model to ask (the binding
   is off, it failed, or the scorer asked for model 'phrases') the sure cues
   are the answer on their own, so the button still helps. */
// $ per million tokens [input, output], from Cloudflare's Workers AI price
// list. A model not listed is charged as if it were an expensive one, so a
// typo in the dashboard's model box can never be the cheap path.
export const AI_PRICES = {
  '@cf/google/gemma-4-26b-a4b-it': [0.10, 0.30],
  '@cf/meta/llama-3.3-70b-instruct-fp8-fast': [0.293, 2.253],
  '@cf/meta/llama-3.1-70b-instruct-fp8-fast': [0.293, 2.253],
};
const UNLISTED_PRICE = [1.5, 5];
export const aiPrice = model => AI_PRICES[String(model).replace(/:think$/, '')] || UNLISTED_PRICE;
export const aiMaxTokens = model => /:think$/.test(model) ? 1500 : 300;

// meter(model, {prompt_tokens, completion_tokens}) is told what each call
// used; the Worker turns it into dollars for its daily ceiling.
export async function suggestTags(env, char, rows, model = AUTOTAG_MODEL, meter) {
  const sure = cueTags(char).sure;
  let picked = [];
  if (model !== 'phrases') {
    try {
      if (!env.AI) throw Object.assign(new Error('Tag suggestions are not switched on yet.'), { public: true });
      // Thinking off: it is most of the wait, for an answer that is one short
      // list. "model:think" turns it back on, so the scorer can compare.
      const think = /:think$/.test(model), name = model.replace(/:think$/, '');
      // temperature 0: the same character gets the same answer every press,
      // so a change in the dashboard's scores is a real change, not chance.
      const examples = pickExamples(char, rows);
      const opts = { messages: buildMessages(char, examples), max_tokens: aiMaxTokens(model), temperature: 0 };
      if (/gemma-4/.test(name)) opts.chat_template_kwargs = { enable_thinking: think };
      let out;
      try { out = await env.AI.run(name, opts); }
      finally {
        // No usage on the answer (or no answer): charge the most it could
        // have been, a token per 3 characters of prompt and the full reply.
        const u = out && out.usage;
        if (meter) meter(model, u && u.prompt_tokens != null ? u
          : { prompt_tokens: Math.ceil(JSON.stringify(opts.messages).length / 3), completion_tokens: opts.max_tokens });
      }
      const text = typeof out === 'string' ? out
        : out && (out.response ?? (out.choices && out.choices[0] && out.choices[0].message && out.choices[0].message.content));
      picked = backedUp(char, heldUp(char, parseTags(typeof text === 'string' ? text : JSON.stringify(text || ''))), examples);
    } catch (e) {
      if (!sure.length) throw e;
    }
  }
  return [...new Set([...sure, ...picked])];
}

/* The admins' answer key (the dashboard's "Check tags"): slug -> the tags a
   person confirmed. Those rows take the checked tags in place of their own,
   which makes them the examples the model is shown first. The same rows and
   checks give the same list back, so the example index made for it is reused. */
const _applied = new WeakMap();
export function applyChecks(rows, checks) {
  if (!checks || !checks.size) return rows;
  const had = _applied.get(rows);
  if (had && had.checks === checks) return had.out;
  const out = rows.map(r => checks.has(r.slug) ? { ...r, tags: checks.get(r.slug).join(', '), checked: true } : r);
  _applied.set(rows, { checks, out });
  return out;
}
