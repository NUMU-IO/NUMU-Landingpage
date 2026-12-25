/**
 * Post-build prerender script.
 * Launches a local preview server, visits each route with headless Chrome,
 * and saves the rendered HTML to dist/<route>/index.html.
 *
 * After rendering, per-route <title>, meta description, canonical, OG URL
 * and route-specific JSON-LD are injected so that each URL is a distinct,
 * fully-indexable document — not a copy of the homepage shell.
 */
import { spawn, spawnSync } from 'child_process';
import { writeFileSync, readFileSync, mkdirSync, existsSync } from 'fs';
import { join } from 'path';
import puppeteer from 'puppeteer-core';

const DIST = join(process.cwd(), 'dist');
const PORT = 4173;
const SITE = 'https://numueg.app';
const RELEASE_SHA = process.env.VERCEL_GIT_COMMIT_SHA || process.env.GITHUB_SHA || 'local';

// Public, unauthenticated API calls the prerendered pages make (today only
// the store directory /stores is built from), matched BY PATH and fulfilled
// from Node — see the interception handler for why the browser cannot fetch
// them itself.
//
// Path, not full URL, because `.env` ships `VITE_API_URL=/api/v1`: in the
// browser that is same-origin against numueg.app and works, but here the
// app is served from http://localhost:4173, so the very same call resolves
// to http://localhost:4173/api/v1/... — a path the static preview server
// does not have. Matching the absolute production URL therefore matched
// nothing at all.
const API_PATH_RE = /^\/api\/v1\/public\//;
const API_ORIGIN = SITE;
const LOCAL_ORIGIN = `http://localhost:${PORT}`;
const apiCache = new Map();

/** The real API URL to serve an intercepted request from, or null. */
function apiTargetFor(requestUrl) {
  let parsed;
  try {
    parsed = new URL(requestUrl);
  } catch {
    return null;
  }
  if (!API_PATH_RE.test(parsed.pathname)) return null;
  return `${API_ORIGIN}${parsed.pathname}${parsed.search}`;
}

/** Fetch JSON as text for `req.respond`. Throws so the caller can fall back
 *  to `req.continue()` — a directory blip must never fail the whole build. */
async function fetchJsonForPage(url) {
  if (!apiCache.has(url)) {
    apiCache.set(url, fetch(url, {
      headers: { accept: 'application/json' },
      signal: AbortSignal.timeout(10_000),
    }).then(async (res) => {
      if (!res.ok) throw new Error(`${url} -> ${res.status}`);
      return await res.text();
    }));
  }
  return await apiCache.get(url);
}

// Starter's price for copy no React component renders: the structured data below
// and llms.txt. Same cached response the pages get, so one build quotes one price.
const starterPrice = await fetchJsonForPage(`${API_ORIGIN}/api/v1/public/pricing-plans`)
  .then((body) => JSON.parse(body).data.plans.find((p) => p.key === 'starter').price_monthly)
  .catch((err) => {
    console.warn(`::warning::pricing-plans unreachable, static copy says 250 EGP: ${err.message}`);
    return 250;
  });

/** The free tools, as [path, name] — kept in one place so /tools's ItemList and
 *  each tool's own WebApplication block can't drift apart. Adding a tool here
 *  gets it prerendered and schema'd; it still needs a route in App.tsx, a card
 *  in pages/Tools.tsx, and a sitemap.xml entry. */
const TOOLS = [
  ['/tools/store-names', 'Store Name Generator'],
  ['/tools/profit-margin', 'Profit Margin Calculator'],
  ['/tools/invoice', 'Invoice Generator'],
  ['/tools/ai-description', 'AI Product Description Writer'],
  ['/tools/vat', 'VAT Calculator'],
  ['/tools/cod', 'COD & RTO Cost Calculator'],
];

