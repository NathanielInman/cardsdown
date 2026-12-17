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
| **Reveal** | The button on the table or <kbd>R</kbd>. Anyone can reveal. Turn on **Auto-reveal** to flip as soon as everyone seated has voted. A seat whose connection drops stays at the table for a few seconds in case it's reconnecting. |
| **Next round** | <kbd>N</kbd> logs the round and clears the table. The log records the most common card (a tie goes to the larger one), or, when no card repeats, the card nearest the median. **Vote again** appears after a reveal and clears the table without logging. |
| **Label** | Optional. Type a ticket key or a few words on the table and it travels with the round into the log. |
| **Watch** | **Just watch** beside your cards sits you out without blocking auto-reveal, and **Take a seat** brings you back. Watching is set per room. |
| **Name** | Asked once per browser and shared by every room. Leave it blank to get a random one like *Teal Heron*. Click your name in the top bar to change it. |
| **Round log** | Grouped by day. Click a round's label, or the blank where one would go, to add or fix it after the fact: <kbd>Enter</kbd> saves, <kbd>Esc</kbd> cancels, <kbd>Tab</kbd> saves and moves to the next older round without one. Everyone sees the change and who made it. **Copy** puts the latest day on your clipboard for a ticket or Slack. **Clear** asks twice, says who cleared it, and can be undone for ten minutes. |

The deck is `0 ½ 1 2 3 5 8 13 21 ? ☕`. Question marks and coffee cards never count toward the average, but they do count against agreement: the table only glows for consensus when everyone played the same number. When the lowest and highest votes are three or more cards apart (3 and 13, or 2 and 8), both are outlined and named so they speak first. Reveals, revotes, clearing the log and auto-reveal changes show who did them.

Every seat shows its owner's name; a second "Ana" joins as "Ana 2". On a crowded table the name tags shrink to initials (tap one to see the name), and if the seats still don't fit, the last one becomes a "+N" chip while the side panel lists everyone. A tab that stays in the background for 30 minutes leaves the room and rejoins when you come back.

Nothing to configure and nothing kept that you don't need: no accounts, no analytics script, no request logs, no third-party scripts or fonts. (Cloudflare counts requests at its edge, as it does for every site it serves, and those totals are the only usage figures anyone reads.) A room nobody has used for six hours starts back at round 1 (a round left revealed is logged first), and one nobody has used for 90 days is deleted.

## How it works

```
browser ──WebSocket──▶ Worker (cardsdown.com) ──▶ Room Durable Object, one per room name
   ▲                         │                         seats, votes, label, round log
   └── static files ◀────────┘ public/
```

- [`src/index.ts`](src/index.ts) is the Worker, and it only runs for `/r/*` and `/ws/*` (`run_worker_first` in [`wrangler.jsonc`](wrangler.jsonc)). It serves `/r/:room` with that room's name in the title and link preview, and routes `/ws/:room` sockets to the room's Durable Object, only over HTTPS and only from a page on the same site. Everything else is a static file from [`public/`](public) that Cloudflare serves without running any code.
- [`src/room.ts`](src/room.ts) is the `Room` Durable Object. It sends each socket its own view, so other people's cards never leave the server before the reveal. Each browser has a private id that only the server sees; everyone else sees a separate seat id, so nobody can take over another person's seat. The round log records exactly the cards on the table. Sockets use the hibernation API, so a quiet room costs nothing between meetings.
- Limits keep one person from spoiling a room:
  - 100 connections per room and 40 per network (an IPv4 address, or an IPv6 /64). When the room is full, the network holding the most connections gives up a watcher or someone who hasn't voted.
  - A connection that doesn't join within 10 seconds is closed. A seat whose connection goes quiet (a sleeping laptop) fades and shows as "may be away" after 90 seconds, and is dropped after 3 minutes; auto-reveal waits for it until then. Keep-alive pings don't wake the room, so while anyone is seated an alarm wakes it when a seat is due to turn quiet or be dropped: about once a minute in a healthy room, each alarm one row write. A seat whose connection closes is held for 5 seconds so a reconnecting tab doesn't blink out.
  - About 10 messages a second per connection; floods, binary frames and oversized messages close it.
  - Names need a visible letter, digit or symbol. Names and labels lose invisible, blank-looking and text-reversing characters.
  - A room writes to storage at most once every two seconds, however fast people click.
