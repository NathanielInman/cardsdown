# Cards Down

Planning poker for the team at [cardsdown.com](https://cardsdown.com). Open a room, share the link, everyone types a name and votes. No ads, no accounts, nothing to set up.

## How it works

- `src/index.ts`: the Worker. Redirects `www` to the apex, serves `/r/:room` (the room page) and routes `/ws/:room` WebSockets to that room's Durable Object. Everything else is a static file from `public/`.
- `src/room.ts`: the `Room` Durable Object, one per room name. It holds the round, votes, label, auto-reveal setting and round log, and sends each socket its own view (other people's cards stay hidden until the reveal). Sockets use the hibernation API, so idle rooms cost nothing. A room nobody has touched for 90 days deletes itself; a 6-hour gap starts a new session with round numbers back at 1.
- `public/logic.js`: the deck and vote summary (average, median, agreement, split detection), shared by the browser and the Worker.
- `public/room.js`, `public/home.js`: the room and landing page. Plain ES modules, no build step.
- Fonts are self-hosted from `public/fonts` (SIL OFL, see `licenses/`), so pages load nothing from third parties.

## Commands

```sh
npm install
npm run dev        # wrangler dev on http://localhost:8787
npm test           # unit tests for the vote summary
npm run smoke      # end-to-end check against wrangler dev (start it first)
node test/smoke.mjs https://cardsdown.com   # same check against production
npm run deploy     # typecheck, unit tests, wrangler deploy
```

Deploying needs the Cloudflare API token from broker:

```sh
broker exec --request --reason "deploy Cards Down" CLOUDFLARE_API_TOKEN CLOUDFLARE_ACCOUNT_ID -- npm run deploy
```

Run `npm run types` after changing `wrangler.jsonc`.
