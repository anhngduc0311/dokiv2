import { NextResponse } from 'next/server';
import { getChapterReader } from '@/lib/catalog-service';
import { ReaderSourceError } from '@/lib/mangadex-reader';
import { logReaderSourceFailure } from '@/lib/reader-logging';
import { MangaDexUnavailableError, MangaDexHttpError } from '@/lib/mangadex-catalog';
import { TruyenGgUnavailableError } from '@/lib/truyengg-catalog';

export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  try {
    const data = await getChapterReader(id);
    if (!data) return NextResponse.json({ message: 'Không tìm thấy chương truyện.' }, { status: 404 });
    return NextResponse.json(data);
  } catch (error) {
    logReaderSourceFailure(id, error);
    const isMangaDex = error instanceof MangaDexUnavailableError || error instanceof MangaDexHttpError;
    if (isMangaDex || error instanceof TruyenGgUnavailableError) {
      const source = isMangaDex ? 'MangaDex' : 'TruyenGG';
      return NextResponse.json({ message: `${source} tạm thời không phản hồi. Vui lòng thử lại sau.` }, {
        status: 503, headers: { 'Cache-Control': 'no-store', 'Retry-After': '15' },
      });
    }
    return NextResponse.json({
      message: error instanceof ReaderSourceError ? error.message : 'Chưa tải được chương. Vui lòng thử lại.'
    }, { status: 502 });
  }
}
