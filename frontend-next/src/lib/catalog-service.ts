import { sql, ensureDbInitialized } from './db';
import { cacheGet, cacheRead, cacheReadMany, cacheSet } from './cache';
import { cachedCatalog } from './catalog-cache';
import { catalogPagination, searchMangaDex, mangaDexGet, mapMangaDexManga, enrichMangaDexCards } from './mangadex-catalog';
import type { CatalogFilters } from './mangadex-catalog';
import { ggTotal, ggWindow, getGgDetail, getGgChapters, getGgReader, getGgTags, searchGgTitles } from './truyengg-catalog';
import { sourceWindow, interleaveSourceItems } from './catalog-pagination';
import { loadMangaDexChapterFeed, readerNavigation, readMangaDexChapter, ReaderSourceError } from './mangadex-reader';
import { canLinkChapterSource, canLinkVerifiedChapterSource, sameStoryTitle, mergeChapterSources, sourceChapterAliases, chapterSourceParts, deduplicateCatalogItems, chapterSourceSlug, verifiedChapterSourcePath } from './chapter-source-sync';
import { findChapterSourceLink, saveChapterSourceLink } from './chapter-source-links';
import { saveGgReferences, findGgReference, findGgMangaIdsBySlug } from './source-references';
import { ggId } from './truyengg-parser';


export interface ChapterCard {
  id: string;
  mangaId: string;
  title: string;
  number: number;
  language: string;
  publishedAt: string;
  group?: string;
  pagesCount?: number;
  contentType?: 'comic' | 'novel';
}

export interface MangaCard {
  source?: 'mangadex' | 'truyengg';
  id: string;
  slug?: string;
  title: string;
  alternativeTitle: string;
  author: string;
  cover: string;
  description: string;
  genres: string[];
  status: string;
  country: string;
  demographic: string;
  contentRating?: string;
  year?: number;
  rating?: number;
  views?: number;
  follows?: number;
  updatedAt: string;
  chapters: ChapterCard[];
  totalChapters?: number;
  chaptersCount?: number;
}

export interface CatalogPage {
  items: MangaCard[];
  total: number;
  page: number;
  pageSize: number;
}

export interface ReaderData {
  chapter: ChapterCard;
  manga: MangaCard;
  pages: string[];
  dataSaverPages: string[];
  externalUrl?: string | null;
  navigation: ChapterCard[];
}

export async function rememberManga(m: MangaCard): Promise<void> {
  if (!m || !m.id) return;
  await ensureDbInitialized();

  try {
    await sql`
      INSERT INTO "Mangas" (
        "Id", "Title", "AlternativeTitle", "Author", "Cover", "Description",
        "Genres", "Status", "Country", "Demographic", "Year", "Featured",
        "IsDemo", "Views", "UpdatedAt"
      )
      VALUES (
        ${m.id}, ${m.title}, ${m.alternativeTitle || ''}, ${m.author || ''},
        ${m.cover || '/cover-placeholder.svg'}, ${m.description || ''},
        ${m.genres || []}, ${m.status || 'ongoing'}, ${m.country || 'jp'},
        ${m.demographic || 'shounen'}, ${m.year || 2026}, false, false,
        ${m.views || 0}, ${new Date(m.updatedAt || Date.now()).toISOString()}
      )
      ON CONFLICT ("Id") DO UPDATE SET
        "Title" = EXCLUDED."Title",
        "Cover" = EXCLUDED."Cover",
        "UpdatedAt" = EXCLUDED."UpdatedAt";
    `;
  } catch (err) {
    // Ignore remember errors to not block reading
  }
}

// Crawled database rows are detail snapshots, not the full source catalog.
function mapLocalManga(r: any): MangaCard {
  return {
    id: r.Id, title: r.Title, alternativeTitle: r.AlternativeTitle || '', author: r.Author || 'Chưa rõ',
    cover: r.Cover || '/cover-placeholder.svg', description: r.Description || '', genres: r.Genres || [],
    status: r.Status || 'ongoing', country: r.Country || 'ja', demographic: r.Demographic || '',
    year: r.Year || undefined, views: Number(r.Views || 0), rating: 0, follows: 0,
    updatedAt: r.UpdatedAt ? new Date(r.UpdatedAt).toISOString() : '',
    chaptersCount: Number(r.chapters_count || 0), totalChapters: Number(r.chapters_count || 0),
    chapters: r.recent_chapters || []
  };
}

