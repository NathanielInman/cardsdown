import { Room } from './room';

export { Room };

/** Room names: lowercase letters, digits and inner dashes, up to 40 characters. */
const SLUG = /^[a-z0-9](?:[a-z0-9-]{0,38}[a-z0-9])?$/;

/**
 * Crawlers that have no business on a room page: AI training and answer bots,
 * SEO tools and bulk scrapers. Link previewers (Slack, Teams, Discord, iMessage,
 * LinkedIn, X, Facebook, WhatsApp, Telegram) are deliberately not listed.
 * robots.txt asks the same; this answers the ones that ignore it without
 * running anything else.
 */
const UNWANTED_BOTS =
  /GPTBot|ChatGPT-User|OAI-SearchBot|ClaudeBot|Claude-Web|Claude-User|Claude-SearchBot|anthropic-ai|MistralAI-User|GoogleOther|Google-CloudVertexBot|Google-NotebookLM|Gemini-Deep-Research|NovaAct|Operator\/|Manus-User|CCBot|PerplexityBot|Perplexity-User|Bytespider|Amazonbot|meta-externalagent|meta-externalfetcher|FacebookBot|Applebot(?!.*LinkExpanding)|cohere-ai|cohere-training|Diffbot|ImagesiftBot|Omgilibot|omgili|YouBot|Timpibot|AI2Bot|Ai2Bot-Dolma|DuckAssistBot|PetalBot|AhrefsBot|SemrushBot|MJ12bot|DotBot|DataForSeoBot|BLEXBot|Barkrowler|serpstatbot|SeznamBot|Yandex|Baiduspider|Sogou|MegaIndex|ZoominfoBot|python-requests|python-httpx|aiohttp|Go-http-client|okhttp|Scrapy|HeadlessChrome|PhantomJS|curl\/|wget/i;

export default {
  async fetch(req: Request, env: Env): Promise<Response> {
    const url = new URL(req.url);

    // Only /r/* and /ws/* reach the Worker (wrangler.jsonc run_worker_first);
    // everything else is a static file served without running any code.
    if (url.hostname.startsWith('www.')) {
      url.hostname = url.hostname.slice(4);
      return Response.redirect(url.toString(), 301);
    }
    // Plain HTTP never carries a room: send pages to HTTPS, refuse sockets.
    const insecure = req.headers.get('CF-Visitor')?.includes('"http"') ?? false;

    const parts = url.pathname.split('/');
    const kind = parts[1];
    if ((kind === 'r' || kind === 'ws') && parts.length >= 3 && parts.length <= 4 && (parts[3] ?? '') === '') {
      let slug: string;
      try {
        slug = decodeURIComponent(parts[2]).toLowerCase();
      } catch {
        return notFound(env, req);
      }
      if (!SLUG.test(slug)) return notFound(env, req);

      if (kind === 'ws') {
        if (req.headers.get('Upgrade') !== 'websocket') {
          return new Response('Expected a WebSocket upgrade', { status: 426 });
        }
        // Only pages served from this host, over HTTPS, may open a room socket.
        // Browsers always send Origin on a WebSocket, so a missing one is a script.
        const origin = req.headers.get('Origin');
        if (insecure || !origin || originHost(origin) !== url.host) {
          return new Response('Forbidden', { status: 403 });
        }
        return env.ROOMS.getByName(slug).fetch(req);
      }

      if (insecure) {
        url.protocol = 'https:';
        return Response.redirect(url.toString(), 301);
      }
      if (UNWANTED_BOTS.test(req.headers.get('User-Agent') ?? '')) {
        return new Response('Crawlers are not welcome in rooms. See /robots.txt.', { status: 403, headers: { 'X-Robots-Tag': 'noindex' } });
      }
      if (parts[2] !== slug || parts.length === 4) {
        return Response.redirect(`${url.origin}/r/${slug}${url.search}`, 301);
      }
      return roomPage(env, req, url, slug);
    }

    return env.ASSETS.fetch(req);
  },
} satisfies ExportedHandler<Env>;

/** Host of an Origin header, or null for opaque origins such as "null" from sandboxed frames. */
function originHost(origin: string): string | null {
  try {
    return new URL(origin).host;
  } catch {
    return null;
  }
}

/** The room page, with its title and link preview naming the room (Slack, Teams, iMessage). */
async function roomPage(env: Env, req: Request, url: URL, slug: string): Promise<Response> {
  const page = await env.ASSETS.fetch(new Request(new URL('/room', url), req));
  if (!page.ok) return page;
  const set = (content: string) => ({
    element(el: Element) {
      el.setAttribute('content', content);
    },
  });
  return new HTMLRewriter()
    .on('title', {
      element(el) {
        el.setInnerContent(`${slug} · Cards Down`);
      },
    })
    .on('meta[property="og:title"]', set(`Planning poker: ${slug}`))
    .on('meta[property="og:description"]', set(`Take a seat at the ${slug} table. Type a name and vote. No account needed.`))
    .on('meta[property="og:url"]', set(`${url.origin}/r/${slug}`))
    .transform(withHeader(page, 'X-Robots-Tag', 'noindex'));
}

function withHeader(res: Response, name: string, value: string): Response {
  const out = new Response(res.body, res);
  out.headers.set(name, value);
  return out;
}

async function notFound(env: Env, req: Request): Promise<Response> {
  const page = await env.ASSETS.fetch(new Request(new URL('/404', req.url)));
  return new Response(page.body, { status: 404, headers: page.headers });
}
