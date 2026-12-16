import type { MangaCard, ChapterCard } from './catalog-service';

export function normalizeStoryTitle(title: string): string {
  return title.normalize('NFKD').replace(/\p{M}/gu, '').replace(/[đĐ]/g, 'd').replace(/[×✕✖]/g, 'x')
    .toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');
}
export function chapterSourceSlug(title: string): string {
  return title.normalize('NFKD').replace(/\p{M}/gu, '').replace(/[đĐ]/g, 'd')
    .toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
}

const VERIFIED_CHAPTER_SOURCES: Record<string, { path: string; title?: string }> = {
  '32d76d19-8a05-4db0-9fc2-e0b0648fe9d0': { path: '/truyen-tranh/toi-thang-cap-mot-minh-5898' },
  'e3e2c204-ccc4-4061-b9e0-526a8b47d652': { path: '/truyen-tranh/tan-trang-nha-cung-gyaru-23976' },
  '596191eb-69ee-4401-983e-cc07e277fa17': { path: '/truyen-tranh/hoan-doi-dieu-ky-1241', title: 'hoandoidieukylookism' },
  '077a3fed-1634-424f-be7a-9a96b7f07b78': { path: '/truyen-tranh/vuong-gia-thien-ha-1-245', title: 'vuonggiathienha' },
  '227e3f72-863f-46f9-bafe-c43104ca29ee': { path: '/truyen-tranh/fairy-tail-190' },
  'a1c7c817-4e59-43b7-9365-09675a149a6f': { path: '/truyen-tranh/one-piece-128', title: 'onepiecedaohaitac' },
  '9a414441-bbad-43f1-a3a7-dc262ca790a3': { path: '/truyen-tranh/toan-tri-doc-gia-9702' },
  '68112dc1-2b80-4f20-beb8-2f2a8716a430': { path: '/truyen-tranh/vu-trang-sieu-nhien-11160', title: 'vutrangsieunhiendandadan' },
  'c52b2ce3-7f95-469c-96b0-479524fb7a1a': { path: '/truyen-tranh/jujutsu-kaisen-chu-thuat-hoi-chien-5058', title: 'jujutsukaisenchuthuathoichien' },
  '6a468761-5bd6-4de0-a0cb-47cb456ac2e0': { path: '/truyen-tranh/chuyen-sinh-ma-phap-dac-biet-yeu-6125', title: 'chuyensinhmaphapdacbietyeu' },
  '73886188-f459-4b80-8781-66a60520b420': { path: '/truyen-tranh/cau-chuyen-co-tich-cua-me-ke-8381' },
  'd86cf65b-5f6c-437d-a0af-19a31f94ec55': { path: '/truyen-tranh/please-dont-bully-me-nagatoro-san-3770', title: 'pleasedontbullymenagatorosan' },
  '38f386ce-f2dc-4f2b-99f9-522eab56078d': { path: '/truyen-tranh/nhan-vat-webtoon-na-kang-lim-15416' },
  'cddd1849-ab36-4304-8103-06ba4062b5e6': { path: '/truyen-tranh/kubo-san-wa-boku-mobu-wo-yurusanai-8379' },
  'bd6d0982-0091-4945-ad70-c028ed3c0917': { path: '/truyen-tranh/chuyen-sinh-khong-nghe-nghiep-toi-se-co-gang-het-suc-neu-toi-den-the-gioi-khac-642', title: 'chuyensinhkhongnghenghieptoisecoganghetsucneutoidenthegioikhac' },
  'b0b721ff-c388-4486-aa0f-c2b0bb321512': { path: '/truyen-tranh/sousou-no-frieren-10247' },
  'e1847df1-db22-4279-95e2-9dbbbd1bbfbc': { path: '/truyen-tranh/cha-oi-con-khong-muon-ket-hon-dau-11040', title: 'chaoiconkhongmuonkethondau' },
  '304ceac3-8cdb-4fe7-acf7-2b6ff7a60613': { path: '/truyen-tranh/dai-chien-nguoi-khong-lo-462', title: 'daichiennguoikhonglo' },
  '7aca4aea-face-4058-9cab-42fdc52e8367': { path: '/truyen-tranh/de-yen-cho-tieu-thu-hien-11335', title: 'deyenchotieuthuhien' },
  'd90ea6cb-7bc3-4d80-8af0-28557e6c4e17': { path: '/truyen-tranh/my-vi-ham-nguc-18138' },
  'e0a9e33b-6def-431b-87db-ae2b26a501a0': { path: '/truyen-tranh/the-reincarnated-inferior-magic-swordsman-10567' },
  'f2f161df-63f3-4bef-bc54-c97159223b1e': { path: '/truyen-tranh/cuoc-song-rap-khuon-cua-mot-quy-co-tai-sinh-12245' },
  'fef2e4da-36f9-48e9-8317-2516f4b6ab14': { path: '/truyen-tranh/quy-toc-tai-sinh-thang-tien-nho-ky-nang-tham-dinh-vi-thua-ke-mot-lanh-dia-nho-yeu-nen-khi-tuyen-dung-nguoi-tai-da-tro-thanh-lanh-dia-manh-nhat-17855' },
  'efebd0bc-eb88-477c-bcc3-90413395a2a3': { path: '/truyen-tranh/roxana-phuong-phap-bao-ve-anh-trai-cua-nu-chinh-25872', title: 'roxanaphuongphapbaoveanhtraicuanuchinh' },
  'df361a38-eef6-4674-bec6-86d08aa1d1aa': { path: '/truyen-tranh/tsumiki-ogami-va-cuoc-song-dieu-ky-17694' },
  'aa6c76f7-5f5f-46b6-a800-911145f81b9b': { path: '/truyen-tranh/my-dress-up-darling-16297' },
  '9d9041cc-6f82-403a-b0c9-aca68ce76bc2': { path: '/truyen-tranh/hoang-de-va-nu-hiep-si-8920' },
  '6ad54367-4165-43ed-9a7d-71179c520180': { path: '/truyen-tranh/chainsmoker-cat-24232' },
  '0aea9f43-d4a9-4bf7-bebc-550a512f9b95': { path: '/truyen-tranh/shikimori-san-khong-chi-de-thuong-thoi-dau-14759', title: 'shikimorisankhongchidethuongthoidau' },
  '16851fef-456a-4efe-ae95-5ac51aa0506a': { path: '/truyen-tranh/toi-la-con-trong-nha-nay-9269' },
};