async function localCatalog(filters: CatalogFilters, genreName = ''): Promise<MangaCard[]> {
  try {
    await ensureDbInitialized();
    const rows = await sql`
      SELECT m.*,
        (SELECT count(*)::int FROM "Chapters" c WHERE c."MangaId" = m."Id") as chapters_count,
        (SELECT coalesce(json_agg(ch), '[]'::json) FROM (
          SELECT c."Id" as id, c."MangaId" as "mangaId", c."Title" as title,
                 c."Number" as number, c."Language" as language, c."PublishedAt" as "publishedAt"
          FROM "Chapters" c WHERE c."MangaId" = m."Id" AND c."PublishedAt" <= CURRENT_TIMESTAMP
          ORDER BY c."Number" DESC LIMIT 3
        ) ch) as recent_chapters
      FROM "Mangas" m
      WHERE m."IsHidden" = false AND m."IsDraft" = false AND m."SourceType" <> 'crawl'
      ORDER BY m."UpdatedAt" DESC, m."Id" ASC;
    `;
    const aliases: Record<string, string> = { jp: 'ja', cn: 'zh', manhwa: 'ko', manhua: 'zh' };
    const countries = (filters.country || '').split(',').map(c => aliases[c] || c);
    const items = rows.map(mapLocalManga).filter(m => {
      const text = (m.title + ' ' + m.alternativeTitle).toLocaleLowerCase('vi');
      return (!filters.q || text.includes(filters.q.toLocaleLowerCase('vi')))
        && (!filters.author || m.author.toLocaleLowerCase('vi').includes(filters.author.toLocaleLowerCase('vi')))
        && (!filters.status || m.status === filters.status)
        && (!filters.country || countries.includes(aliases[m.country] || m.country))
        && (!filters.excludeManhuaManhwa || (
          !['ko', 'zh', 'zh-hk'].includes(aliases[m.country] || m.country)
          && !m.genres.some(g => /^(manhua|manhwa)$/i.test(g.trim()))
        ))
        && (!filters.demographic || m.demographic === filters.demographic)
        && (!filters.year || m.year === filters.year)
        && (!filters.genre || m.genres.some(g => g.toLowerCase() === genreName.toLowerCase()))
        && (filters.language !== 'en' || m.chapters.some(c => c.language === 'en'));
    });
    if (filters.sort === 'title') items.sort((a, b) => a.title.localeCompare(b.title, 'vi'));
    if (filters.sort === 'chapters') items.sort((a, b) => (b.totalChapters || 0) - (a.totalChapters || 0));
    return items;
  } catch {
    // The external catalog remains available if the optional local database is offline.
    return [];
  }
}

interface UniqueCatalogState { items: MangaCard[]; consumed: number; total: number; nextPage: number; exhausted: boolean }
const catalogRequests = new Map<string, Promise<CatalogPage>>();

export function catalogPageKey(params: CatalogFilters): string {
  const pagination = catalogPagination(params.page, params.pageSize);
  const normalized = { ...params, page: pagination.page, pageSize: pagination.pageSize };
  return 'catalog:page:v3:' + JSON.stringify(Object.fromEntries(Object.entries(normalized).sort(([a], [b]) => a.localeCompare(b))));
}

async function linkedMangaDexCovers(ggIds: string[]): Promise<Map<string, string>> {
  const covers = new Map<string, string>();
  if (!ggIds.length || typeof sql.query !== 'function') return covers;
  try {
    const rows = await sql.query(
      `SELECT l."TruyenGgId" AS gg_id, m."Cover" AS cover
       FROM "MangaChapterSources" l
       JOIN "Mangas" m ON m."Id" = l."MangaId"
       WHERE l."TruyenGgId" = ANY($1::uuid[])
         AND m."Cover" IS NOT NULL
         AND m."Cover" NOT LIKE '%cover-placeholder%'
         AND (m."Cover" LIKE '%mangadex.org%' OR m."Cover" LIKE '%mangadex.network%')`,
      [ggIds]
    );
    for (const row of rows || []) {
      if (row.gg_id && row.cover) covers.set(String(row.gg_id), String(row.cover));
    }
  } catch { /* Optional cover upgrade when database is available. */ }
  return covers;
}