const LEARN_SLUGS = [
  'open-store-egypt', 'paymob-vs-fawry', 'reduce-cod-rto', 'governorate-shipping',
  'whatsapp-instagram-selling', 'eta-einvoicing', 'import-products', 'choose-store-name',
  'ramadan-campaign', 'first-100-orders',
];
const INTEGRATION_SLUGS = [
  'paymob', 'fawry', 'kashier', 'instapay', 'fawaterak', 'bosta', 'mylerz',
  'jt-express', 'whatsapp', 'facebook', 'instagram', 'meta', 'tiktok', 'eta',
  'vodafone-cash', 'we-pay', 'orange-cash', 'bank-transfer', 'your-own-courier',
  'custom-domain', 'instagram-facebook-import', 'csv-excel-import',
  'connect-your-ai-mcp', 'ai-product-descriptions',
  // Added 2026-09-28 with the full roster (keep in step with partners.tsx).
  'moyasar', 'visa', 'apple-pay', 'mastercard', 'meeza', 'valu',
  'egypt-post', 'cathedis', 'mcs', 'r2s', 'xceed', 'egl', 'waselha', 'flextock',
  'holy-ship', 'barashout', 'sprint',
];
// Keep in step with pages/blog/posts.ts (a node script cannot import the TS).
const BLOG_SLUGS = [
  'cod-in-egypt-2026', 'shipping-companies-egypt-compared', 'wallet-payments-vodafone-cash-instapay',
  'custom-domain-in-minutes', 'whatsapp-order-confirmation', 'ramadan-2027-prep',
  'connect-chatgpt-to-your-store',
];
const COMPARISON_SLUGS = [
  'numu-vs-shopify-egypt', 'numu-vs-woocommerce-egypt',
  'numu-vs-salla-egypt', 'numu-vs-zid-egypt',
];

/** BreadcrumbList builder: crumb('Apps', '/apps') or crumb(parent, parentPath, leaf, leafPath). */
function crumb(...pairs) {
  const items = [['NUMU', '/']];
  for (let i = 0; i < pairs.length; i += 2) items.push([pairs[i], pairs[i + 1]]);
  return {
    '@context': 'https://schema.org',
    '@type': 'BreadcrumbList',
    itemListElement: items.map(([name, path], i) => ({
      '@type': 'ListItem',
      position: i + 1,
      name,
      item: `${SITE}${path}`,
    })),
  };
}

/**
 * Per-route prerender config.
 *
 * Title, description, canonical, OG URL, and the default robots/OG tags are set
 * by the `useSEO` hook inside each page component, which runs before puppeteer
 * captures `page.content()`. We therefore do NOT rewrite those — they are the
 * source of truth.
 *
 * What we DO inject per route:
 *   - extraJsonLd: BreadcrumbList / Product / ContactPage / etc.
 *   - x-numu-prerendered marker (verifies in CI that prerender ran)
 */
/** Secondary pages added by the v1 redesign — prerendered so each is an
 *  indexable document rather than an empty SPA shell. */
const REDESIGN_ROUTES = [
  ['/features', 'Features'],
  ['/integrations', 'Integrations'],
  ['/product-tour', 'Product tour'],
  ['/trust-network', 'Trust Network'],
  ['/support', 'Support'],
  ['/about', 'About'],
  ['/resources', 'Resources'],
].map(([path, name]) => ({
  path,
  extraJsonLd: [
    {
      '@context': 'https://schema.org',
      '@type': 'BreadcrumbList',
      itemListElement: [
        { '@type': 'ListItem', position: 1, name: 'NUMU', item: `${SITE}/` },
        { '@type': 'ListItem', position: 2, name, item: `${SITE}${path}` },
      ],
    },
  ],
}));

