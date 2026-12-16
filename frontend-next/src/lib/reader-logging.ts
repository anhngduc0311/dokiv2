import { TruyenGgUnavailableError } from './truyengg-catalog';
import { MangaDexUnavailableError } from './mangadex-catalog';

const runtime = globalThis as typeof globalThis & { dokiReaderWarningUntil?: Partial<Record<'MangaDex' | 'TruyenGG', number>> };

export function logReaderSourceFailure(id: string, error: unknown) {
  if (!(error instanceof TruyenGgUnavailableError) && !(error instanceof MangaDexUnavailableError)) {
    console.error('Reader source unavailable', id, error);
    return;
  }

  const now = Date.now();
  const source = error instanceof MangaDexUnavailableError ? 'MangaDex' : 'TruyenGG';
  const warnings = runtime.dokiReaderWarningUntil ??= {};
  if (now < (warnings[source] ?? 0)) return;
  warnings[source] = now + 60_000;
  const cause = error.cause as { code?: string } | undefined;
  console.warn(`${source} reader source unavailable`, id, cause?.code || error.message);
}