export async function searchCatalog(params: CatalogFilters, forceRefresh = false): Promise<CatalogPage> {
  const result = await cachedCatalog(catalogPageKey(params), params, async () => {
    const result = await loadUniqueCatalog(params);
    if (forceRefresh && !result.items.length && !params.q && !params.author) throw new Error('Upstream refresh returned no stories');
    return result;
  }, forceRefresh);
  const rawVisible = result.items.filter(item => item.source !== 'truyengg' || item.chapters.length > 0);
  const ggIds = rawVisible.filter(item => item.source === 'truyengg').map(item => item.id);
  const mdCovers = await linkedMangaDexCovers(ggIds);
  const visibleItems = mdCovers.size
    ? rawVisible.map(item => (item.source === 'truyengg' && mdCovers.has(item.id) ? { ...item, cover: mdCovers.get(item.id)! } : item))
    : rawVisible;
  if (params.language === 'en') return { ...result, items: visibleItems };
  const ids = visibleItems.filter(item => item.source !== 'truyengg').map(item => item.id);
  if (!ids.length) return { ...result, items: visibleItems };
  if (forceRefresh) {
    // Workers refresh already matched or verified sources; card requests never crawl per story.
    const linked = await sql.query('SELECT "MangaId" FROM "MangaChapterSources" WHERE "MangaId" = ANY($1::uuid[])', [ids]).catch(() => []);
    const toRefresh = new Set<string>();
    for (const row of linked) toRefresh.add(String(row.MangaId));
    for (const id of ids) {
      if (verifiedChapterSourcePath(id)) toRefresh.add(id);
    }
    for (const mangaId of toRefresh) {
      await canonicalChapterFeed(mangaId, 'vi').catch(() => undefined);
    }
  }
  // Overlay after reading the page cache so opening a story also updates cached cards.
  const feeds = await cacheReadMany<ChapterCard[]>(ids.map(mergedChapterCacheKey));
  return { ...result, items: visibleItems.map(item => {
    const feed = feeds.get(mergedChapterCacheKey(item.id))?.value;
    if (!feed?.length) return item;
    const chapters = readerNavigation(feed);
    return { ...item, totalChapters: chapters.length, chaptersCount: chapters.length, chapters: chapters.slice(-3).reverse() };
  }) };
}

async function loadUniqueCatalog(params: CatalogFilters): Promise<CatalogPage> {
  const { page, pageSize, offset } = catalogPagination(params.page, params.pageSize);
  const { page: _page, pageSize: _size, ...criteria } = params;
  // Deep page jumps (e.g. page 543) must query the target window directly instead of crawling pages 1..N.
  if (offset + pageSize > 250) {
    const batch = await searchRawCatalog({ ...criteria, page, pageSize });
    let items = deduplicateCatalogItems(
      batch.items.filter(item => item.source !== 'truyengg' || item.chapters.length > 0)
    );
    if (items.length < pageSize && offset + batch.items.length < batch.total) {
      const next = await searchRawCatalog({ ...criteria, page: page + 1, pageSize });
      const extra = next.items.filter(item => item.source !== 'truyengg' || item.chapters.length > 0);
      items = deduplicateCatalogItems([...items, ...extra]);
    }
    return { items: items.slice(0, pageSize), total: batch.total, page, pageSize };
  }
  const key = 'catalog:unique:v3:' + JSON.stringify(criteria);
  const previous = catalogRequests.get(key);
  const request = (async () => {
    await previous?.catch(() => undefined);
    const state = await cacheGet<UniqueCatalogState>(key) || {
      items: [], consumed: 0, total: 0, nextPage: 1, exhausted: false
    };
    let changed = false;
    // Build one shared prefix before slicing pages, so duplicates cannot cross page boundaries.
    while (!state.exhausted && state.items.length < offset + pageSize) {
      const batch = await searchRawCatalog({ ...criteria, page: state.nextPage, pageSize: 50 });
      const readable = batch.items.filter(item => item.source !== 'truyengg' || item.chapters.length > 0);
      state.items = deduplicateCatalogItems([...state.items, ...readable]);
      state.consumed += batch.items.length;
      state.total = batch.total;
      state.nextPage++;
      state.exhausted = !batch.items.length || state.consumed >= batch.total;
      changed = true;
    }
    if (changed) await cacheSet(key, state, 120);
    return { items: state.items.slice(offset, offset + pageSize),
      total: state.items.length + (state.exhausted ? 0 : Math.max(0, state.total - state.consumed)), page, pageSize };
  })();
  catalogRequests.set(key, request);
  try { return await request; } finally {
    if (catalogRequests.get(key) === request) catalogRequests.delete(key);
  }
}

async function searchRawCatalog(params: CatalogFilters): Promise<CatalogPage> {
  const pagination = catalogPagination(params.page, params.pageSize);
  const filters: CatalogFilters = {
    ...params, q: params.q?.trim() || '', author: params.author?.trim() || '',
    language: params.language === 'en' ? 'en' : 'vi',
    page: pagination.page, pageSize: pagination.pageSize
  };
  const cacheKey = 'catalog:browse:multi:v6:' + JSON.stringify(filters);
  const cached = await cacheGet<CatalogPage>(cacheKey);
  if (cached) return cached;
  let remoteGenre = filters.genre;
  let genreName = '';
  if (filters.genre) {
    const tags = await getTags();
    genreName = tags.find(t => t.id === filters.genre)?.name || filters.genre;
    const remoteTags = await getMangaDexTags().catch(() => []);
    remoteGenre = remoteTags.find(t => t.id === filters.genre || t.name.toLowerCase() === genreName.toLowerCase())?.id;
  }
  const local = filters.source ? [] : await localCatalog(filters, genreName);
  const localPage = local.slice(pagination.offset, pagination.offset + pagination.pageSize);
  const remoteOffset = Math.max(0, pagination.offset - local.length);
  const needed = pagination.pageSize - localPage.length;
  const remote = await federatedCatalog(filters, remoteGenre, genreName, remoteOffset, needed);
  const result: CatalogPage = {
    items: [...localPage, ...remote.items.slice(0, needed)], total: local.length + remote.total,
    page: pagination.page, pageSize: pagination.pageSize
  };
  await cacheSet(cacheKey, result, 120);
  return result;
}

