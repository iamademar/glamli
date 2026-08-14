/**
 * Streaming text chunker — the clean replacement for the prototype's
 * setInterval-based streamMessage. Yields growing slices of `full` so the
 * assistant bubble fills in progressively. Cancellable via AbortSignal so an
 * unmount stops the stream cleanly.
 *
 * Matches the prototype cadence: 3 chars every 18ms.
 */
export interface StreamOptions {
  chunkSize?: number;
  delayMs?: number;
  signal?: AbortSignal;
}

export async function* streamText(
  full: string,
  { chunkSize = 3, delayMs = 18, signal }: StreamOptions = {},
): AsyncGenerator<string> {
  let i = 0;
  while (i < full.length) {
    if (signal?.aborted) return;
    i = Math.min(full.length, i + chunkSize);
    yield full.slice(0, i);
    if (i < full.length) {
      await new Promise<void>((resolve) => setTimeout(resolve, delayMs));
    }
  }
}
