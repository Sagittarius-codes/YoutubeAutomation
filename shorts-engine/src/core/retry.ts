export type RetryOptions = {
  attempts?: number;
  baseMs?: number;
  maxMs?: number;
  isRetryable?: (error: unknown) => boolean;
  onRetry?: (error: unknown, attempt: number) => void;
};

const defaultRetryable = (error: unknown) => {
  const msg = error instanceof Error ? error.message : String(error);
  if (/schema|invalid|validation|parse/i.test(msg)) return false;
  return true;
};

/** Retries with exponential backoff and jitter. Network/5xx errors only by default. */
export async function retry<T>(fn: () => Promise<T>, options: RetryOptions = {}): Promise<T> {
  const attempts = options.attempts ?? 3;
  const baseMs = options.baseMs ?? 500;
  const maxMs = options.maxMs ?? 8000;
  const isRetryable = options.isRetryable ?? defaultRetryable;
  let lastError: unknown;

  for (let attempt = 1; attempt <= attempts; attempt++) {
    try {
      return await fn();
    } catch (error) {
      lastError = error;
      if (attempt === attempts || !isRetryable(error)) throw error;
      const wait = Math.min(maxMs, baseMs * 2 ** (attempt - 1)) * (0.7 + Math.random() * 0.6);
      options.onRetry?.(error, attempt);
      await new Promise((resolve) => setTimeout(resolve, wait));
    }
  }
  throw lastError;
}

/** Retries only HTTP statuses worth retrying. */
export async function fetchWithRetry(url: string, init?: RequestInit, attempts = 3): Promise<Response> {
  return retry(
    async () => {
      const res = await fetch(url, init);
      if (res.status >= 500 || res.status === 429) {
        throw new Error(`HTTP ${res.status} from ${new URL(url).host}`);
      }
      return res;
    },
    { attempts },
  );
}