const BASE_ROUTES = [
  {
    path: '/',
    extraJsonLd: [],
  },
  ...REDESIGN_ROUTES,
  { path: '/about/facts', extraJsonLd: [crumb('About', '/about', 'NUMU facts', '/about/facts')] },
  ...LEARN_SLUGS.map((slug) => ({
    path: `/learn/${slug}`,
    extraJsonLd: [crumb('Learn', '/learn', slug, `/learn/${slug}`)],
  })),
  ...INTEGRATION_SLUGS.map((slug) => ({
    path: `/integrations/${slug}`,
    extraJsonLd: [crumb('Integrations', '/integrations', slug, `/integrations/${slug}`)],
  })),
  ...BLOG_SLUGS.map((slug) => ({
    path: `/blog/${slug}`,
    extraJsonLd: [crumb('Blog', '/blog', slug, `/blog/${slug}`)],
  })),
  ...COMPARISON_SLUGS.map((slug) => ({
    path: `/compare/${slug}`,
    extraJsonLd: [crumb('Comparisons', '/compare', slug, `/compare/${slug}`)],
  })),
  {
    path: '/pricing',
    extraJsonLd: [
      {
        '@context': 'https://schema.org',
        '@type': 'BreadcrumbList',
        itemListElement: [
          { '@type': 'ListItem', position: 1, name: 'NUMU', item: `${SITE}/` },
          { '@type': 'ListItem', position: 2, name: 'Pricing', item: `${SITE}/pricing` },
        ],
      },
      {
        '@context': 'https://schema.org',
        '@type': 'Product',
        name: 'NUMU E-commerce Platform',
        description: 'Egyptian e-commerce platform with Paymob, Fawry, Bosta, and ETA e-invoicing integration.',
        brand: { '@type': 'Brand', name: 'NUMU' },
        offers: [
          {
            '@type': 'Offer',
            name: '14-Day Free Trial',
            price: '0',
            priceCurrency: 'EGP',
            availability: 'https://schema.org/InStock',
            url: `${SITE}/pricing`,
          },
          {
            '@type': 'Offer',
            name: 'Starter',
            price: String(starterPrice),
            priceCurrency: 'EGP',
            availability: 'https://schema.org/InStock',
            url: `${SITE}/pricing`,
            priceSpecification: {
              '@type': 'UnitPriceSpecification',
              price: String(starterPrice),
              priceCurrency: 'EGP',
              unitText: 'MONTH',
            },
          },
        ],
      },
    ],
  },
  {
    path: '/contact',
    extraJsonLd: [
      {
        '@context': 'https://schema.org',
        '@type': 'ContactPage',
        name: 'Contact NUMU',
        url: `${SITE}/contact`,
        mainEntity: {
          '@type': 'Organization',
          name: 'NUMU',
          url: SITE,
          contactPoint: [
            {
              '@type': 'ContactPoint',
              contactType: 'customer support',
              email: 'support@numueg.app',
              availableLanguage: ['English', 'Arabic'],
              areaServed: ['EG', 'SA', 'AE', 'KW', 'QA', 'BH', 'OM'],
            },
            {
              '@type': 'ContactPoint',
              contactType: 'sales',
              email: 'sales@numueg.app',
              availableLanguage: ['English', 'Arabic'],
            },
          ],
        },
      },
      {
        '@context': 'https://schema.org',
        '@type': 'BreadcrumbList',
        itemListElement: [
          { '@type': 'ListItem', position: 1, name: 'NUMU', item: `${SITE}/` },
          { '@type': 'ListItem', position: 2, name: 'Contact', item: `${SITE}/contact` },
        ],
      },
    ],
  },
  ...[
    ['/apps', 'Apps'],
    ['/themes', 'Themes'],
    ['/developers', 'Developers'],
    ['/learn', 'Learn'],
    ['/blog', 'Blog'],
    ['/stores', 'Stores'],
    ['/partners', 'Hire an expert'],
  ].map(([path, name]) => ({ path, extraJsonLd: [crumb(name, path)] })),
  {
    path: '/tools',
    extraJsonLd: [
      crumb('Free Tools', '/tools'),
      {
        '@context': 'https://schema.org',
        '@type': 'ItemList',
        name: 'Free e-commerce tools for Egyptian merchants',
        itemListElement: TOOLS.map(([path, name], i) => ({
          '@type': 'ListItem',
          position: i + 1,
          name,
          url: `${SITE}${path}`,
        })),
      },
    ],
  },
  ...TOOLS.map(([path, name]) => ({
    path,
    extraJsonLd: [
      crumb('Free Tools', '/tools', name, path),
      {
        '@context': 'https://schema.org',
        '@type': 'WebApplication',
        name,
        url: `${SITE}${path}`,
        applicationCategory: 'BusinessApplication',
        operatingSystem: 'Any',
        isAccessibleForFree: true,
        offers: { '@type': 'Offer', price: '0', priceCurrency: 'EGP' },
        provider: { '@type': 'Organization', name: 'NUMU', url: SITE },
      },
    ],
  })),
  {
    path: '/privacy',
    extraJsonLd: [
      {
        '@context': 'https://schema.org',
        '@type': 'BreadcrumbList',
        itemListElement: [
          { '@type': 'ListItem', position: 1, name: 'NUMU', item: `${SITE}/` },
          { '@type': 'ListItem', position: 2, name: 'Privacy Policy', item: `${SITE}/privacy` },
        ],
      },
    ],
  },
  {
    path: '/terms',
    extraJsonLd: [
      {
        '@context': 'https://schema.org',
        '@type': 'BreadcrumbList',
        itemListElement: [
          { '@type': 'ListItem', position: 1, name: 'NUMU', item: `${SITE}/` },
          { '@type': 'ListItem', position: 2, name: 'Terms of Service', item: `${SITE}/terms` },
        ],
      },
    ],
  },
  {
    path: '/404',
    index: false,
    extraJsonLd: [],
  },
  {
    path: '/refund',
    extraJsonLd: [
      {
        '@context': 'https://schema.org',
        '@type': 'BreadcrumbList',
        itemListElement: [
          { '@type': 'ListItem', position: 1, name: 'NUMU', item: `${SITE}/` },
          { '@type': 'ListItem', position: 2, name: 'Refund Policy', item: `${SITE}/refund` },
        ],
      },
    ],
  },
  {
    path: '/data-deletion',
    extraJsonLd: [
      {
        '@context': 'https://schema.org',
        '@type': 'BreadcrumbList',
        itemListElement: [
          { '@type': 'ListItem', position: 1, name: 'NUMU', item: `${SITE}/` },
          { '@type': 'ListItem', position: 2, name: 'User Data Deletion', item: `${SITE}/data-deletion` },
        ],
      },
    ],
  },
];