async function federatedCatalog(filters: CatalogFilters, remoteGenre: string | undefined, genreName: string, offset: number, size: number) {
  const { page: _page, pageSize: _size, source, ...criteria } = filters;
  const mdFilters = { ...criteria, genre: remoteGenre };
  const ggFilters = { ...criteria, genreName };
  const mdEnabled = source !== 'truyengg' && (!filters.genre || !!remoteGenre);
  const ggEnabled = source !== 'mangadex';
  const countResults = await Promise.allSettled([
    (async () => {
      if (!mdEnabled) return 0;
      const key = 'catalog:md:count:v1:' + JSON.stringify(mdFilters);
      const cached = await cacheGet<number>(key); if (cached !== null) return cached;
      const result = await searchMangaDex(mdFilters, 0, 0);
      await cacheSet(key, result.total, 300); return result.total;
    })(),
    ggEnabled ? ggTotal(ggFilters) : Promise.resolve(0)
  ]);
  if (countResults.every(r => r.status === 'rejected')) return { items: [], total: 0 };
  if (source === 'truyengg' && countResults[1].status === 'rejected') return { items: [], total: 0 };
  if (source === 'mangadex' && countResults[0].status === 'rejected') return { items: [], total: 0 };
  const counts = countResults.map(r => r.status === 'fulfilled' ? r.value : 0) as [number, number];
  const window = sourceWindow(counts, offset, size);
  const [md, gg] = await Promise.all([
    window.limits[0] ? searchMangaDex(mdFilters, window.offsets[0], window.limits[0]).then(r => r.items) : Promise.resolve([]),
    window.limits[1] ? ggWindow(ggFilters, window.offsets[1], window.limits[1]) : Promise.resolve([])
  ]);
  return { items: interleaveSourceItems([md, gg], window.order), total: window.total };
}

export async function getHomeCatalog(page = 1, pageSize = 30): Promise<CatalogPage> {
  const result = await searchCatalog({ page, pageSize, excludeManhuaManhwa: true, language: 'vi', sort: 'latest' });
  const latestChapterTime = (item: MangaCard) =>
    Math.max(0, ...item.chapters.map(chapter => Date.parse(chapter.publishedAt) || 0));
  const items = result.items.map(item => ({ item, publishedAt: latestChapterTime(item) }));
  items.sort((a, b) => b.publishedAt - a.publishedAt);
  return { ...result, items: items.map(({ item }) => item) };
}

export async function getFeaturedCatalog(limit = 20, page = 1): Promise<CatalogPage> {
  return searchCatalog({ page, pageSize: limit, country: 'ko,zh', language: 'vi', sort: 'hot' });
}

// 4. MANGA DETAIL
export async function getMangaDetail(id: string): Promise<MangaCard | null> {
  const cacheKey = 'manga:detail:source:v3:' + id;
  const cached = await cacheGet<MangaCard>(cacheKey);
  if (cached) return cached;
  let local: any;
  try {
    await ensureDbInitialized();
    const rows = await sql`
      SELECT m.*, (SELECT count(*)::int FROM "Chapters" c WHERE c."MangaId" = m."Id") as chapters_count
      FROM "Mangas" m WHERE m."Id" = ${id} LIMIT 1;
    `;
    local = rows[0];
    if (local?.IsHidden || local?.IsDraft) return null;
    if (local && local.SourceType !== 'crawl') {
      const manga = mapLocalManga(local);
      await cacheSet(cacheKey, manga, 180);
      return manga;
    }
  } catch {
    // Source stories can still be read while the local database is unavailable.
  }
  let gg: Awaited<ReturnType<typeof getGgDetail>> = null;
  try {
    gg = await getGgDetail(id);
  } catch {
    // A TruyenGG outage must not turn the whole story page into an SSR 500.
  }
  if (gg) {
    const mdCovers = await linkedMangaDexCovers([gg.manga.id]);
    const preferredCover = mdCovers.get(gg.manga.id);
    const manga = preferredCover ? { ...gg.manga, cover: preferredCover } : gg.manga;
    await rememberManga(manga);
    await cacheSet(cacheKey, manga, 300);
    return manga;
  }
  try {
    const data = await mangaDexGet('/manga/' + encodeURIComponent(id) + '?includes[]=cover_art&includes[]=author&includes[]=artist');
    const manga = mapMangaDexManga(data.data);
    await enrichMangaDexCards([manga]);
    await rememberManga(manga);
    await cacheSet(cacheKey, manga, 300);
    return manga;
  } catch {
    return local ? mapLocalManga(local) : null;
  }
}