export function verifiedChapterSourcePath(mangaId: string): string | undefined {
  return VERIFIED_CHAPTER_SOURCES[mangaId]?.path;
}

function titleKeys(manga: Pick<MangaCard, 'title' | 'alternativeTitle'>): Set<string> {
  return new Set([manga.title, ...manga.alternativeTitle.split(/[;/|\n]/)]
    .map(normalizeStoryTitle).filter(key => key.length >= 4));
}
export function sameStoryTitle(a: Pick<MangaCard, 'title' | 'alternativeTitle'>, b: Pick<MangaCard, 'title' | 'alternativeTitle'>): boolean {
  const keys = titleKeys(a); return [...titleKeys(b)].some(key => keys.has(key));
}
function knownAuthors(author: string): string[] {
  return author.split(/[/;|(),]/).map(name => name.normalize('NFKD').replace(/\p{M}/gu, '').replace(/[đĐ]/g, 'd').toLowerCase()
    .replace(/ou\b/g, 'o')
    .split(/[^\p{L}\p{N}]+/u).filter(Boolean).sort().join(' '))
    .filter(name => name && !['cap dang nhat', 'chua ro', 'unknown', 'updating', 'chua gia ro tac'].includes(name));
}
export function canLinkChapterSource(manga: MangaCard, candidate: MangaCard): boolean {
  if (!sameStoryTitle(manga, candidate)) return false;
  const aliases: Record<string, string> = { jp: 'ja', cn: 'zh', 'zh-hk': 'zh' };
  const a = aliases[manga.country] || manga.country; const b = aliases[candidate.country] || candidate.country;
  if (a && b && a !== b) return false;
  const authors = knownAuthors(manga.author); const candidateAuthors = knownAuthors(candidate.author);
  if (authors.length && candidateAuthors.length && !authors.some(author => candidateAuthors.includes(author))) return false;
  return true;
}

export function canLinkVerifiedChapterSource(manga: MangaCard, candidate: MangaCard): boolean {
  if (canLinkChapterSource(manga, candidate)) return true;
  const verifiedTitle = VERIFIED_CHAPTER_SOURCES[manga.id]?.title;
  return Boolean(verifiedTitle) && verifiedTitle === normalizeStoryTitle(candidate.title) &&
    canLinkChapterSource(manga, { ...candidate, alternativeTitle: manga.title });
}

