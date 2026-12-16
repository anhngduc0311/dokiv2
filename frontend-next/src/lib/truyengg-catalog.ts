import { createHash } from 'node:crypto';
import { cacheGet, cacheRead, cacheSet } from './cache';
import { fetchViaRotatingProxy, isRotatingProxyEnabled } from './rotating-proxy';
import { saveGgReferences, findGgReference } from './source-references';
import { GG_ORIGIN, ggId, parseGgGrid, parseGgSearch, parseGgDetail, parseGgReaderPages, ggGenres } from './truyengg-parser';
import type { CatalogFilters } from './mangadex-catalog';
import type { MangaCard, ReaderData, ChapterCard } from './catalog-service';
import type { GgGrid, GgReference } from './truyengg-parser';

export class TruyenGgUnavailableError extends Error {
  constructor(message = 'DokiTruyen hiện chưa lấy được danh sách truyện từ TruyenGG.') {
    super(message);
  }
}

const pending = new Map<string, Promise<string>>();
const headers = { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/128.0.0.0 Safari/537.36', Referer: GG_ORIGIN + '/' };
const relay = process.env.TRUYENGG_PROXY_URL?.replace(/\/$/, '');
const translatedOrigin = 'https://truyenggvn-com.translate.goog';
const translatedQuery = '_x_tr_sl=vi&_x_tr_tl=en&_x_tr_hl=en';
function isBlockedGgHtml(html: string): boolean {
  return !html || /<title>[^<]*(?:Attention Required|Just a moment)/i.test(html);
}

const blockedUntil = new Map<string, number>();
let ggRateLimitedUntil = 0;
let ggTranslateBlockedUntil = 0;

async function ggHtml(path: string, search?: string, validate?: (html: string) => boolean): Promise<string> {
  const key = 'truyengg:html:next:v1:' + createHash('sha256').update(path + ':' + (search || '')).digest('hex');
  const isUsable = (html: string) => !isBlockedGgHtml(html) && (!validate || validate(html));
  const entry = await cacheRead<string>(key);
  const cached = entry && isUsable(entry.value) ? entry : null;
  if (cached?.fresh) return cached.value;
  if (Date.now() < Math.max(ggRateLimitedUntil, blockedUntil.get(key) ?? 0)) {
    if (cached) return cached.value;
    throw new TruyenGgUnavailableError();
  }
  blockedUntil.delete(key);
  const inFlight = pending.get(key); if (inFlight) return inFlight;
  const request = (async () => {
    const reqHeaders = search === undefined
      ? headers
      : { ...headers, 'X-Requested-With': 'XMLHttpRequest', 'Content-Type': 'application/x-www-form-urlencoded' };
    const reqBody = search === undefined ? undefined : new URLSearchParams({ search });
    const target = relay
      ? (search === undefined ? relay + '/fetch?path=' + encodeURIComponent(path) : relay + '/search?q=' + encodeURIComponent(search))
      : GG_ORIGIN + path;

    let html = '';
    let rateLimited = false;
    try {
      const res = await fetch(target, {
        method: search === undefined ? 'GET' : 'POST',
        headers: reqHeaders,
        body: reqBody,
        // cacheGet/cacheSet above already persist this response in PostgreSQL.
        signal: AbortSignal.timeout(5000), cache: 'no-store'
      });
      if (res.status === 429) {
        // A rate limit on the search endpoint must not pause chapter GETs.
        if (search === undefined && !isRotatingProxyEnabled()) ggRateLimitedUntil = Date.now() + 45_000;
        rateLimited = true;
      }
      if (res.ok) html = await res.text();
    } catch {
      // Fall through to rotating proxy / translate fallback.
    }

    if (!isUsable(html) && isRotatingProxyEnabled()) {
      try {
        const proxied = await fetchViaRotatingProxy(GG_ORIGIN + path, {
          method: search === undefined ? 'GET' : 'POST',
          headers: reqHeaders,
          body: reqBody,
          timeoutMs: 10_000,
          shouldRotate: r => !r.ok || !isUsable(r.text()),
        });
        if (proxied.ok) {
          html = proxied.text();
          if (isUsable(html)) rateLimited = false;
        }
      } catch {
        // Fall through to translate fallback.
      }
    }

    let translateRateLimited = false;
    if ((!rateLimited || isRotatingProxyEnabled()) && !isUsable(html) && isBlockedGgHtml(html) && search === undefined && Date.now() >= ggTranslateBlockedUntil) {
      const fallback = new URL(translatedOrigin + path);
      for (const [k, value] of new URLSearchParams(translatedQuery)) fallback.searchParams.set(k, value);
      const translateHeaders = {
        'User-Agent': headers['User-Agent'],
        Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
        'Accept-Language': 'vi-VN,vi;q=0.9,en;q=0.8',
      };
      if (isRotatingProxyEnabled()) {
        try {
          const proxied = await fetchViaRotatingProxy(fallback.toString(), {
            headers: translateHeaders,
            timeoutMs: 10_000,
            shouldRotate: r => !r.ok || !isUsable(r.text()),
          });
          if (proxied.ok) html = proxied.text();
          else if (proxied.status === 429) translateRateLimited = true;
        } catch {
          // Fall through to direct translate fallback.
        }
      }
      for (let attempt = 0; attempt < 3 && !isUsable(html); attempt++) {
        if (attempt > 0) await new Promise(resolve => setTimeout(resolve, attempt * 350));
        try {
          const res = await fetch(fallback, { headers: translateHeaders, signal: AbortSignal.timeout(8000), cache: 'no-store' });
          if (res.status === 429) {
            translateRateLimited = true;
            if (attempt === 2) ggTranslateBlockedUntil = Date.now() + 10_000;
            continue;
          }
          if (res.ok) {
            translateRateLimited = false;
            html = await res.text();
          }
        } catch {
          if (attempt === 2) break;
        }
      }
    }

    if (!isUsable(html)) {
      // Back off only the failed request so one broken chapter does not block other pages.
      if (blockedUntil.size >= 512) blockedUntil.delete(blockedUntil.keys().next().value!);
      blockedUntil.set(key, Date.now() + (translateRateLimited ? 10_000 : 45_000));
      throw new TruyenGgUnavailableError();
    }
    const ttl = /-chap-[\d.-]+\.html$/.test(path) ? 21_600 : path.startsWith('/truyen-tranh/') ? 1_800 : 300;
    await cacheSet(key, html, ttl, 7 * 86400);
    return html;
  })().catch(error => {
    if (cached) return cached.value;
    throw error;
  });
  pending.set(key, request);
  try { return await request; } finally { pending.delete(key); }
}

export async function getGgTags(): Promise<{ id: string; name: string }[]> {
  const tags = ggGenres(await ggHtml('/tim-kiem-nang-cao.html'));
  if (!tags.length) throw new Error('Không đọc được thể loại TruyenGG.');
  return tags;
}

export interface GgFilters extends CatalogFilters { genreName?: string }
function supports(filters: GgFilters) {
  return filters.language !== 'en' && !filters.author && !filters.year
    && !['hiatus', 'cancelled'].includes(filters.status || '')
    && !['title', 'rating', 'chapters'].includes(filters.sort || '');
}
async function queryFor(filters: GgFilters) {
  const query = new URLSearchParams({ sort: filters.sort === 'new' ? '0' : filters.sort === 'hot' ? '4' : '2', status: '-1' });
  if (filters.status) query.set('status', filters.status === 'completed' ? '2' : '0');
  // Exclude these TruyenGG categories before counting and paginating the home feed.
  if (filters.excludeManhuaManhwa) query.set('notcategory', '35,49');
  const countries: Record<string, string> = { ja: '4', jp: '4', ko: '3', zh: '1', cn: '1', 'zh-hk': '1', vi: '2', en: '5' };
  if (filters.country) {
    const country = countries[filters.country]; if (!country) return null;
    query.set('country', country);
  }
  if (filters.genre || filters.demographic) {
    const tags = await getGgTags(); const wanted = [filters.genreName, filters.demographic].filter(Boolean);
    const ids = wanted.map(name => tags.find(t => t.name.toLowerCase() === name!.toLowerCase())?.id.replace('gg-', ''));
    if (filters.genre?.startsWith('gg-')) ids.push(filters.genre.slice(3));
    if (!ids.length || ids.some(id => !id)) return null;
    query.set('category', [...new Set(ids)].join(','));
  }
  return query;
}
async function gridPage(filters: GgFilters, page: number): Promise<GgGrid> {
  const query = await queryFor(filters);
  if (!query) return { items: [], refs: [], lastPage: 1 };
  const base = filters.sort === 'hot' && !filters.genre && !filters.demographic ? '/truyen-yeu-thich' : '/tim-kiem-nang-cao';
  const path = base + '/trang-' + page + '.html?' + query;
  const parsed = parseGgGrid(await ggHtml(path), page, filters.country || 'ja');
  await saveGgReferences(parsed.refs); return parsed;
}
async function suggestions(filters: GgFilters): Promise<MangaCard[]> {
  const parsed = parseGgSearch(await ggHtml('/frontend/search/search', filters.q!.trim()));
  await saveGgReferences(parsed.refs);
  if (!filters.genre && !filters.demographic && !filters.country && !filters.status) return parsed.items;
  // The suggestion endpoint has no filters. Inspect details only when the caller requests them.
  const detailed: MangaCard[] = [];
  for (let offset = 0; offset < parsed.items.length; offset += 3) {
    const results = await Promise.allSettled(parsed.items.slice(offset, offset + 3).map(m => getGgDetail(m.id)));
    for (const result of results) {
      if (result.status !== 'fulfilled' || !result.value) continue;
      const m = result.value.manga;
      if (filters.country && !filters.country.split(',').includes(m.country)) continue;
      if (filters.status && m.status !== filters.status) continue;
      if (filters.demographic && m.demographic !== filters.demographic) continue;
      if (filters.genreName && !m.genres.some(g => g.toLowerCase() === filters.genreName!.toLowerCase())) continue;
      detailed.push(m);
    }
  }
  return detailed;
}
function splitCountries(filters: GgFilters): GgFilters[] {
  return filters.country?.includes(',') ? [...new Set(filters.country.split(','))].map(country => ({ ...filters, country })) : [filters];
}
export async function ggTotal(filters: GgFilters): Promise<number> {
  if (!supports(filters)) return 0;
  if (filters.q) return (await suggestions(filters)).length;
  const parts = splitCountries(filters);
  if (parts.length > 1) return (await Promise.all(parts.map(ggTotal))).reduce((a, b) => a + b, 0);
  const key = 'truyengg:count:v3:' + JSON.stringify(filters);
  const cached = await cacheGet<number>(key); if (cached !== null) return cached;
  const first = await gridPage(filters, 1);
  if (!first.items.length) return 0;
  const last = first.lastPage === 1 ? first : await gridPage(filters, first.lastPage).catch(() => first);
  const total = (first.lastPage - 1) * first.items.length + last.items.length;
  await cacheSet(key, total, 300); return total;
}
export async function ggWindow(filters: GgFilters, offset: number, limit: number): Promise<MangaCard[]> {
  if (!limit || !supports(filters)) return [];
  if (filters.q) return enrichGgChapters((await suggestions(filters)).slice(offset, offset + limit));
  const parts = splitCountries(filters);
  if (parts.length > 1) {
    const counts = await Promise.all(parts.map(ggTotal)); const output: MangaCard[] = [];
    for (let i = 0; i < parts.length && output.length < limit; i++) {
      if (offset >= counts[i]) { offset -= counts[i]; continue; }
      output.push(...await ggWindow(parts[i], offset, Math.min(limit - output.length, counts[i] - offset))); offset = 0;
    }
    return output;
  }
  const first = await gridPage(filters, 1); const size = first.items.length;
  if (!size) return [];
  const start = Math.floor(offset / size) + 1; const end = Math.min(first.lastPage, Math.floor((offset + limit - 1) / size) + 1);
  const pages = await Promise.all(Array.from({ length: Math.max(0, end - start + 1) }, (_, i) => gridPage(filters, start + i)));
  return enrichGgChapters(pages.flatMap(p => p.items).slice(offset % size, offset % size + limit));
}

async function enrichGgChapters(items: MangaCard[]): Promise<MangaCard[]> {
  // Grid cards only contain one chapter; details provide real links and dates for all three.
  for (let offset = 0; offset < items.length; offset += 2) {
    await Promise.allSettled(items.slice(offset, offset + 2).map(async manga => {
      const detail = await getGgDetail(manga.id);
      if (!detail) return;
      manga.totalChapters = manga.chaptersCount = detail.chapters.length;
      manga.chapters = [...detail.chapters]
        .sort((a, b) => (Date.parse(b.publishedAt) || 0) - (Date.parse(a.publishedAt) || 0) || b.number - a.number)
        .slice(0, 3);
    }));
  }
  return items.filter(manga => manga.chapters.length > 0);
}

export async function getGgDetail(id: string): Promise<{ manga: MangaCard; chapters: ChapterCard[]; refs: GgReference[] } | null> {
  const ref = await findGgReference(id, 'manga'); if (!ref) return null;
  const html = await ggHtml(ref.path, undefined, candidate => {
    try { parseGgDetail(candidate, ref.path); return true; }
    catch { return false; }
  });
  const detail = parseGgDetail(html, ref.path);
  await saveGgReferences(detail.refs); return detail;
}
export async function getGgChapters(id: string, ascending = false) {
  const detail = await getGgDetail(id); if (!detail) return null;
  const items = ascending ? [...detail.chapters].reverse() : detail.chapters;
  return { items, total: items.length, page: 1, pageSize: Math.max(1, items.length) };
}
const readerRequests = new Map<string, Promise<ReaderData>>();

export async function getGgReader(id: string, sourceMangaId?: string): Promise<ReaderData | null> {
  const ref = await findGgReference(id, 'chapter'); if (!ref) return null;
  const mangaId = sourceMangaId || ref.mangaId;
  const key = `reader:gg:v1:${id}:${mangaId}:${ref.path}`;
  const cached = await cacheRead<ReaderData>(key);
  if (cached?.fresh) return cached.value;
  const pendingReader = readerRequests.get(key);
  if (pendingReader) return pendingReader;

  const request = (async () => {
    try {
      const [detail, html] = await Promise.all([
        getGgDetail(mangaId),
        ggHtml(ref.path, undefined, html => parseGgReaderPages(html).length > 0),
      ]);
      if (!detail) throw new TruyenGgUnavailableError('Không tìm thấy truyện TruyenGG.');
      const chapterId = sourceMangaId ? ggId('truyengg:chap:' + ref.path) : id;
      const chapter = detail.chapters.find(item => item.id === chapterId);
      if (!chapter) throw new TruyenGgUnavailableError('Chương không còn trong danh sách TruyenGG.');
      const pages = parseGgReaderPages(html);
      const reader = { chapter, manga: detail.manga, pages, dataSaverPages: pages,
        externalUrl: null, navigation: [...detail.chapters].reverse() };
      await cacheSet(key, reader, 300, 86400);
      return reader;
    } catch (error) {
      if (cached && error instanceof TruyenGgUnavailableError) return cached.value;
      throw error;
    }
  })();
  readerRequests.set(key, request);
  try { return await request; } finally { readerRequests.delete(key); }
}

// Title suggestions do not invent chapters. Callers verify the full detail before linking catalogs.
export async function searchGgTitles(query: string): Promise<MangaCard[]> {
  return suggestions({ q: query, language: 'vi' });
}