async function mangaDexChapterFeed(id: string, language: string): Promise<ChapterCard[]> {
  const key = 'catalog:md:chapter-feed:v2:' + id + ':' + language;
  const cached = await cacheRead<ChapterCard[]>(key);
  if (cached?.fresh) return cached.value;
  try {
    const items = await loadMangaDexChapterFeed(id, language, mangaDexGet);
    await cacheSet(key, items, 300, 86400);
    return items;
  } catch (error) {
    // A source connection failure must not discard the last complete feed.
    if (cached) return cached.value;
    throw error;
  }
}

const chapterSyncRequests = new Map<string, Promise<ChapterCard[]>>();
const mergedChapterCacheKey = (id: string) => 'catalog:merged-chapters:v5:' + id;
async function verifyGgChapter(chapters: ChapterCard[]) {
  for (const chapter of new Set([chapters[0], chapters.at(-1), chapters[Math.floor(chapters.length / 2)]])) {
    if (chapter && await getGgReader(chapter.id).catch(() => null)) return;
  }
  throw new Error('TruyenGG reader unavailable');
}
async function matchingGgSource(manga: MangaCard, verifyReader = false) {
  const linked = await findChapterSourceLink(manga.id);
  if (linked) {
    const detail = await getGgDetail(linked);
    if (verifyReader && detail?.chapters.length) await verifyGgChapter(detail.chapters);
    return detail;
  }
  const verifiedPath = verifiedChapterSourcePath(manga.id);
  if (verifiedPath) {
    const id = ggId('truyengg:manga:' + verifiedPath.split('/').pop());
    await saveGgReferences([{ id, kind: 'manga', path: verifiedPath, mangaId: id }]);
    const detail = await getGgDetail(id);
    if (detail?.chapters.length && canLinkVerifiedChapterSource(manga, detail.manga)) {
      if (verifyReader) await verifyGgChapter(detail.chapters);
      await saveChapterSourceLink(manga.id, id, manga.title);
      return detail;
    }
  }
  const queries = [...new Set([manga.title, ...manga.alternativeTitle.split(/[;/|\n]/)].map(t => t.trim()).filter(t => t.length >= 4))].slice(0, 4);
  const candidates = new Set(await findGgMangaIdsBySlug(queries.map(chapterSourceSlug).filter(Boolean)));
  const missKey = 'chapter-source:miss:v3:' + manga.id + ':' + manga.title;
  if (!candidates.size && await cacheGet(missKey)) return null;
  let searchFailure: unknown;
  for (const query of queries) {
    try {
      const results = await searchGgTitles(query);
      const matches = results.filter(candidate => sameStoryTitle(manga, candidate));
      for (const candidate of matches) candidates.add(candidate.id);
      if (matches.length) break;
    } catch (error) {
      searchFailure = error;
      break;
    }
  }
  // Ambiguous editions and name collisions require a deliberate match instead of a guess.
  if (candidates.size > 3) { await cacheSet(missKey, true, 300); return null; }
  const details = await Promise.all([...candidates].map(id => getGgDetail(id)));
  const matches = details.filter(detail => detail && canLinkChapterSource(manga, detail.manga));
  const match = matches.length === 1 && matches[0]?.chapters.length ? matches[0] : null;
  if (!match) {
    if (searchFailure) throw searchFailure;
    await cacheSet(missKey, true, 300);
    return null;
  }
  if (verifyReader) await verifyGgChapter(match.chapters);
  await saveChapterSourceLink(manga.id, match.manga.id, manga.title);
  return match;
}

