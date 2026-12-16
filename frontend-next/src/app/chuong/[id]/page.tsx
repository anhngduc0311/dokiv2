import Link from 'next/link';
import { cache } from 'react';
import { notFound } from 'next/navigation';
import ReaderClient from './client';
import { loadReader } from '@/lib/seo-data';
import { logReaderSourceFailure } from '@/lib/reader-logging';
import { findGgReference } from '@/lib/source-references';
import { GG_ORIGIN } from '@/lib/truyengg-parser';
import { MangaDexUnavailableError, MangaDexHttpError } from '@/lib/mangadex-catalog';
import { pageMetadata, absoluteUrl, breadcrumbSchema } from '@/lib/seo';
import { JsonLd } from '@/components/seo/json-ld';

export const dynamic = 'force-dynamic';
type Props = { params: Promise<{ id: string }> };
const readerPageData = cache(async (id: string) => {
  try { return { data: await loadReader(id), unavailable: false, mangaDexUnavailable: false }; }
  catch (error) {
    logReaderSourceFailure(id, error);
    return {
      data: null,
      unavailable: true,
      mangaDexUnavailable: error instanceof MangaDexUnavailableError
        || (typeof MangaDexHttpError === 'function' && error instanceof MangaDexHttpError)
    };
  }
});
export async function generateMetadata({ params }: Props) {
  const { id } = await params;
  const { data, unavailable } = await readerPageData(id);
  if (unavailable) return {
    ...pageMetadata('Chưa tải được chương', 'Nguồn truyện tạm thời không phản hồi. Vui lòng thử lại.', `/chuong/${encodeURIComponent(id)}`),
    robots: { index: false, follow: true },
  };
  if (!data) notFound();
  return pageMetadata(`${data.manga.title} - ${data.chapter.title || `Chương ${data.chapter.number}`}`, `Đọc ${data.manga.title} - ${data.chapter.title || `Chương ${data.chapter.number}`} tiếng Việt. Xem danh sách chương và tiếp tục đọc tại DokiTruyen.`, `/chuong/${encodeURIComponent(id)}`, data.manga.cover);
}
export default async function ChapterPage({ params }: Props) {
  const { id } = await params;
  const { data, unavailable, mangaDexUnavailable } = await readerPageData(id);
  if (unavailable) {
    const reference = await findGgReference(id, 'chapter');
    const mangaDexChapter = mangaDexUnavailable && /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(id);
    const sourceUrl = reference ? new URL(reference.path, GG_ORIGIN).href
      : mangaDexChapter ? `https://mangadex.org/chapter/${id}` : undefined;
    return <ReaderClient
      key={id}
      chapterId={id}
      initialData={null}
      initialError={mangaDexUnavailable ? 'MangaDex tạm thời không phản hồi. Vui lòng thử lại.' : 'Nguồn truyện tạm thời không phản hồi. Vui lòng thử lại.'}
      sourceUrl={sourceUrl}
      sourceLabel={reference ? 'TruyenGG' : 'MangaDex'}
    />;
  }
  if (!data) notFound();
  const path = `/chuong/${encodeURIComponent(id)}`;
  const mangaPath = `/truyen-tranh/${encodeURIComponent(data.manga.id)}`;
  const title = data.chapter.title || `Chương ${data.chapter.number}`;
  const position = data.navigation.findIndex(chapter => chapter.id === id);
  return <>
    <JsonLd data={{ '@context': 'https://schema.org', '@type': 'Chapter', '@id': absoluteUrl(path) + '#chapter', name: title,
      url: absoluteUrl(path), position: data.chapter.number, inLanguage: data.chapter.language,
      isPartOf: { '@type': 'ComicSeries', '@id': absoluteUrl(mangaPath) + '#series', name: data.manga.title, url: absoluteUrl(mangaPath) },
    }} />
    <JsonLd data={breadcrumbSchema([{ name: 'Trang chủ', path: '/' }, { name: data.manga.title, path: mangaPath }, { name: title, path }])} />
    <nav className="reader-seo-nav" aria-label="Đường dẫn và điều hướng chương">
      <Link href="/">Trang chủ</Link><Link href={mangaPath}>{data.manga.title}</Link>
      {position > 0 && <Link prefetch={false} rel="prev" href={`/chuong/${data.navigation[position - 1].id}`}>Chương trước</Link>}
      {position >= 0 && position < data.navigation.length - 1 && <Link prefetch={false} rel="next" href={`/chuong/${data.navigation[position + 1].id}`}>Chương sau</Link>}
    </nav>
    <h1 className="reader-seo-title">{data.manga.title} - {title}</h1>
    <ReaderClient key={id} initialData={data} />
  </>;
}