- [`public/logic.js`](public/logic.js) holds the deck and the vote summary (average, median, agreement, split), shared by the browser and the Worker.
- [`public/room.js`](public/room.js) and [`public/home.js`](public/home.js) are the pages: plain ES modules with no build step and no framework.
- Fonts are [Bricolage Grotesque](https://github.com/ateliertriay/bricolage) and [Instrument Sans](https://github.com/Instrument/instrument-sans), served from the site itself under the SIL Open Font License ([`licenses/`](licenses)); labels use the system monospace font.

## Crawlers and bots

Rooms are for people, so the site avoids spending anything on crawlers:

- Static files never run the Worker, so crawling the landing page, fonts or `robots.txt` costs nothing.
- [`robots.txt`](public/robots.txt) keeps search engines out of rooms, lets chat apps read room links for their previews, and keeps AI crawlers and SEO bots out entirely.
- Room pages answer known AI crawlers, SEO bots, scraping libraries and headless browsers with a short 403, before anything else runs. Slack, Teams, Discord, iMessage and other link previewers still get the preview.
- On cardsdown.com itself, Cloudflare also blocks AI training, search, user and agent bots for the whole site, refuses anything but GET and HEAD, refuses room sockets without the site's Origin, and redirects `www`, all before the Worker runs. These are zone settings, not in this repo.
- A room only wakes when a browser that has typed a name opens its WebSocket: the page doesn't connect until you join, and sockets without the site's Origin are refused by the Worker.

## Running your own

Needs Node 24 or later.

```sh
npm install
npm run dev      # wrangler dev on http://localhost:8787
npm run ci       # typecheck, vote summary unit tests and the end-to-end suites
```

`npm install` also points git at [`.githooks`](.githooks), whose pre-push hook runs `npm run ci`, the same command CI runs. The end-to-end suites (`npm run e2e`, [`test/e2e.mjs`](test/e2e.mjs)) each start their own throwaway `wrangler dev` on a free port. The smoke test covers voting, hidden votes, the reveal, the round log, auto-reveal, observers, names, undo, identity, origin and crawler checks, and flood limits. The session reset and dead-connection cleanup take hours and minutes in production, so their suite runs against a server with those timeouts cut to seconds (`TIMEOUT_VARS` in [`test/helpers.mjs`](test/helpers.mjs)):

```sh
npm run timeouts       # just that suite
npm run dev:timeouts   # a server on :8787 with the short timeouts, to watch them in a browser
npm run smoke          # the smoke test against the running `npm run dev`
```

To deploy under your own domain:

1. Change the `routes` in [`wrangler.jsonc`](wrangler.jsonc).
2. Replace `cardsdown.com` in [`public/_headers`](public/_headers) (the `wss://` host), and in the canonical and Open Graph tags (`og:url`, `og:image`) of [`public/index.html`](public/index.html) and [`public/room.html`](public/room.html). Room pages rewrite `og:url` themselves, but the image address is fixed.
3. In the Cloudflare dashboard for the zone, turn on *Always Use HTTPS* and HSTS, and redirect `www` to the bare domain if you route it.
4. `npm run deploy` (`npm run ci`, then `wrangler deploy`), then `node test/smoke.mjs https://your.domain` to check the live site.

A team fits comfortably in the Workers free plan.

The pictures are generated: `npm run hero` redraws the animated hero above ([`docs/assets/hero.py`](docs/assets/hero.py)), and `npm run images` renders the link preview (`public/og.png`) and these screenshots in headless Chrome against a throwaway local server. It looks for Chrome at `/usr/bin/google-chrome-stable`; set `CHROME` to point elsewhere (on a Mac, `/Applications/Google Chrome.app/Contents/MacOS/Google Chrome`), and `PORT` if 8799 is taken.

## License

[MIT](LICENSE)