async function supplementalChapterFeed(id: string, snapshot?: MangaCard): Promise<{ chapters: ChapterCard[]; complete: boolean }> {
  const manga = snapshot || await getMangaDetail(id);
  if (!manga) return { chapters: [], complete: true };
  const source = await matchingGgSource(manga, Boolean(snapshot));
  if (!source) return { chapters: [], complete: true };
  const parts = chapterSourceParts(id, source.manga.id);
  await saveGgReferences(parts.filter(part => part.path).map(part => ({
    id: part.sourceId, kind: 'manga' as const, path: part.path!, mangaId: part.sourceId
  })));
  const loaded = await Promise.allSettled(parts.map(async part => ({
    part, detail: part.sourceId === source.manga.id ? source : await getGgDetail(part.sourceId)
  })));
  const aliases: ChapterCard[] = [];
  for (const result of loaded) {
    if (result.status !== 'fulfilled' || !result.value.detail) continue;
    const { part, detail } = result.value;
    const mapped = sourceChapterAliases(id, detail.chapters, ggId, part.offset, part.label);
    const aliasIds = new Map(detail.chapters.map((chapter, i) => [chapter.id, mapped[i].id]));
    await saveGgReferences(detail.refs.filter(ref => ref.kind === 'chapter' && aliasIds.has(ref.id)).map(ref => ({
      ...ref, id: aliasIds.get(ref.id)!, mangaId: id
    })));
    aliases.push(...mapped);
  }
  return { chapters: aliases, complete: loaded.every(result => result.status === 'fulfilled' && result.value.detail !== null) };
}

export async function backfillTruyenGgChapters(manga: MangaCard) {
  let primaryFailure: unknown;
  const primary = manga.source === 'mangadex' ? await mangaDexChapterFeed(manga.id, 'vi').catch(error => {
    primaryFailure = error;
    return [];
  }) : [];
  if (primary.length) return { status: 'has-chapters', count: primary.length };
  const { chapters } = await supplementalChapterFeed(manga.id, manga);
  if (!chapters.length) {
    if (primaryFailure) throw primaryFailure;
    return { status: 'no-verified-match', count: 0 };
  }
  const merged = mergeChapterSources(primary, chapters);
  await cacheSet(mergedChapterCacheKey(manga.id), merged, 300, 86400, true);
  return { status: 'backfilled', count: merged.length, chapterId: merged.at(-1)?.id };
}

async function canonicalChapterFeed(id: string, language: string): Promise<ChapterCard[]> {
  if (language !== 'vi') return mangaDexChapterFeed(id, language);
  const cacheKey = mergedChapterCacheKey(id);
  const cached = await cacheRead<ChapterCard[]>(cacheKey);
  if (cached?.fresh && cached.value.length) return cached.value;
  const pending = chapterSyncRequests.get(id); if (pending) return pending;
  const request = (async () => {
    const [primary, supplemental] = await Promise.allSettled([
      mangaDexChapterFeed(id, language).then(chapters => readerNavigation(chapters)),
      supplementalChapterFeed(id),
    ]);
    const mainChapters = primary.status === 'fulfilled' ? primary.value : [];
    const extraChapters = supplemental.status === 'fulfilled' ? supplemental.value.chapters : [];
    const merged = mergeChapterSources(mainChapters, extraChapters);
    if (primary.status === 'fulfilled' && supplemental.status === 'fulfilled' && supplemental.value.complete) {
      if (extraChapters.length) await cacheSet(cacheKey, merged, 300, 86400);
      return merged;
    }
    // Preserve chapters from the failed source while its cached feed is still usable.
    const available = primary.status === 'rejected'
      ? mergeChapterSources(cached?.value || [], extraChapters)
      : mergeChapterSources(merged, cached?.value || []);
    if (available.length) {
      if (extraChapters.length && supplemental.status === 'fulfilled' && supplemental.value.complete) {
        await cacheSet(cacheKey, available, 300, 86400);
      }
      return available;
    }
    if (primary.status === 'rejected') throw primary.reason;
    if (supplemental.status === 'rejected') throw supplemental.reason;
    return [];
  })();
  chapterSyncRequests.set(id, request);
  try { return await request; } finally { chapterSyncRequests.delete(id); }
}

