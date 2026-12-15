import { TruyenGgUnavailableError } from './truyengg-catalog';

const runtime = globalThis as typeof globalThis & { dokiTruyenGgWarningUntil?: number };

export function logReaderSourceFailure(id: string, error: unknown) {
  if (!(error instanceof TruyenGgUnavailableError)) {
    console.error('Reader source unavailable', id, error);
    return;
  }

  const now = Date.now();
  if (now < (runtime.dokiTruyenGgWarningUntil ?? 0)) return;
  runtime.dokiTruyenGgWarningUntil = now + 60_000;
  console.warn('TruyenGG reader source unavailable', id, error.message);
}