const ROUTES = ['ar', 'en'].flatMap((locale) =>
  BASE_ROUTES.map((route) => ({
    ...route,
    locale,
    path: `/${locale}${route.path === '/' ? '' : route.path}`,
  })),
);

const CHROME_PATHS = [
  process.env.CHROME_PATH,
  'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
  'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
  'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
  '/usr/bin/google-chrome',
  '/usr/bin/chromium-browser',
  '/usr/bin/chromium',
].filter(Boolean);

/**
 * Resolve a launchable browser.
 *
 * Local dev (Windows) and GitHub Actions (`/usr/bin/google-chrome`) have a
 * system Chrome. Vercel's build container does not — and `apt-get` isn't an
 * option there — so we fall back to @sparticuz/chromium, a statically-linked
 * Chromium built for Amazon Linux / Lambda, which is exactly what Vercel runs.
 *
 * Without this fallback the build silently degrades to plain `vite build`
 * output: 15 URLs all serving the homepage shell with `canonical=/`, which is
 * what kept 14 of 15 pages out of Google's index.
 */
async function resolveBrowser() {
  for (const p of CHROME_PATHS) {
    if (existsSync(p)) {
      return {
        executablePath: p,
        args: ['--no-sandbox', '--disable-setuid-sandbox'],
        source: p,
      };
    }
  }

  // @sparticuz/chromium gates unpacking its bundled shared libraries on actually
  // running inside Lambda (helper.js: isRunningInAwsLambdaNode20 reads
  // AWS_LAMBDA_JS_RUNTIME / AWS_EXECUTION_ENV / CODEBUILD_BUILD_IMAGE). Vercel's
  // build container is Amazon Linux 2023 but sets none of them, so the package
  // happily unpacks chromium.br to /tmp/chromium and then skips al2023.tar.br —
  // and the binary dies with `libnss3.so: cannot open shared object file`.
  //
  // Declaring the runtime is not a workaround for a safety check; it is telling
  // the package which libc flavour it is on, and AL2023 is the true answer for
  // this image. It must be set BEFORE the import: setupLambdaEnvironment() runs
  // at module scope and is what puts /tmp/al2023/lib on LD_LIBRARY_PATH.
  process.env.AWS_LAMBDA_JS_RUNTIME ??= 'nodejs20.x';

  try {
    const { default: chromium } = await import('@sparticuz/chromium');
    return {
      executablePath: await chromium.executablePath(),
      // Drop --single-process. It exists to dodge a `prctl(PR_SET_NO_NEW_PRIVS)`
      // failure under Lambda's seccomp profile, which does not apply in a build
      // container — and it makes Chrome flaky when pages are opened and closed in
      // a loop, which is precisely what prerendering 18 routes does.
      args: chromium.args.filter((a) => a !== '--single-process'),
      source: '@sparticuz/chromium (AL2023)',
    };
  } catch (err) {
    throw new Error(
      'No Chrome found and @sparticuz/chromium could not be loaded ' +
        `(${err.message}). Install Chrome, set CHROME_PATH, or run \`npm i\`.`,
    );
  }
}