// 5. MANGA CHAPTERS
export async function getMangaChapters(
  mangaId: string,
  page: number = 1,
  ascending: boolean = false,
  language: string = 'vi'
): Promise<{ items: ChapterCard[]; total: number; page: number; pageSize: number }> {
  const gg = language === 'vi' ? await getGgChapters(mangaId, ascending) : null;
  if (gg) return gg;
  await ensureDbInitialized();

  // Only locally managed stories use the stored chapter list. Crawled stories
  // may have incomplete placeholder rows; their source feed is authoritative.
  const rows = await sql`
    SELECT "Id", "MangaId", "Number", "Title", "Language", "PublishedAt", "ContentType", array_length("Pages", 1) as pages_count
    FROM "Chapters"
    WHERE "MangaId" = ${mangaId} AND "Language" = ${language}
      AND EXISTS (
        SELECT 1 FROM "Mangas" m WHERE m."Id" = ${mangaId} AND m."SourceType" <> 'crawl'
      )
      AND "PublishedAt" <= CURRENT_TIMESTAMP
      AND ("ScheduledPublishAt" IS NULL OR "ScheduledPublishAt" <= CURRENT_TIMESTAMP)
    ORDER BY "Number" DESC
  `;

  if (rows && rows.length > 0) {
    let sorted = rows;
    if (ascending) {
      sorted = [...rows].reverse();
    }
    const items: ChapterCard[] = sorted.map((r: any) => ({
      id: r.Id,
      mangaId: r.MangaId,
      number: Number(r.Number),
      title: r.Title || `Chương ${r.Number}`,
      language: r.Language || 'vi',
      publishedAt: r.PublishedAt ? new Date(r.PublishedAt).toISOString() : new Date().toISOString(),
      group: 'DokiTeam',
      pagesCount: Number(r.pages_count || 0),
      contentType: r.ContentType || 'comic'
    }));

    return {
      items,
      total: items.length,
      page: 1,
      pageSize: 1000
    };
  }

  const chapters = readerNavigation(await canonicalChapterFeed(mangaId, language));
  const items = ascending ? chapters : [...chapters].reverse();
  return { items, total: items.length, page: 1, pageSize: Math.max(1, items.length) };
}

const readerSourceRequests = new Map<string, Promise<any>>();

async function readerSourceGet(path: string): Promise<any> {
  const imageServer = path.startsWith('/at-home/server/');
  const key = 'reader:md:response:v1:' + path;
  const cached = await cacheRead<any>(key);
  if (cached?.fresh) return cached.value;

  // The HTML page and the chapter API can request the same uncached entry together.
  const pending = readerSourceRequests.get(path);
  if (pending) return pending;
  const request = (async () => {
    try {
      const result = await mangaDexGet(path);
      // Image server addresses are short lived; never reuse an expired address.
      await cacheSet(key, result, imageServer ? 60 : 300, imageServer ? 0 : 86400);
      return result;
    } catch (error) {
      if (cached && !imageServer && (error as { status?: number })?.status !== 404) return cached.value;
      throw error;
    }
  })();
  readerSourceRequests.set(path, request);
  try { return await request; } finally { readerSourceRequests.delete(path); }
}

