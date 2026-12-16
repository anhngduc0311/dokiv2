import { appendFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { backfillTruyenGgChapters } from '../src/lib/catalog-service';
import type { MangaCard } from '../src/lib/catalog-service';
import { chapterSourceSlug, verifiedChapterSourcePath } from '../src/lib/chapter-source-sync';
import { ensureDbInitialized, sql } from '../src/lib/db';
import { getGgDetail } from '../src/lib/truyengg-catalog';

const directory = process.argv[2];
if (!directory) throw new Error('An audit output directory is required');
const logFile = join(directory, 'truyengg-backfill-v2.jsonl');
const summaryFile = join(directory, 'truyengg-backfill-v2-summary.json');

interface AuditStory {
  id: string;
  title: string;
  alternativeTitle: string;
  author: string;
  country: string;
  source: MangaCard['source'] | null;
  persisted: boolean;
  hasChapters: boolean;
  seenZero: boolean | null;
  linked: boolean;
}

async function main() {
  await ensureDbInitialized();
  const [titles, slugs] = await Promise.all([
    sql`
      WITH cards AS (
        SELECT item, ac."UpdatedAt"
        FROM "AppCache" ac
        CROSS JOIN LATERAL jsonb_array_elements(
          CASE WHEN jsonb_typeof(ac."Value"->'items') = 'array'
               THEN ac."Value"->'items' ELSE '[]'::jsonb END
        ) item
        WHERE ac."Key" LIKE 'catalog:page:v1:%'
           OR ac."Key" LIKE 'catalog:browse:multi:v5:%'
           OR ac."Key" LIKE 'catalog:unique:v1:%'
        UNION ALL
        SELECT "Value", "UpdatedAt" FROM "AppCache" WHERE "Key" LIKE 'manga:detail:source:v3:%'
      ), latest AS (
        SELECT DISTINCT ON (item->>'id') (item->>'id')::uuid id, item
        FROM cards
        WHERE item->>'id' ~* '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$'
        ORDER BY item->>'id', "UpdatedAt" DESC
      ), gg AS (
        SELECT "MangaId" id, bool_or("Kind" = 'manga') native, count(*) FILTER (WHERE "Kind" = 'chapter') chapter_refs
        FROM "CatalogSourceRefs" WHERE "Source" = 'truyengg' GROUP BY "MangaId"
      ), feeds AS (
        SELECT (CASE WHEN "Key" LIKE 'catalog:md:%' THEN split_part("Key", ':', 5)
                     ELSE split_part("Key", ':', 4) END)::uuid id,
          bool_or(jsonb_array_length("Value") > 0) has_chapters
        FROM "AppCache"
        WHERE ("Key" LIKE 'catalog:md:chapter-feed:v2:%:vi' OR "Key" LIKE 'catalog:merged-chapters:v5:%')
          AND jsonb_typeof("Value") = 'array'
        GROUP BY 1
      ), local_chapters AS (
        SELECT c."MangaId" id FROM "Chapters" c JOIN "Mangas" m ON m."Id" = c."MangaId"
        WHERE m."SourceType" <> 'crawl' AND c."Language" = 'vi'
          AND c."PublishedAt" <= now() AND (c."ScheduledPublishAt" IS NULL OR c."ScheduledPublishAt" <= now())
        GROUP BY 1
      ), inventory AS (
        SELECT id FROM latest UNION SELECT "Id" FROM "Mangas" UNION SELECT id FROM gg WHERE native
      )
      SELECT i.id, coalesce(nullif(l.item->>'title', ''), m."Title", '') title,
        coalesce(nullif(l.item->>'alternativeTitle', ''), m."AlternativeTitle", '') "alternativeTitle",
        coalesce(nullif(l.item->>'author', ''), m."Author", '') author,
        coalesce(nullif(l.item->>'country', ''), m."Country", '') country,
        CASE WHEN gg.native THEN 'truyengg'
             WHEN m."SourceType" IS NOT NULL AND m."SourceType" <> 'crawl' THEN NULL
             ELSE 'mangadex' END source,
        m."Id" IS NOT NULL persisted,
        coalesce(gg.chapter_refs, 0) > 0 OR coalesce(f.has_chapters, false) OR lc.id IS NOT NULL
          OR coalesce(jsonb_array_length(CASE WHEN jsonb_typeof(l.item->'chapters') = 'array'
                     THEN l.item->'chapters' ELSE '[]'::jsonb END), 0) > 0 AS "hasChapters",
        f.has_chapters = false OR l.item->>'chaptersCount' = '0' OR l.item->>'totalChapters' = '0' AS "seenZero",
        link."MangaId" IS NOT NULL linked
      FROM inventory i LEFT JOIN latest l USING (id) LEFT JOIN gg USING (id) LEFT JOIN feeds f USING (id)
      LEFT JOIN local_chapters lc USING (id) LEFT JOIN "Mangas" m ON m."Id" = i.id
      LEFT JOIN "MangaChapterSources" link ON link."MangaId" = i.id
      WHERE NOT coalesce(m."IsHidden" OR m."IsDraft", false)
      ORDER BY i.id
    `,
    sql`SELECT regexp_replace("Path", '^/truyen-tranh/|-[0-9]+([.]html)?$', '', 'g') slug
        FROM "CatalogSourceRefs" WHERE "Source" = 'truyengg' AND "Kind" = 'manga'`,
  ]);
  const index = new Set(slugs.map(row => row.slug));
  const summary: Record<string, number> = { inventory: titles.length, persisted: titles.filter(row => row.persisted).length };
  const record = (status: string, row: { id: string; title: string }, count = 0, chapterId?: string, reason?: string) => {
    summary[status] = (summary[status] || 0) + 1;
    if (status === 'backfilled') summary.chapters = (summary.chapters || 0) + count;
    if (status !== 'previously-had-chapters') {
      appendFileSync(logFile, JSON.stringify({ id: row.id, title: row.title, status, count, chapterId, reason }) + '\n');
    }
  };
  const candidates = [];
  writeFileSync(logFile, '');
  console.log('TruyenGG audit inventory', JSON.stringify(summary));
  for (const row of titles as AuditStory[]) {
    if (row.hasChapters) {
      record('previously-had-chapters', row);
    } else {
      const indexed = [row.title, ...row.alternativeTitle.split(/[;/|\n]/)]
        .some(title => index.has(chapterSourceSlug(title)));
      const priority = row.linked || verifiedChapterSourcePath(row.id) || indexed ? 2 : row.seenZero || row.persisted ? 1 : 0;
      candidates.push({ row, priority });
    }
  }
  candidates.sort((a, b) => b.priority - a.priority);
  console.log('TruyenGG audit candidates', candidates.length, 'indexed', candidates.filter(item => item.priority === 2).length);
  let checked = 0;
  for (let offset = 0; offset < candidates.length; offset += 3) {
    await Promise.all(candidates.slice(offset, offset + 3).map(async ({ row }) => {
      try {
        if (row.source === 'truyengg') {
          const native = await getGgDetail(row.id);
          if (!native) throw new Error('Missing TruyenGG source');
          record(native.chapters.length ? 'has-chapters' : 'zero-on-source', native.manga, native.chapters.length);
          return;
        }
        if (!row.title) { record('missing-title', row); return; }
        const manga: MangaCard = { id: row.id, title: row.title, alternativeTitle: row.alternativeTitle,
          author: row.author, country: row.country, source: row.source || undefined,
          cover: '', description: '', genres: [], status: '', demographic: '', updatedAt: '', chapters: [] };
        const result = await backfillTruyenGgChapters(manga);
        record(result.status, row, result.count, result.chapterId);
        if (result.status === 'backfilled') console.log('TruyenGG added', row.id, result.count, result.chapterId, row.title);
      } catch (error) {
        const message = error instanceof Error ? error.message : '';
        const reason = message.match(/MangaDex HTTP \d+/)?.[0] ||
          (message.includes('TruyenGG') ? 'TruyenGG unavailable' : 'Upstream or database error');
        record('source-unavailable', row, 0, undefined, reason);
      }
    }));
    checked = Math.min(offset + 3, candidates.length);
    if (checked % 30 === 0 || checked === candidates.length) {
      console.log('TruyenGG audit progress', checked, '/', candidates.length, JSON.stringify(summary));
      writeFileSync(summaryFile, JSON.stringify({ complete: false, checked, candidates: candidates.length, ...summary }, null, 2));
    }
    await delay(450);
  }
  writeFileSync(summaryFile, JSON.stringify({ complete: true, checked, candidates: candidates.length, ...summary }, null, 2));
  console.log('TruyenGG audit complete', JSON.stringify(summary));
}

main().catch(error => {
  console.error('TruyenGG audit failed', error.message);
  process.exitCode = 1;
});