function hasRealCover(manga: Pick<MangaCard, 'cover'>): boolean {
  return Boolean(manga.cover && !manga.cover.includes('cover-placeholder'));
}
function isMangaDexCover(manga: Pick<MangaCard, 'source' | 'cover'>): boolean {
  if (!hasRealCover(manga)) return false;
  return manga.source === 'mangadex'
    || manga.cover.includes('mangadex.org')
    || manga.cover.includes('mangadex.network');
}

export function deduplicateCatalogItems(items: MangaCard[]): MangaCard[] {
  const result: MangaCard[] = [];
  const groups = new Map<string, number[]>();
  const completeness = (manga: MangaCard) => Math.max(manga.totalChapters || 0, manga.chaptersCount || 0,
    ...manga.chapters.map(chapter => chapter.number), 0);
  for (const manga of items) {
    const key = normalizeStoryTitle(manga.title);
    const candidates = groups.get(key) || [];
    const index = candidates.find(i => result[i].id === manga.id || canLinkChapterSource(result[i], manga));
    if (index === undefined) {
      groups.set(key, [...candidates, result.length]);
      result.push(manga);
    } else {
      const previous = result[index];
      const mangaWins = completeness(manga) > completeness(previous)
        || (completeness(manga) === completeness(previous) && manga.chapters.length > previous.chapters.length);
      const winner = mangaWins ? manga : previous;
      const loser = mangaWins ? previous : manga;
      result[index] = isMangaDexCover(loser) && !isMangaDexCover(winner)
        ? { ...winner, cover: loser.cover }
        : winner;
    }
  }
  return result;
}
export function mergeChapterSources(primary: ChapterCard[], supplemental: ChapterCard[]): ChapterCard[] {
  const selected = new Map<string, ChapterCard>();
  const key = (chapter: ChapterCard) => chapter.number > 0 ? String(chapter.number) : chapter.title.trim().toLowerCase();
  // Preserve source IDs for existing MangaDex chapters. Supplemental chapters only fill gaps.
  for (const chapter of supplemental) if (!selected.has(key(chapter))) selected.set(key(chapter), chapter);
  for (const chapter of primary) selected.set(key(chapter), chapter);
  return [...selected.values()].sort((a, b) => a.number - b.number || a.publishedAt.localeCompare(b.publishedAt));
}
export function sourceChapterAliases(canonicalId: string, chapters: ChapterCard[], identify: (key: string) => string, offset = 0, label = ''): ChapterCard[] {
  return chapters.map(chapter => ({ ...chapter,
    id: identify('truyengg:alias:' + canonicalId + ':' + chapter.id), mangaId: canonicalId,
    number: chapter.number + offset,
    title: offset ? 'Chương ' + (chapter.number + offset) + (label ? ' · ' + label + ' - ' + chapter.title : '') : chapter.title
  }));
}

export interface ChapterSourcePart { sourceId: string; offset: number; label?: string; path?: string }
export function chapterSourceParts(canonicalId: string, matchedSourceId: string): ChapterSourcePart[] {
  // Verified source editions: TruyenGG resets numbering after 110 chapters and again after 69.
  // Keep these explicit; never infer that an arbitrary sequel belongs to the same MangaDex entry.
  if (canonicalId === '32d76d19-8a05-4db0-9fc2-e0b0648fe9d0' && matchedSourceId === 'ef65c99b-a3c2-4cf1-3f86-629eafdb2648') {
    return [
      { sourceId: matchedSourceId, offset: 0 },
      { sourceId: '4fcbafa7-2904-9abb-e354-5e551398d436', offset: 110, label: 'SS2', path: '/truyen-tranh/toi-thang-cap-mot-minh-ss2-10087' },
      { sourceId: 'a6cd5fbb-3666-5028-8e69-8e3cc1b3f0d5', offset: 179, label: 'SS3', path: '/truyen-tranh/solo-leveling-ss3-13597' }
    ];
  }
  return [{ sourceId: matchedSourceId, offset: 0 }];
}

export function uniqueChapterSourceMatch(manga: MangaCard, candidates: MangaCard[]): MangaCard | null {
  const matches = [...new Map(candidates.filter(candidate => canLinkChapterSource(manga, candidate)).map(candidate => [candidate.id, candidate])).values()];
  return matches.length === 1 ? matches[0] : null;
}