// 6. CHAPTER READER
export async function getChapterReader(chapterId: string): Promise<ReaderData | null> {
  // Apply publication rules before rendering a local chapter or its metadata.
  const access = await sql`
    SELECT c."IsLocked", c."PublishedAt", c."ScheduledPublishAt", m."IsHidden", m."IsDraft"
    FROM "Chapters" c JOIN "Mangas" m ON m."Id" = c."MangaId" WHERE c."Id" = ${chapterId} LIMIT 1;
  `;
  const localChapter = access[0];
  if (localChapter && (localChapter.IsHidden || localChapter.IsDraft || localChapter.IsLocked
    || new Date(localChapter.PublishedAt).getTime() > Date.now()
    || (localChapter.ScheduledPublishAt && new Date(localChapter.ScheduledPublishAt).getTime() > Date.now()))) return null;
  const ref = await findGgReference(chapterId, 'chapter');
  const linkedSource = ref ? await findChapterSourceLink(ref.mangaId).catch(() => null) : null;
  if (ref && linkedSource) {
    const nativeRef = await findGgReference(ggId('truyengg:chap:' + ref.path), 'chapter');
    const parts = chapterSourceParts(ref.mangaId, linkedSource);
    const part = parts.find(item => item.sourceId === (nativeRef?.mangaId || linkedSource));
    if (!part) return null;
    const [reader, manga, navigation] = await Promise.all([
      getGgReader(chapterId, part.sourceId), getMangaDetail(ref.mangaId), canonicalChapterFeed(ref.mangaId, 'vi').catch(() => [])
    ]);
    if (!reader || !manga) return null;
    const chapters = navigation.length ? navigation
      : sourceChapterAliases(ref.mangaId, reader.navigation, ggId, part.offset, part.label);
    const chapter = chapters.find(item => item.id === chapterId)
      || sourceChapterAliases(ref.mangaId, [reader.chapter], ggId, part.offset, part.label)[0];
    return { ...reader, chapter, manga, navigation: readerNavigation(chapters, chapter) };
  }
  const gg = await getGgReader(chapterId);
  if (gg) {
    const [manga] = await sql`SELECT "IsHidden", "IsDraft" FROM "Mangas" WHERE "Id" = ${gg.manga.id} LIMIT 1`;
    return manga?.IsHidden || manga?.IsDraft ? null : gg;
  }
  await ensureDbInitialized();

  // Try DB chapter
  const chapRows = await sql`
    SELECT c.*, m."SourceType" as manga_source_type, m."Title" as manga_title, m."Cover" as manga_cover, m."Author" as manga_author
    FROM "Chapters" c
    JOIN "Mangas" m ON m."Id" = c."MangaId"
    WHERE c."Id" = ${chapterId}
    LIMIT 1;
  `;

  // Crawl metadata may contain chapter IDs with no stored images. Read those
  // IDs from the source, just as the chapter list uses the authoritative feed.
  if (chapRows.length > 0 && chapRows[0].manga_source_type !== 'crawl') {
    const c = chapRows[0];
    const chapter: ChapterCard = {
      id: c.Id,
      mangaId: c.MangaId,
      number: Number(c.Number),
      title: c.Title || `Chương ${c.Number}`,
      language: c.Language || 'vi',
      publishedAt: c.PublishedAt ? new Date(c.PublishedAt).toISOString() : new Date().toISOString(),
      contentType: c.ContentType || 'comic'
    };

    const manga: MangaCard = {
      id: c.MangaId,
      title: c.manga_title,
      alternativeTitle: '',
      author: c.manga_author || 'Chưa rõ',
      cover: c.manga_cover || '/cover-placeholder.svg',
      description: '',
      genres: [],
      status: 'ongoing',
      country: 'jp',
      demographic: 'shounen',
      updatedAt: new Date().toISOString(),
      chapters: []
    };

    const pages: string[] = c.Pages || [];
    if (!pages.length) throw new ReaderSourceError('Chương này chưa có ảnh để đọc. Vui lòng thử lại sau.');

    // Get sibling chapters for navigation
    const siblings = await sql`
      SELECT "Id", "Number", "Title" FROM "Chapters"
      WHERE "MangaId" = ${c.MangaId}
        AND "PublishedAt" <= CURRENT_TIMESTAMP AND "IsLocked" = false
        AND ("ScheduledPublishAt" IS NULL OR "ScheduledPublishAt" <= CURRENT_TIMESTAMP)
      ORDER BY "Number" ASC;
    `;

    const nav: ChapterCard[] = siblings.map((s: any) => ({
      id: s.Id,
      mangaId: c.MangaId,
      number: Number(s.Number),
      title: s.Title,
      language: 'vi',
      publishedAt: new Date().toISOString()
    }));

    return {
      chapter,
      manga,
      pages,
      dataSaverPages: pages,
      externalUrl: null,
      navigation: nav
    };
  }

  // MangaDex IDs are strictly UUIDv4; non-v4 UUIDs (e.g. missing TruyenGG MD5 refs) cannot exist on MangaDex.
  const isUuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(chapterId);
  const isUuidV4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(chapterId);
  if (isUuid && !isUuidV4) return null;

  return readMangaDexChapter(chapterId, {
    get: readerSourceGet,
    manga: getMangaDetail,
    chapters: canonicalChapterFeed
  });
}

// 7. TAGS
async function getMangaDexTags(): Promise<{ id: string; name: string }[]> {
  const key = 'catalog:tags:mangadex:v1';
  const cached = await cacheGet<{ id: string; name: string }[]>(key);
  if (cached) return cached;
  const data = await mangaDexGet('/manga/tag');
  const tags = (data.data || []).map((t: any) => ({
    id: t.id, name: t.attributes?.name?.vi || t.attributes?.name?.en || ''
  })).filter((t: { name: string }) => t.name);
  await cacheSet(key, tags, 3600);
  return tags;
}

export async function getTags(): Promise<{ id: string; name: string }[]> {
  const [remote, local, gg] = await Promise.allSettled([
    getMangaDexTags(),
    (async () => {
      await ensureDbInitialized();
      const rows = await sql`SELECT "Id", "Name" FROM "TaxonomyItems" WHERE "Type" = 'genre' ORDER BY "Name" ASC`;
      return rows.map((r: any) => ({ id: r.Id, name: r.Name as string }));
    })(),
    getGgTags()
  ]);
  const tags = new Map<string, { id: string; name: string }>();
  for (const result of [remote, gg, local]) {
    if (result.status !== 'fulfilled') continue;
    for (const tag of result.value) if (!tags.has(tag.name.toLowerCase())) tags.set(tag.name.toLowerCase(), tag);
  }
  return [...tags.values()].sort((a, b) => a.name.localeCompare(b.name, 'vi'));
}

// 8. AUTHORS
export async function getAuthorManga(name: string, page: number = 1, pageSize: number = 24): Promise<CatalogPage> {
  let decoded = name || '';
  for (let i = 0; i < 2; i++) {
    try {
      const next = decodeURIComponent(decoded);
      if (next === decoded) break;
      decoded = next;
    } catch {
      break;
    }
  }
  return searchCatalog({ author: decoded.trim(), page, pageSize });
}
