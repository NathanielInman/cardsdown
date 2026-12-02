<p align="center">
  <img src="docs/assets/mark.svg" width="48" alt="">
</p>

<h1 align="center">Cards Down</h1>

<p align="center">
  <img src="docs/assets/hero.svg" width="100%" alt="A Cards Down room: teammates' cards land face down on a green poker table while the side panel ticks them off, and Jo picks a 5. A click on Reveal cards flips the table to a split vote from 3 to 13 with Ana and Fatima outlined, the stats fill in (average 6.3, median 5, 57 percent agreement) and a prompt asks to hear from Ana and Fatima first. A click on Next round clears the table and Round 1 lands in the round log with a 5.">
</p>

<p align="center">
  <b>Planning poker for the team, with nothing else on the screen.</b><br>
  Open a room, send the link, everyone types a name and votes.<br>
  No ads, no accounts, no backlog to import. The table fills whatever screen it's on,<br>
  follows your light or dark setting, and names who should talk first when the vote splits.
</p>

<p align="center">
  <a href="https://cardsdown.com"><img src="https://img.shields.io/badge/play-cardsdown.com-21614a" alt="cardsdown.com"></a>
  <a href="https://github.com/NathanielInman/cardsdown/actions/workflows/ci.yml"><img src="https://github.com/NathanielInman/cardsdown/actions/workflows/ci.yml/badge.svg" alt="CI"></a>
  <img src="https://img.shields.io/badge/Cloudflare-Workers%20%C2%B7%20Durable%20Objects-d8a445" alt="Cloudflare Workers and Durable Objects">
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-6e2a25" alt="MIT license"></a>
</p>

<table>
  <tr>
    <td width="50%"><img src="docs/assets/screens/voting.png" alt="A room mid-round: four teammates' cards face down around the table, two still thinking, the round labelled PLAT-212 Rate-limit the CSV export, and the side panel listing who has voted."></td>
    <td width="50%"><img src="docs/assets/screens/revealed.png" alt="The same room after the reveal: a split vote from 3 to 13 with Ana and Fatima outlined in red, average 6.3, median 5, 57 percent agreement, the vote chart, and a prompt to hear from Ana and Fatima first."></td>
  </tr>
  <tr>
    <td colspan="2" align="center"><sub><b>A round.</b> Cards stay face down until anyone reveals. Then the side panel shows the spread, and the round lands in the log when you move on.</sub></td>
  </tr>
</table>

<table>
  <tr>
    <td width="70%"><img src="docs/assets/screens/home.png" alt="The Cards Down landing page in dark mode: Estimate together. Cards down until the reveal. A room name field reading cardsdown.com/r/platform and an Open room button, beside a fan of cards on a green table."></td>
    <td width="30%"><img src="docs/assets/screens/phone.png" alt="The room on a phone in dark mode: the table fills the width with seats around it and the hand of cards below."></td>
  </tr>
  <tr>
    <td colspan="2" align="center"><sub><b>Landing page and phone.</b> Pick a room name your team will reuse every sprint. On a phone the table comes first and your hand sits under it.</sub></td>
  </tr>
</table>

---

## Using it

Go to [cardsdown.com](https://cardsdown.com), name a room (`platform`, `mobile-squad`) and share the link. The same name gives the same room every sprint. Anyone with the link can join, so pick something your team will recognize rather than a secret.

| In the room | |
|---|---|
| **Vote** | Click a card, or press <kbd>0</kbd> <kbd>1</kbd> <kbd>2</kbd> <kbd>3</kbd> <kbd>5</kbd> <kbd>8</kbd> <kbd>?</kbd>. Click it again to take it back. |
| **Reveal** | The button on the table or <kbd>R</kbd>. Anyone can reveal. Turn on **Auto-reveal** to flip as soon as everyone seated has voted. |
| **Next round** | <kbd>N</kbd> logs the most common vote and clears the table. **Vote again** clears it without logging. |
| **Label** | Optional. Type a ticket key or a few words on the table and it travels with the round into the log. |
| **Watch** | Click your name and tick *Just watching* to sit out without blocking auto-reveal. |
| **Round log** | Grouped by day. **Copy** puts the latest day on your clipboard for a ticket or Slack. |

The deck is `0 ½ 1 2 3 5 8 13 21 ? ☕`. Question marks and coffee cards never count toward the average. When the lowest and highest votes are three or more cards apart (3 and 13, or 2 and 8), both are outlined and named so they speak first.

Nothing to configure and nothing kept that you don't need: no accounts, no analytics, no request logs, no third-party scripts or fonts. A room nobody has used for six hours starts back at round 1, and one nobody has used for 90 days is deleted.

## How it works

```
browser ──WebSocket──▶ Worker (cardsdown.com) ──▶ Room Durable Object, one per room name
   ▲                         │                         seats, votes, label, round log
   └── static files ◀────────┘ public/
```

- [`src/index.ts`](src/index.ts) is the Worker. It redirects `www`, serves `/r/:room` with that room's name in the title and link preview, and routes `/ws/:room` sockets to the room's Durable Object. Everything else is a static file from [`public/`](public).
- [`src/room.ts`](src/room.ts) is the `Room` Durable Object. It sends each socket its own view, so other people's cards never leave the server before the reveal. Each browser has a private id that only the server sees; everyone else sees a separate seat id, so nobody can take over another person's seat. The round log records exactly the cards on the table. Sockets use the hibernation API, so a quiet room costs nothing between meetings.
- Limits keep one person from spoiling a room: 100 connections per room (40 from one network), connections that don't join within 10 seconds are closed when space is needed, and a socket sending more than about 10 messages a second is dropped. Names and labels lose invisible and text-reversing characters.
- [`public/logic.js`](public/logic.js) holds the deck and the vote summary (average, median, agreement, split), shared by the browser and the Worker.
- [`public/room.js`](public/room.js) and [`public/home.js`](public/home.js) are the pages: plain ES modules with no build step and no framework.
- Fonts are [Bricolage Grotesque](https://github.com/ateliertriay/bricolage), [Instrument Sans](https://github.com/Instrument/instrument-sans) and [IBM Plex Mono](https://github.com/IBM/plex), served from the site itself under the SIL Open Font License ([`licenses/`](licenses)).

## Running your own

Needs Node 24 or later.

```sh
npm install
npm run dev      # wrangler dev on http://localhost:8787
npm test         # vote summary unit tests
npm run smoke    # end-to-end against the running `npm run dev` (start that first, in another terminal)
```

The smoke test covers voting, hidden votes, the reveal, the round log, auto-reveal, observers, identity and origin checks, and flood limits.

To deploy under your own domain, change the `routes` in [`wrangler.jsonc`](wrangler.jsonc) and the `wss://` host in [`public/_headers`](public/_headers), then `npm run deploy` (typecheck, tests, `wrangler deploy`). `node test/smoke.mjs https://your.domain` checks the live site. A team fits comfortably in the Workers free plan.

The pictures are generated: `npm run hero` redraws the animated hero above ([`docs/assets/hero.py`](docs/assets/hero.py)), and `npm run images` renders the link preview (`public/og.png`) and these screenshots in headless Chrome against a throwaway local server. It looks for Chrome at `/usr/bin/google-chrome-stable`; set `CHROME` to point elsewhere (on a Mac, `/Applications/Google Chrome.app/Contents/MacOS/Google Chrome`).

## License

[MIT](LICENSE)
