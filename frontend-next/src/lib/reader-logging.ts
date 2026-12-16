import { TruyenGgUnavailableError } from './truyengg-catalog';
import { MangaDexUnavailableError, MangaDexHttpError } from './mangadex-catalog';

const runtime = globalThis as typeof globalThis & { dokiReaderWarningUntil?: Partial<Record<'MangaDex' | 'TruyenGG', number>> };

export function logReaderSourceFailure(id: string, error: unknown) {
  const isMangaDex = error instanceof MangaDexUnavailableError
    || (typeof MangaDexHttpError === 'function' && error instanceof MangaDexHttpError);
  if (!(error instanceof TruyenGgUnavailableError) && !isMangaDex) {
    console.error('Reader source unavailable', id, error);
    return;
  }

  const now = Date.now();
  const source = isMangaDex ? 'MangaDex' : 'TruyenGG';
  const warnings = runtime.dokiReaderWarningUntil ??= {};
  if (now < (warnings[source] ?? 0)) return;
  warnings[source] = now + 60_000;
  const cause = error.cause as { code?: string } | undefined;
  console.warn(`${source} reader source unavailable`, id, cause?.code || error.message);
}
