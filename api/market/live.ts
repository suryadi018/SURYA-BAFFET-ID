import type { IncomingMessage, ServerResponse } from 'node:http';
import { GoogleGenAI, Type } from '@google/genai';

type VercelRequest = IncomingMessage & {
  method?: string;
  url?: string;
  headers: Record<string, string | string[] | undefined>;
};

type VercelResponse = ServerResponse & {
  status: (code: number) => VercelResponse;
  json: (data: unknown) => void;
};

interface TickerQuote {
  symbol: string;
  name: string;
  tvSymbol: string;
  price: string;
  rawPrice: number;
  change: string;
  dir: 'up' | 'down';
  date: string;
  updatedAt: string;
  provider: string;
}

interface NewsItem {
  id: string;
  category: string;
  impact: 'High' | 'Medium' | 'Low';
  title: string;
  summary: string;
  source: string;
  date: string;
  publishedAt: string;
  url: string;
  lang?: 'id' | 'en';
}

const WITA_OFFSET_MS = 8 * 60 * 60 * 1000;
const ID_MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'Mei', 'Jun', 'Jul', 'Agu', 'Sep', 'Okt', 'Nov', 'Des'];

const SYMBOL_DEFS = [
  {
    key: 'XAUUSD',
    name: 'Emas Spot / Gold',
    tv: ['OANDA:XAUUSD', 'TVC:GOLD', 'FOREXCOM:XAUUSD'],
    yahoo: 'GC=F',
    kind: 'usd2',
  },
  {
    key: 'XAGUSD',
    name: 'Perak Spot / Silver',
    tv: ['TVC:SILVER', 'COMEX:SI1!'],
    yahoo: 'SI=F',
    kind: 'usd2',
  },
  {
    key: 'BRENT',
    name: 'Minyak Brent',
    tv: ['ICEEUR:BRN1!', 'NYMEX:BZ1!'],
    yahoo: 'BZ=F',
    kind: 'usd2',
  },
  {
    key: 'WTI',
    name: 'Minyak WTI',
    tv: ['NYMEX:CL1!'],
    yahoo: 'CL=F',
    kind: 'usd2',
  },
  {
    key: 'BTC',
    name: 'Bitcoin',
    tv: ['BINANCE:BTCUSDT'],
    yahoo: 'BTC-USD',
    kind: 'usd0',
  },
  {
    key: 'DXY',
    name: 'US Dollar Index',
    tv: ['TVC:DXY'],
    yahoo: 'DX-Y.NYB',
    kind: 'num2',
  },
  {
    key: 'US10Y',
    name: 'Yield US 10Y',
    tv: ['TVC:US10Y'],
    yahoo: '^TNX',
    kind: 'pct2',
  },
  {
    key: 'US2Y',
    name: 'Yield US 2Y',
    tv: ['TVC:US02Y'],
    yahoo: '2YY=F',
    kind: 'pct2',
  },
  {
    key: 'S&P 500',
    name: 'S&P 500',
    tv: ['SP:SPX'],
    yahoo: '^GSPC',
    kind: 'num2',
  },
  {
    key: 'NASDAQ',
    name: 'Nasdaq Composite',
    tv: ['NASDAQ:IXIC'],
    yahoo: '^IXIC',
    kind: 'num2',
  },
  {
    key: 'DOW',
    name: 'Dow Jones',
    tv: ['DJ:DJI'],
    yahoo: '^DJI',
    kind: 'num2',
  },
  {
    key: 'IHSG',
    name: 'IDX Composite',
    tv: ['IDX:COMPOSITE'],
    yahoo: '^JKSE',
    kind: 'num2',
  },
  {
    key: 'USD/IDR',
    name: 'Dolar / Rupiah',
    tv: ['FX_IDC:USDIDR'],
    yahoo: 'USDIDR=X',
    kind: 'idr0',
  },
] as const;

let cachedQuotes: { at: number; items: TickerQuote[] } | null = null;
let cachedNews: { at: number; items: NewsItem[] } | null = null;
const translatedNewsCache = new Map<string, { title: string; summary: string; at: number }>();
const QUOTE_TTL_MS = 750;
const NEWS_TTL_MS = 45_000;

