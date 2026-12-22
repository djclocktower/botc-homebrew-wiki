# Online rooms and voice (the Grimoire)

A Storyteller opens a room from the Grimoire and sends the link; players join
from their phones, see the Town Square, vote, nominate, send notes, get their
character, and talk. Asked for by the owner (2026-12), built on top of the
Grimoire: a game with no room works exactly as before.

## Switching it on (once)

It ships **off**. Nothing on the site changes until the last step.

1. **The rooms Worker.** Cloudflare dashboard, Workers & Pages, Create, import
   this repository. Name `botc-rooms`, **root directory `rooms`**, deploy
   command `npx wrangler deploy`, builds for other branches **off**. It adds
   its own route, `botchomebrew.wiki/api/play/*`.
2. **Voice (optional).** Dashboard, Realtime, Serverless SFU, create an app.
   On the `botc-rooms` Worker, Settings, Variables and Secrets, add its two
   values as type **Secret**: `REALTIME_APP_ID` and `REALTIME_APP_SECRET`.
   Without them rooms work and the voice button is not drawn. For people on
   strict networks, a TURN key (Realtime, TURN) as `TURN_KEY_ID` and
   `TURN_KEY_API_TOKEN`.
3. **The switch.** The wiki's Dashboard, Site, Online play: Off, Testing
   (only admins open rooms, anybody with the link joins) or On. Off stops new
   rooms and new people; a game already going finishes.

Before turning it On for everyone: The Pandemonium Institute's community
policy does not allow recreating a product of the type they offer, and they
have an app of their own. Ask them first. Never charge for it.

**Cost.** Rooms fit in the paid Workers plan. Voice is $0.05 a GB after 1,000
GB a month free. `VOICE_GB_MONTH` in `rooms/wrangler.toml` (900) stops voice
for the rest of the month before that is reached. It is our own estimate of
the traffic, so check Cloudflare's figure too.

## The pieces

| File | Job |
|---|---|
| `rooms/index.js` | the front door: who is asking, may they, which room |
| `rooms/room.js` | `Room`, a Durable Object: one game, its people and sockets |
| `rooms/lobby.js` | `Lobby`, one Durable Object: codes, the open list, the month's voice |
| `rooms/sfu.js` | the calls to Cloudflare Realtime |
| `assets/grimoire-live.js` | the room in the page: lobby, bar, cards, notes, requests |
| `assets/grimoire-voice.js` | the microphone; loaded when somebody joins voice |
| `assets/play-admin.js` | the dashboard card |

**Why a second Worker.** A Worker with a Durable Object has no preview
addresses and cannot be uploaded as a version, which is how this repository's
pull requests are previewed. So the wiki's Worker stays as it was. It answers
`/api/play/*` itself only where the rooms Worker is not deployed
(`{ready: false}`), and the menu then has no Play online.

**Who somebody is** comes from the wiki: the rooms Worker passes the cookie to
`GET /api/play-access` over a service binding, which answers `{mode, user,
banned}`. When it cannot ask, it lets nobody in. The switch is the `settings`
key `play_online`; `POST /api/admin/play` sets it.

## What must stay true

- **The Storyteller's browser holds the game.** The room gets only what
  `publicState()` and `publicLog()` in grimoire-live.js build: names, the
  living and dead, votes, the nomination, the phase, Travellers. Never notes,
  reminders, characters, claims or bluffs. A new field on a seat is private
  until it is added there on purpose.
- **A death in the night is not sent until dawn**, nor its log line.
- **A character goes to one socket**: the person in that seat. It is what they
  are told, not what they are: the pass-the-phone screen is reused, so a Drunk
  is asked about before anything is sent.
- **Once characters are out, a seat is asked for**, never taken: the seat
  brings its character with it.
- **The server decides who hears whom** (`hears()` in room.js). A voice
  somebody may no longer hear is closed at Cloudflare, not only in the page.
  Day: everyone. Night or Quiet: only the Storyteller is heard. The
  Storyteller may speak with one player alone; two or more may talk in
  private by day, and the Storyteller sees that they do.
- **A guest's page can touch nothing**: only the actions in `GUEST`
  (grimoire.js) run, nothing is saved, and their own game is left alone. Their
  guesses and notes are theirs (`botc_room_own`).
- **Everything a room sends is somebody else's text**: escaped, as a script
  from a file is.
- **No accounts needed to join by link; opening a room needs one.** A room on
  the open list takes members only. One room each, 30 people.
- A browser is known by a token (`botc_rooms`); the room stores its hash. The
  host's is a separate one, so a Storyteller can open their own link as a
  player. A removed member stays out; a removed guest could come back under
  another name, which is what Lock the room is for.
- A room ends when its host closes it, after two hours with nobody there, or
  after sixteen hours. Nothing is kept: no recording, no notes, no history.

## Messages

JSON over one WebSocket, `/api/play/room/{code}/ws`; first `hello {token,
name}`, answered by `welcome` or `refused`. The two tables in room.js are the
whole list: `ANY` (what everybody may send) and `HOST` (only the Storyteller).
Close codes from 4000 mean do not come back; anything else reconnects.

Voice is two connections each, one up and one down, asked for with `{t: 'v',
op, q}` and answered with the same `q`. The app's secret and the session ids
never reach a browser.

## Tests

- `migration/tests/rooms.test.mjs`: the rooms Worker's rules. In the suite.
- `migration/tests/play.test.mjs`: the wiki's half.
- `migration/tests/browser/grimoire-rooms.mjs`: a whole game in seven
  browsers with real audio, against the rooms Worker in Cloudflare's own
  runtime and a stand-in for Realtime. Every message a player receives is
  searched for secrets. By hand; its header says how. Run it after touching
  any of the files above.

Not covered: Cloudflare's real Realtime service, and real phones. Try voice on
Testing with two phones before turning it On.