/**
 * Inject route-specific JSON-LD and a prerender marker just before </head>.
 * Title / meta / canonical are already set by useSEO in each page component.
 */
/**
 * Read what Vite itself put in the built template: the entry script and the
 * modulepreload hints for its STATIC dependencies — the handful of files the
 * browser genuinely needs before anything can run. Everything else that ends up
 * in the captured DOM was appended at runtime; see `stripRuntimeTags`.
 */
function templateAssetUrls() {
  try {
    const tpl = readFileSync(join(DIST, 'index.html'), 'utf-8');
    return new Set(
      [...tpl.matchAll(/<(?:link[^>]+rel=["']modulepreload["']|script\b[^>]*\bsrc=)[^>]*>/gi)]
        .map((m) => (m[0].match(/(?:href|src)=["']([^"']+)["']/i) || [])[1])
        .filter(Boolean),
    );
  } catch {
    return new Set();
  }
}

/**
 * Drop the `<link rel="modulepreload">` and `<script src>` tags the APP added
 * while puppeteer was looking at it.
 *
 * `page.content()` serializes the live DOM, so anything the running app
 * appended to `<head>` is baked into the file we ship.
 *
 * Preloads: Vite's `__vitePreload` appends one for every dynamically-imported
 * chunk it resolves, so the served HTML carried **18** of them. That is 18
 * extra High-priority script requests fired during HTML parse, competing for
 * bandwidth with the stylesheet that actually gates First Contentful Paint.
 * Removing them does not remove the chunks — the imports still fetch them,
 * just after the entry has run, which is when they are first needed.
 *
 * Scripts: an SDK that loads itself by appending a `<script>` (PostHog's
 * remote config, Vercel Analytics) marks it async through the DOM property,
 * which does not serialize. Baked into static HTML the same tag is an ordinary
 * parser-blocking script, so every page waited on a third-party host before
 * its first paint (measured in production: 534 ms on a fast connection). The
 * SDK appends it again at runtime, non-blocking, which is where it belongs.
 *
 * The template's own tags are preserved: those are the entry and its static
 * graph, and dropping them would leave a page that never boots.
 */
function stripRuntimeTags(html, allowed) {
  const keep = (tag) => {
    const url = (tag.match(/(?:href|src)=["']([^"']+)["']/i) || [])[1];
    return url && allowed.has(url) ? tag : '';
  };
  return html
    .replace(/<link[^>]+rel=["']modulepreload["'][^>]*>\s*/gi, keep)
    .replace(/<script\b[^>]*\bsrc=[^>]*>\s*<\/script>\s*/gi, keep);
}

/** Keep crawlable internal links inside the language tree captured for this page. */
function localizeInternalLinks(html, locale) {
  return html.replace(
    /(<a\b[^>]*\bhref=["'])\/(?!\/|ar(?:\/|["'#?])|en(?:\/|["'#?])|assets\/)([^"']*)(["'])/gi,
    `$1/${locale}/$2$3`,
  );
}

function injectRouteMeta(html, route) {
  const pathWithoutLocale = route.path.replace(/^\/(ar|en)/, '') || '';
  const canonical = `${SITE}${route.path}`;
  const alternate = (locale) => `${SITE}/${locale}${pathWithoutLocale}`;
  const languageLinks = [
    ['ar-EG', alternate('ar')],
    ['ar', alternate('ar')],
    ['en', alternate('en')],
    ['x-default', alternate('ar')],
  ].map(([language, href]) => `<link rel="alternate" hreflang="${language}" href="${href}">`).join('\n    ');

  const blocks = (route.extraJsonLd || [])
    .map((obj) => `<script type="application/ld+json">${JSON.stringify(localizeJsonLd(obj, route.locale))}</script>`)
    .join('\n    ');

  const marker = `<meta name="x-numu-prerendered" content="${route.path}">`;
  const injection = [
    `<link rel="canonical" href="${canonical}">`,
    languageLinks,
    blocks,
    marker,
  ].filter(Boolean).join('\n    ');

  return html
    .replace(/<link[^>]+rel=["']canonical["'][^>]*>\s*/gi, '')
    .replace(/<link[^>]+rel=["']alternate["'][^>]+hreflang=["'][^"']+["'][^>]*>\s*/gi, '')
    .replace(/<meta[^>]+property=["']og:url["'][^>]*>/gi, `<meta property="og:url" content="${canonical}">`)
    .replace('</head>', `    ${injection}\n</head>`);
}

function localizeJsonLd(value, locale) {
  if (Array.isArray(value)) return value.map((item) => localizeJsonLd(item, locale));
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, localizeJsonLd(item, locale)]));
  }
  if (typeof value !== 'string' || !value.startsWith(SITE)) return value;
  const url = new URL(value);
  if (!/^\/(ar|en)(?:\/|$)/.test(url.pathname)) {
    url.pathname = `/${locale}${url.pathname === '/' ? '' : url.pathname}`;
  }
  return url.toString().replace(/\/$/, url.pathname === `/${locale}` ? '' : '/');
}

function sitemapXml(routes) {
  const paths = [...new Set(routes.filter((route) => route.index !== false).map((route) => route.path.replace(/^\/(ar|en)/, '') || '/'))];
  const url = (locale, path) => `${SITE}/${locale}${path === '/' ? '' : path}`;
  return `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:xhtml="http://www.w3.org/1999/xhtml">
${paths.flatMap((path) => ['ar', 'en'].map((locale) => `  <url>
    <loc>${url(locale, path)}</loc>
    <xhtml:link rel="alternate" hreflang="ar-EG" href="${url('ar', path)}" />
    <xhtml:link rel="alternate" hreflang="ar" href="${url('ar', path)}" />
    <xhtml:link rel="alternate" hreflang="en" href="${url('en', path)}" />
    <xhtml:link rel="alternate" hreflang="x-default" href="${url('ar', path)}" />
  </url>`)).join('\n')}
</urlset>
`;
}

/** Polls a URL until it answers, or the timeout elapses. */
async function waitForServer(url, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  let lastErr;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(url, { method: 'GET' });
      if (res.ok || res.status === 404) return;
      lastErr = new Error(`HTTP ${res.status}`);
    } catch (err) {
      lastErr = err;
    }
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error(`Preview server never became ready at ${url}: ${lastErr}`);
}

async function main() {
  const browserConfig = await resolveBrowser();
  console.log(`Using Chrome: ${browserConfig.source}`);

  // `detached: true` puts the server into its own process group so we can
  // kill the whole group later — killing just the shell wrapper leaves the
  // `serve` grandchild alive with open pipes and Node never exits.
  // DIST is quoted: this project's directory name contains a space and
  // parentheses, and with `shell: true` on Windows an unquoted path is split
  // by the shell, so `serve` never starts and every prerender fails with
  // ERR_CONNECTION_REFUSED.
  // A preview server left over from an earlier run answers on this port with
  // a DIFFERENT build (`serve` quietly picks another port when 4173 is taken,
  // so ours would start elsewhere and every route would be captured from the
  // stale bundle — new routes came out as 404 pages while "Prerender
  // complete" still printed). Refuse to run rather than render the wrong site.
  if (await fetch(`http://localhost:${PORT}/`).then(() => true, () => false)) {
    throw new Error(`Port ${PORT} is already in use — a stale preview server is running. Stop it and retry.`);
  }

  const distArg = process.platform === 'win32' ? `"${DIST}"` : DIST;
  const server = spawn('npx', ['serve', distArg, '-s', '-l', String(PORT)], {
    stdio: 'ignore',
    shell: process.platform === 'win32',
    detached: process.platform !== 'win32',
  });

  // Wait for the server to actually answer, rather than sleeping a fixed
  // interval and hoping. `npx serve` cold-starts well past 2s on Windows,
  // which made this race and fail the whole prerender with
  // ERR_CONNECTION_REFUSED.
  await waitForServer(`http://localhost:${PORT}/`, 30000);

  const browser = await puppeteer.launch({
    executablePath: browserConfig.executablePath,
    headless: true,
    args: browserConfig.args,
  });

  // Render all routes first, then write — otherwise the preview server's SPA
  // fallback will pick up an already-written (and marker-polluted) dist/index.html
  // when rendering later routes, cross-contaminating the output.
  // Snapshot the template's own preload hints BEFORE the first capture — the
  // loop below overwrites dist/index.html with the prerendered `/`.
  const templateAssets = templateAssetUrls();
  console.log(`  Template scripts and modulepreloads kept: ${templateAssets.size}`);

  const rendered = [];
  try {
    for (const route of ROUTES) {
      const url = `http://localhost:${PORT}${route.path}`;
      console.log(`Prerendering: ${route.path}`);

      const page = await browser.newPage();
      // Tells the app it is being captured: `Reveal` keeps below-the-fold
      // content visible instead of hiding it for a scroll animation that the
      // static file can never play.
      await page.evaluateOnNewDocument(() => {
        window.__PRERENDER__ = true;
      });
      // The pricing payload this page fetched, if any — baked into the HTML below.
      let pricingData = null;
      await page.setRequestInterception(true);
      page.on('request', (req) => {
        const type = req.resourceType();
        if (['image', 'font', 'media'].includes(type)) {
          req.abort();
          return;
        }
        // Serve the public API from Node instead of the browser.
        //
        // The page runs at http://localhost:4173 here, so every call to
        // https://numueg.app/api/v1/... is CROSS-ORIGIN and the API's CORS
        // allowlist does not include this port (it has :5000, the dev
        // server). The browser therefore dropped the response, Stores.tsx
        // hit its .catch(), and /stores prerendered with an empty list —
        // silently, because a directory that fails to load looks exactly
        // like a directory with no approved stores. That is why /stores
        // shipped 0 storefront links even after stores were approved.
        //
        // Node's fetch has no same-origin policy, so proxying the request
        // here fixes it at build time only: no localhost origin has to be
        // added to the production CORS allowlist, and no app code changes.
        const apiTarget = apiTargetFor(req.url());
        if (apiTarget) {
          fetchJsonForPage(apiTarget)
            .then((body) => {
              console.log(`  → API proxied: ${apiTarget} (${body.length}b)`);
              if (/\/public\/pricing-plans/.test(apiTarget)) {
                try { pricingData = JSON.stringify(JSON.parse(body).data ?? null); } catch { /* keep none */ }
              }
              return req.respond({
                status: 200,
                contentType: 'application/json; charset=utf-8',
                headers: { 'Access-Control-Allow-Origin': '*' },
                body,
              });
            })
            .catch((err) => {
              console.warn(`  → API proxy FAILED: ${apiTarget} — ${err.message}`);
              return req.continue();
            });
          return;
        }
        if (new URL(req.url()).origin !== LOCAL_ORIGIN) {
          req.abort();
          return;
        }
        req.continue();
      });

      // Surface in-page failures. A route whose data fetch dies renders an
      // empty-but-valid page, which is indistinguishable from "there is
      // legitimately nothing here" — that is exactly how /stores shipped
      // with zero storefront links without anyone noticing.
      page.on('console', (msg) => {
        if ((msg.type() === 'warning' || msg.type() === 'error') && !msg.text().startsWith('Failed to load resource')) {
          console.log(`  [page ${msg.type()}] ${msg.text().slice(0, 200)}`);
        }
      });
      page.on('requestfailed', (r) => {
        if (apiTargetFor(r.url())) {
          console.warn(`  [page request failed] ${r.url()} — ${r.failure()?.errorText}`);
        }
      });

      await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 30000 });
      await page.waitForSelector('#root > *:not(.skeleton-hero)', { timeout: 15000 });
      // The Suspense spinner satisfies the selector above, so lazy routes were
      // captured as a bare spinner. Wait for the route's own content instead.
      await page.waitForFunction(() => !document.querySelector('[data-suspense-fallback]'), { timeout: 15000 });
      if (route.path === `/${route.locale}` || route.path.endsWith('/pricing')) {
        await page.waitForFunction(
          // `textContent`, not `innerText`: the plans sit in a section the
          // browser skips rendering while it is off screen
          // (`.numu-below-fold`), and `innerText` leaves skipped text out.
          () => document.body.textContent.includes('Starter') || document.body.textContent.includes('ستارتر'),
          { timeout: 15000 },
        );
      }
      await new Promise((r) => setTimeout(r, 100));
      // The hero film mounts on the client after first paint. If the idle
      // callback beat this capture, the served HTML would carry a
      // `preload="auto"` <video> that starts a 2.4 MB download during parse.
      await page.evaluate(() => document.querySelectorAll('video').forEach((v) => v.remove()));
      // Bake the plans this page rendered into it (`usePricing` in
      // lib/pricingFacts.ts reads them): the cards are there on first paint
      // and stay there if the live request fails after hydration, instead of
      // the page wiping them out. The live endpoint still refreshes them.
      if (pricingData && pricingData !== 'null') {
        await page.evaluate((json) => {
          const s = document.createElement('script');
          s.type = 'application/json';
          s.id = 'numu-pricing';
          s.textContent = json;
          document.head.appendChild(s);
        }, pricingData.replace(/</g, '\\u003c'));
      }

      let html = await page.content();
      html = stripRuntimeTags(html, templateAssets);
      html = localizeInternalLinks(html, route.locale);
      html = injectRouteMeta(html, route);
      rendered.push({ route, html });

      await page.close();
    }
  } finally {
    await browser.close();
    try {
      if (process.platform !== 'win32' && server.pid) {
        // Kill the whole process group (negative pid).
        process.kill(-server.pid, 'SIGTERM');
      } else if (server.pid) {
        // Windows: `server.kill()` stops only the shell wrapper and leaves the
        // `serve` grandchild listening on the port for the next run to trip
        // over (see the check above). Kill the whole tree.
        spawnSync('taskkill', ['/PID', String(server.pid), '/T', '/F'], { stdio: 'ignore' });
      }
    } catch {
      // Already dead.
    }
  }

  for (const { route, html } of rendered) {
    const outDir = route.path === '/' ? DIST : join(DIST, route.path.slice(1));
    if (!existsSync(outDir)) mkdirSync(outDir, { recursive: true });
    const outFile = join(outDir, 'index.html');
    writeFileSync(outFile, html, 'utf-8');
    console.log(`  → Saved: ${outFile}`);
  }

  // Manifest so verify-prerender.mjs checks exactly what we rendered — a second
  // hand-maintained route list in CI is how /apps, /themes, /tools/* and the
  // rest went unverified (and therefore unprerendered) for months.
  writeFileSync(
    join(DIST, 'prerender-manifest.json'),
    JSON.stringify({ routes: ROUTES.map((r) => r.path), indexedRoutes: ROUTES.filter((r) => r.index !== false).map((r) => r.path) }, null, 2),
    'utf-8',
  );
  writeFileSync(join(DIST, 'sitemap.xml'), sitemapXml(ROUTES), 'utf-8');
  const llms = join(DIST, 'llms.txt');
  writeFileSync(
    llms,
    readFileSync(llms, 'utf-8').replace(/Starter from \d+ EGP/, `Starter from ${starterPrice} EGP`),
    'utf-8',
  );
  writeFileSync(
    join(DIST, 'release.json'),
    `${JSON.stringify({ sha: RELEASE_SHA })}\n`,
    'utf-8',
  );

  console.log(`\n✅ Prerender complete — ${rendered.length} routes.`);
}

main()
  .then(() => process.exit(0))
  .catch((err) => {
    console.error('Prerender failed:', err);
    process.exit(1);
  });