function applyCors(req: VercelRequest, res: VercelResponse) {
  const rawOrigin = req.headers.origin;
  const origin = Array.isArray(rawOrigin) ? rawOrigin[0] : rawOrigin;
  if (
    origin &&
    (/^https:\/\/[a-z0-9-]+\.github\.io$/i.test(origin) ||
      /^https:\/\/[a-z0-9-]+\.vercel\.app$/i.test(origin) ||
      /^https:\/\/[a-z0-9-]+\.onrender\.com$/i.test(origin) ||
      /^https:\/\/[a-z0-9-]+\.run\.app$/i.test(origin) ||
      /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/i.test(origin))
  ) {
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Vary', 'Origin');
  }
  res.setHeader('Access-Control-Allow-Methods', 'GET, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
}

function formatWitaTimeSec(ms: number): string {
  const d = new Date(ms + WITA_OFFSET_MS);
  const day = d.getUTCDate();
  const mon = ID_MONTHS[d.getUTCMonth()];
  const hh = String(d.getUTCHours()).padStart(2, '0');
  const mm = String(d.getUTCMinutes()).padStart(2, '0');
  const ss = String(d.getUTCSeconds()).padStart(2, '0');
  return `${day} ${mon} · ${hh}:${mm}:${ss} WITA`;
}

function formatWitaShort(ms: number): string {
  const d = new Date(ms + WITA_OFFSET_MS);
  const day = d.getUTCDate();
  const mon = ID_MONTHS[d.getUTCMonth()];
  const hh = String(d.getUTCHours()).padStart(2, '0');
  const mm = String(d.getUTCMinutes()).padStart(2, '0');
  return `${day} ${mon} · ${hh}:${mm} WITA`;
}

function formatQuotedPrice(val: number, kind: string): string {
  if (!Number.isFinite(val)) return '-';
  if (kind === 'usd2') {
    return `$${val.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  }
  if (kind === 'usd0') {
    return `$${Math.round(val).toLocaleString('en-US')}`;
  }
  if (kind === 'pct2') {
    return `${val.toFixed(2)}%`;
  }
  if (kind === 'idr0') {
    return `Rp${Math.round(val).toLocaleString('id-ID')}`;
  }
  return val.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

async function fetchTradingViewMap(): Promise<
  Map<string, { tvSymbol: string; price: number; pct: number }>
> {
  const out = new Map<string, { tvSymbol: string; price: number; pct: number }>();
  const allTickers = Array.from(new Set(SYMBOL_DEFS.flatMap((d) => [...d.tv])));
  try {
    const resp = await fetch('https://scanner.tradingview.com/global/scan', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'User-Agent': 'Mozilla/5.0',
      },
      body: JSON.stringify({
        symbols: { tickers: allTickers, query: { types: [] } },
        columns: ['name', 'close', 'change'],
      }),
      signal: AbortSignal.timeout(4000),
    });
    if (!resp.ok) return out;
    const json = (await resp.json()) as {
      data?: Array<{ s?: string; d?: Array<string | number | null> }>;
    };
    for (const row of json.data ?? []) {
      const sym = String(row.s || '');
      const closeVal = Number(row.d?.[1]);
      const changePct = Number(row.d?.[2]);
      if (sym && Number.isFinite(closeVal)) {
        out.set(sym, {
          tvSymbol: sym,
          price: closeVal,
          pct: Number.isFinite(changePct) ? changePct : 0,
        });
      }
    }
  } catch {
    // Fallback below will handle missing items
  }
  return out;
}

async function fetchYahooQuote(def: (typeof SYMBOL_DEFS)[number]): Promise<TickerQuote | null> {
  try {
    const url = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(def.yahoo)}?interval=1m&range=1d`;
    const resp = await fetch(url, {
      headers: { 'User-Agent': 'Mozilla/5.0' },
      signal: AbortSignal.timeout(4500),
    });
    if (!resp.ok) return null;
    const json = (await resp.json()) as {
      chart?: {
        result?: Array<{
          meta?: {
            regularMarketPrice?: number;
            chartPreviousClose?: number;
            previousClose?: number;
            regularMarketTime?: number;
          };
        }>;
      };
    };
    const meta = json?.chart?.result?.[0]?.meta;
    const price = Number(meta?.regularMarketPrice);
    if (!Number.isFinite(price)) return null;
    const prev = Number(meta?.chartPreviousClose ?? meta?.previousClose ?? price);
    const pct = prev > 0 ? ((price - prev) / prev) * 100 : 0;
    const tsMs = Date.now();
    const dir: 'up' | 'down' = pct >= 0 ? 'up' : 'down';
    const sign = pct >= 0 ? '+' : '';
    return {
      symbol: def.key,
      name: def.name,
      tvSymbol: def.tv[0],
      price: formatQuotedPrice(price, def.kind),
      rawPrice: price,
      change: `${sign}${pct.toFixed(2)}%`,
      dir,
      date: formatWitaTimeSec(tsMs),
      updatedAt: new Date(tsMs).toISOString(),
      provider: 'TradingView / Market Feed',
    };
  } catch {
    return null;
  }
}

async function getLiveQuotes(force = false): Promise<TickerQuote[]> {
  const now = Date.now();
  if (!force && cachedQuotes && now - cachedQuotes.at < QUOTE_TTL_MS) {
    return cachedQuotes.items;
  }

  const tvMap = await fetchTradingViewMap();
  const prevMap = new Map<string, TickerQuote>((cachedQuotes?.items ?? []).map((x) => [x.symbol, x]));
  const items: TickerQuote[] = [];
  const missingDefs: Array<(typeof SYMBOL_DEFS)[number]> = [];

  for (const def of SYMBOL_DEFS) {
    let hit: { tvSymbol: string; price: number; pct: number } | undefined;
    for (const tvSym of def.tv) {
      hit = tvMap.get(tvSym);
      if (hit) break;
    }
    if (hit) {
      const dir: 'up' | 'down' = hit.pct >= 0 ? 'up' : 'down';
      const sign = hit.pct >= 0 ? '+' : '';
      items.push({
        symbol: def.key,
        name: def.name,
        tvSymbol: hit.tvSymbol,
        price: formatQuotedPrice(hit.price, def.kind),
        rawPrice: hit.price,
        change: `${sign}${hit.pct.toFixed(2)}%`,
        dir,
        date: formatWitaTimeSec(now),
        updatedAt: new Date(now).toISOString(),
        provider: 'TradingView',
      });
    } else {
      missingDefs.push(def);
    }
  }

  if (missingDefs.length > 0) {
    const fallbackResults = await Promise.allSettled(missingDefs.map((d) => fetchYahooQuote(d)));
    for (let i = 0; i < missingDefs.length; i++) {
      const def = missingDefs[i];
      const res = fallbackResults[i];
      const fallbackItem = (res.status === 'fulfilled' ? res.value : null) ?? prevMap.get(def.key) ?? null;
      if (fallbackItem) items.push(fallbackItem);
    }
  }

  // Keep consistent symbol order
  const orderIndex = new Map<string, number>(SYMBOL_DEFS.map((d, idx) => [d.key, idx]));
  items.sort((a, b) => (orderIndex.get(a.symbol) ?? 99) - (orderIndex.get(b.symbol) ?? 99));

  if (items.length > 0) {
    cachedQuotes = { at: now, items };
  }
  return cachedQuotes?.items ?? items;
}

function decodeEntities(text: string): string {
  return text
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&nbsp;/g, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function extractTag(block: string, tag: string): string {
  const re = new RegExp(`<${tag}[^>]*>([\\s\\S]*?)<\\/${tag}>`, 'i');
  const m = block.match(re);
  return m ? decodeEntities(m[1]) : '';
}

function classifyNews(
  title: string,
  summary: string,
  defaultCat: string
): {
  category: string;
  impact: 'High' | 'Medium' | 'Low';
} {
  const text = `${title} ${summary}`.toLowerCase();
  let category = defaultCat;
  if (/(bitcoin|btc|crypto|kripto|ethereum|solana|blockchain)/i.test(text)) {
    category = 'Crypto';
  } else if (/(gold|emas|xau|silver|perak|brent|wti|oil|minyak|crude|opec|copper|tembaga|komoditas)/i.test(text)) {
    category = 'Komoditas';
  } else if (/(war|perang|iran|israel|ukraine|ukraina|russia|rusia|hormuz|tariff|tarif|geopolit|sanction|sanksi|timur tengah|trump|china)/i.test(text)) {
    category = 'Geopolitik';
  } else if (/(treasury|yield|imbal hasil|bond|obligasi|sbn|surat utang|tenor)/i.test(text)) {
    category = 'Obligasi';
  } else if (/(dollar|dolar|dxy|rupiah|idr|euro|eur|yen|jpy|gbp|fed|fomc|ecb|boj|powell|bank indonesia|bi rate|forex|kurs|nfp|payroll|cpi|inflation|inflasi)/i.test(text)) {
    category = 'Forex';
  } else if (/(ihsg|s&p|nasdaq|dow|saham|stock|equities|wall street|bursa|emiten|idx|ojk)/i.test(text)) {
    category = 'Saham';
  }

  let impact: 'High' | 'Medium' | 'Low' = 'Medium';
  if (/(fed|fomc|cpi|inflation|inflasi|nfp|payroll|rate|suku bunga|gold|emas|xau|bitcoin|rupiah|ihsg|oil|minyak|recession|resesi|tariff|tarif|war|perang|powell|ecb|boj|dxy|treasury)/i.test(text)) {
    impact = 'High';
  } else if (/(update|brief|roundup|outlook|forecast|proyeksi)/i.test(text)) {
    impact = 'Medium';
  }
  return { category, impact };
}

function isOffTopicLifestyle(title: string): boolean {
  return /(transmart|full day sale|diskon ac|smart tv|motor listrik|gear sepeda|road bike|mountain bike|gravel bike|resep|kuliner|wisata|artis|sinetron|pengemis terkaya|hidup melarat|bursa transfer|mourinho|sepak bola|liga inggris|timnas|shooting|police chief|fatal|holiday market|crypto prediction market|sumur masyarakat)/i.test(
    title
  );
}

function formatWitaNewsDate(tsMs: number, nowMs: number): string {
  const base = formatWitaShort(tsMs);
  const diffMin = Math.floor((nowMs - tsMs) / 60000);
  if (diffMin >= 0 && diffMin < 2) return `Baru saja · ${base}`;
  if (diffMin >= 2 && diffMin < 120) return `${diffMin} mnt lalu · ${base}`;
  return base;
}

async function fetchRssFeed(
  url: string,
  sourceName: string,
  defaultCat: string,
  lang: 'id' | 'en',
  limit = 5,
  stripTrailingSource = false
): Promise<NewsItem[]> {
  try {
    const resp = await fetch(url, {
      headers: {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36',
      },
      signal: AbortSignal.timeout(5500),
    });
    if (!resp.ok) return [];
    const xml = await resp.text();
    const itemMatches = xml.match(/<item\b[\s\S]*?<\/item>/gi) ?? [];
    const nowMs = Date.now();
    const parsed: Array<NewsItem & { tsMs: number }> = [];

    for (const rawItem of itemMatches) {
      let title = extractTag(rawItem, 'title');
      const link = extractTag(rawItem, 'link');
      let description = extractTag(rawItem, 'description');
      const pubRaw = extractTag(rawItem, 'pubDate');
      if (!title || !link || isOffTopicLifestyle(title)) continue;

      const parsedMs = pubRaw ? Date.parse(pubRaw) : nowMs;
      const tsMs = Number.isFinite(parsedMs) ? parsedMs : nowMs;
      // Ignore very old stale items (> 3 days old)
      if (nowMs - tsMs > 3 * 24 * 60 * 60 * 1000) continue;

      let effectiveSource = sourceName;
      if (stripTrailingSource) {
        const idxDash = title.lastIndexOf(' - ');
        if (idxDash > 16) {
          const maybeSrc = title.slice(idxDash + 3).trim();
          title = title.slice(0, idxDash).trim();
          if (sourceName === 'Google Finance' && maybeSrc && maybeSrc.length <= 36) {
            effectiveSource = `Google Finance · ${maybeSrc}`;
          } else if (sourceName === 'Berita ID' && maybeSrc && maybeSrc.length <= 36) {
            effectiveSource = maybeSrc;
          }
        }
        if (description.includes(title.slice(0, 20)) || description.length < 25) {
          description = `Liputan makro & pasar global terkini dari ${effectiveSource}.`;
        }
      }

      const { category, impact } = classifyNews(title, description, defaultCat);
      const summary =
        description && description.length > 20
          ? description.slice(0, 260) + (description.length > 260 ? '…' : '')
          : `Pembaruan pasar makroekonomi terkini dari ${effectiveSource}.`;
      parsed.push({
        id: `${sourceName.toLowerCase().replace(/\W+/g, '-')}-${tsMs}-${parsed.length}`,
        category,
        impact,
        title,
        summary,
        source: effectiveSource,
        date: formatWitaNewsDate(tsMs, nowMs),
        publishedAt: new Date(tsMs).toISOString(),
        url: link,
        lang,
        tsMs,
      });
    }

    parsed.sort((a, b) => b.tsMs - a.tsMs);
    return parsed.slice(0, limit).map(({ tsMs: _ts, ...item }) => item);
  } catch {
    return [];
  }
}

async function translateBatch(
  ai: GoogleGenAI,
  batch: NewsItem[],
  now: number
): Promise<NewsItem[]> {
  if (batch.length === 0) return [];
  try {
    const payload = batch.map((p, idx) => ({
      idx,
      source: p.source,
      title: p.title,
      summary: p.summary,
    }));
    const resp = await Promise.race([
      ai.models.generateContent({
        model: 'gemini-3.1-flash-lite',
        contents: `Terjemahkan berita makro & forex berikut ke Bahasa Indonesia yang natural, tajam, dan profesional:\n${JSON.stringify(payload)}`,
        config: {
          systemInstruction:
            'Anda adalah editor berita pasar keuangan Indonesia. Terjemahkan setiap item ke Bahasa Indonesia jurnalistik yang ringkas dan akurat istilah trading (Pertahankan istilah seperti XAUUSD, Fed, FOMC, DXY, CPI, NFP, S&P 500 bila umum). Kembalikan array JSON sesuai idx.',
          responseMimeType: 'application/json',
          responseSchema: {
            type: Type.ARRAY,
            items: {
              type: Type.OBJECT,
              required: ['idx', 'titleId', 'summaryId'],
              properties: {
                idx: { type: Type.INTEGER },
                titleId: { type: Type.STRING },
                summaryId: { type: Type.STRING },
              },
            },
          },
        },
      }),
      new Promise<never>((_, reject) => setTimeout(() => reject(new Error('translate timeout')), 10000)),
    ]);

    const parsed = JSON.parse((resp.text ?? '[]').trim()) as Array<{
      idx?: number;
      titleId?: string;
      summaryId?: string;
    }>;
    const out: NewsItem[] = [];
    if (Array.isArray(parsed)) {
      for (const row of parsed) {
        const idx = typeof row.idx === 'number' ? row.idx : -1;
        const orig = batch[idx];
        if (orig && row.titleId && row.summaryId) {
          const titleId = row.titleId.trim();
          const summaryId = row.summaryId.trim();
          translatedNewsCache.set(orig.url, { title: titleId, summary: summaryId, at: now });
          out.push({
            ...orig,
            title: titleId,
            summary: summaryId,
            lang: 'id',
          });
        }
      }
    }
    return out;
  } catch {
    return [];
  }
}

async function translateForeignItemsToIndonesian(items: NewsItem[]): Promise<NewsItem[]> {
  const now = Date.now();
  const pending: NewsItem[] = [];
  const ready: NewsItem[] = [];

  for (const item of items) {
    if (item.lang === 'id') {
      ready.push(item);
      continue;
    }
    const cached = translatedNewsCache.get(item.url);
    if (cached && now - cached.at < 6 * 60 * 60 * 1000) {
      ready.push({
        ...item,
        title: cached.title,
        summary: cached.summary,
        lang: 'id',
      });
    } else {
      pending.push(item);
    }
  }

  const apiKey = process.env.GEMINI_API_KEY;
  if (pending.length > 0 && apiKey) {
    const ai = new GoogleGenAI({
      apiKey,
      httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
    });
    const toTranslate = pending.slice(0, 20);
    const mid = Math.ceil(toTranslate.length / 2);
    const [b1, b2] = await Promise.all([
      translateBatch(ai, toTranslate.slice(0, mid), now),
      translateBatch(ai, toTranslate.slice(mid), now),
    ]);
    ready.push(...b1, ...b2);
  }

  return ready;
}

async function getLiveNews(force = false): Promise<NewsItem[]> {
  const now = Date.now();
  if (!force && cachedNews && now - cachedNews.at < NEWS_TTL_MS) {
    return cachedNews.items.map((it) => ({
      ...it,
      date: formatWitaNewsDate(Date.parse(it.publishedAt) || now, now),
    }));
  }

  const feeds = await Promise.all([
    fetchRssFeed(
      'https://news.google.com/rss/search?q=(forex+OR+XAUUSD+OR+%22gold+price%22+OR+%22Federal+Reserve%22+OR+%22interest+rate%22+OR+inflation+OR+bitcoin+OR+treasury+OR+crude+oil+OR+stock+market)+when:6h&hl=en-US&gl=US&ceid=US:en',
      'Google Finance',
      'Komoditas',
      'en',
      6,
      true
    ),
    fetchRssFeed(
      'https://news.google.com/rss/search?q=(ekonomi+OR+emas+OR+rupiah+OR+ihsg+OR+bitcoin+OR+inflasi+OR+%22the+fed%22+OR+dolar)+when:6h&hl=id&gl=ID&ceid=ID:id',
      'Berita ID',
      'Saham',
      'id',
      5,
      true
    ),
    fetchRssFeed(
      'https://search.cnbc.com/rs/search/combinedcms/view.xml?partnerId=wrss01&id=100003114',
      'CNBC Global',
      'Saham',
      'en',
      4
    ),
    fetchRssFeed(
      'https://search.cnbc.com/rs/search/combinedcms/view.xml?partnerId=wrss01&id=10000664',
      'CNBC Global',
      'Forex',
      'en',
      3
    ),
    fetchRssFeed('https://www.cnbcindonesia.com/news/rss', 'CNBC Indonesia', 'Geopolitik', 'id', 4),
    fetchRssFeed('https://www.cnbcindonesia.com/market/rss', 'CNBC Indonesia', 'Saham', 'id', 3),
    fetchRssFeed('https://cointelegraph.com/rss', 'Cointelegraph', 'Crypto', 'en', 3),
    fetchRssFeed('https://www.investing.com/rss/news_25.rss', 'Investing.com', 'Saham', 'en', 3),
    fetchRssFeed('https://www.investing.com/rss/news_1.rss', 'Investing.com', 'Forex', 'en', 3),
    fetchRssFeed(
      'https://news.google.com/rss/search?q=site:fxstreet.com+when:2d&hl=en-US&gl=US&ceid=US:en',
      'FXStreet',
      'Forex',
      'en',
      3,
      true
    ),
    fetchRssFeed(
      'https://news.google.com/rss/search?q=site:forexfactory.com+when:3d&hl=en-US&gl=US&ceid=US:en',
      'Forex Factory',
      'Forex',
      'en',
      3,
      true
    ),
    fetchRssFeed('https://www.myfxbook.com/rss/latest-forex-news', 'Myfxbook', 'Forex', 'en', 2),
    fetchRssFeed(
      'https://www.economist.com/finance-and-economics/rss.xml',
      'The Economist',
      'Geopolitik',
      'en',
      2
    ),
  ]);

  // Sort strictly newest-first BEFORE translating so breaking items are never skipped
  const newestPool = feeds
    .flat()
    .sort((a, b) => Date.parse(b.publishedAt) - Date.parse(a.publishedAt))
    .slice(0, 28);

  const localized = await translateForeignItemsToIndonesian(newestPool);

  const seenTitles = new Set<string>();
  const merged = localized
    .filter((item) => {
      const key = item.title.toLowerCase().slice(0, 60);
      if (seenTitles.has(key)) return false;
      seenTitles.add(key);
      return true;
    })
    .sort((a, b) => Date.parse(b.publishedAt) - Date.parse(a.publishedAt))
    .slice(0, 20)
    .map(({ lang: _lang, ...rest }) => rest);

  if (merged.length > 0) {
    cachedNews = { at: now, items: merged };
  }
  return cachedNews?.items ?? merged;
}

export default async function handler(req: VercelRequest, res: VercelResponse) {
  applyCors(req, res);
  if (req.method === 'OPTIONS') {
    res.status(204).end();
    return;
  }
  if (req.method !== 'GET') {
    res.status(405).json({ error: 'Method not allowed' });
    return;
  }

  try {
    const reqUrl = String(req.url || '');
    const quotesOnly = /[?&]mode=quotes\b/i.test(reqUrl);
    const force = /[?&]force=1\b/i.test(reqUrl);
    if (quotesOnly) {
      const quotes = await getLiveQuotes(force);
      res.setHeader('Cache-Control', 'no-store, max-age=0');
      res.status(200).json({
        ok: true,
        source: 'TradingView',
        serverTimeUtc: new Date().toISOString(),
        quotes,
      });
      return;
    }

    const [quotes, news] = await Promise.all([getLiveQuotes(force), getLiveNews(force)]);
    res.setHeader('Cache-Control', 'no-store, max-age=0');
    res.status(200).json({
      ok: true,
      source: 'TradingView',
      serverTimeUtc: new Date().toISOString(),
      newsUpdatedAt: cachedNews ? new Date(cachedNews.at).toISOString() : new Date().toISOString(),
      quotes,
      news,
    });
  } catch (error) {
    res.status(500).json({
      ok: false,
      error: error instanceof Error ? error.message : 'Gagal mengambil data pasar live.',
    });
  }
}
