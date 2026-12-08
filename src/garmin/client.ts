import { AppError } from '../utils/errors.js';
import { silentLogger, type Logger } from '../utils/logging.js';

export interface HttpClientOptions {
  /** Base URL of the upstream API. Its host is always allowed. */
  baseUrl: string;
  /** Additional allowed hosts. Requests to any other host are refused (SSRF guard). */
  allowedHosts?: string[];
  /** Returns the Authorization header value, e.g. "Bearer ...". */
  getAuthorization?: () => Promise<string>;
  /** Called once after a 401 so credentials can be refreshed before a single retry. */
  onUnauthorized?: () => Promise<void>;
  timeoutMs?: number;
  maxRetries?: number;
  baseDelayMs?: number;
  maxDelayMs?: number;
  /** Retry-After values above this are not waited for; the error is surfaced instead. */
  maxRetryAfterMs?: number;
  fetch?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
  random?: () => number;
  logger?: Logger;
}

const defaultSleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/** Parses Retry-After (delta-seconds or HTTP-date) into milliseconds. */
export function parseRetryAfter(value: string | null, now: number = Date.now()): number | undefined {
  if (!value) return undefined;
  const trimmed = value.trim();
  if (/^\d+$/.test(trimmed)) return Number(trimmed) * 1000;
  const date = Date.parse(trimmed);
  if (Number.isNaN(date)) return undefined;
  return Math.max(0, date - now);
}

async function readJsonOrNull(response: Response): Promise<unknown> {
  if (response.status === 204) return null;
  const text = await response.text();
  return text.trim() === '' ? null : (JSON.parse(text) as unknown);
}

/**
 * Centralized upstream HTTP client: host allowlist, timeouts, bounded
 * exponential backoff with full jitter, Retry-After handling and error
 * mapping. Never logs URLs with query strings, headers or bodies.
 */
export class HttpClient {
  private readonly base: URL;
  private readonly allowedHosts: Set<string>;
  private readonly opts: Required<
    Pick<HttpClientOptions, 'timeoutMs' | 'maxRetries' | 'baseDelayMs' | 'maxDelayMs' | 'maxRetryAfterMs'>
  >;
  private readonly fetchImpl: typeof fetch;
  private readonly sleep: (ms: number) => Promise<void>;
  private readonly random: () => number;
  private readonly logger: Logger;

  constructor(private readonly options: HttpClientOptions) {
    this.base = new URL(options.baseUrl);
    if (this.base.protocol !== 'https:') throw new AppError('CONFIG', 'Upstream base URL must use https.');
    this.allowedHosts = new Set([this.base.host, ...(options.allowedHosts ?? [])]);
    this.opts = {
      timeoutMs: options.timeoutMs ?? 15_000,
      maxRetries: options.maxRetries ?? 3,
      baseDelayMs: options.baseDelayMs ?? 500,
      maxDelayMs: options.maxDelayMs ?? 8_000,
      maxRetryAfterMs: options.maxRetryAfterMs ?? 30_000,
    };
    this.fetchImpl = options.fetch ?? fetch;
    this.sleep = options.sleep ?? defaultSleep;
    this.random = options.random ?? Math.random;
    this.logger = options.logger ?? silentLogger;
  }

  private resolve(path: string, query?: Record<string, string | number | undefined>): URL {
    const url = new URL(path, this.base);
    if (url.protocol !== 'https:' || !this.allowedHosts.has(url.host)) {
      throw new AppError('INTERNAL', 'Refusing request to a non-allowlisted upstream host.');
    }
    for (const [k, v] of Object.entries(query ?? {})) {
      if (v !== undefined) url.searchParams.set(k, String(v));
    }
    return url;
  }

  private backoff(attempt: number): number {
    const ceiling = Math.min(this.opts.maxDelayMs, this.opts.baseDelayMs * 2 ** attempt);
    return Math.round(this.random() * ceiling);
  }

  /** GET a JSON document. An empty body (for example HTTP 204) resolves to null. */
  async getJson(
    path: string,
    query?: Record<string, string | number | undefined>,
    init: { signal?: AbortSignal } = {},
  ): Promise<unknown> {
    return this.send('GET', this.resolve(path, query), 'application/json', readJsonOrNull, init.signal);
  }

  /** POST without a body and return the response as trimmed text. */
  async postText(path: string, init: { signal?: AbortSignal } = {}): Promise<string> {
    return this.send('POST', this.resolve(path), 'text/plain, */*', async (r) => (await r.text()).trim(), init.signal);
  }

  private async send<T>(
    method: 'GET' | 'POST',
    url: URL,
    accept: string,
    read: (response: Response) => Promise<T>,
    callerSignal: AbortSignal | undefined,
  ): Promise<T> {
    let refreshed = false;
    for (let attempt = 0; ; attempt++) {
      const headers: Record<string, string> = { accept };
      if (this.options.getAuthorization) headers.authorization = await this.options.getAuthorization();

      const timeout = AbortSignal.timeout(this.opts.timeoutMs);
      const signal = callerSignal ? AbortSignal.any([callerSignal, timeout]) : timeout;
      let response: Response;
      try {
        response = await this.fetchImpl(url, { method, headers, signal, redirect: 'error' });
      } catch (error) {
        if (callerSignal?.aborted) throw new AppError('UPSTREAM_UNAVAILABLE', 'Request was cancelled.');
        const isTimeout = timeout.aborted;
        const code = isTimeout ? 'UPSTREAM_TIMEOUT' : 'UPSTREAM_UNAVAILABLE';
        if (attempt < this.opts.maxRetries) {
          this.logger.warn('upstream request failed; retrying', { path: url.pathname, attempt, code });
          await this.sleep(this.backoff(attempt));
          continue;
        }
        throw new AppError(code, isTimeout ? 'Upstream request timed out.' : 'Upstream service is unreachable.', {
          cause: error,
        });
      }

      if (response.ok) {
        try {
          return await read(response);
        } catch (error) {
          throw new AppError('UPSTREAM_INVALID_RESPONSE', 'Upstream returned a malformed response.', { cause: error });
        }
      }

      // Drain body without reading it into logs.
      await response.body?.cancel().catch(() => undefined);
      const status = response.status;

      if (status === 401 && this.options.onUnauthorized && !refreshed) {
        refreshed = true;
        await this.options.onUnauthorized();
        attempt--; // credential refresh does not consume a retry
        continue;
      }
      if (status === 401 || status === 403) {
        throw new AppError('UPSTREAM_AUTH', 'Upstream rejected the configured Garmin credentials.');
      }
      if (status === 404) throw new AppError('NOT_FOUND', 'Requested upstream resource was not found.');

      const transient = status === 429 || status >= 500;
      if (!transient) throw new AppError('UPSTREAM_INVALID_RESPONSE', `Upstream returned HTTP ${status}.`);

      const retryAfterMs = parseRetryAfter(response.headers.get('retry-after'));
      const code = status === 429 ? 'UPSTREAM_RATE_LIMITED' : 'UPSTREAM_UNAVAILABLE';
      const canWait = retryAfterMs === undefined || retryAfterMs <= this.opts.maxRetryAfterMs;
      if (attempt < this.opts.maxRetries && canWait) {
        this.logger.warn('upstream transient error; retrying', { path: url.pathname, status, attempt });
        await this.sleep(retryAfterMs ?? this.backoff(attempt));
        continue;
      }
      throw new AppError(
        code,
        status === 429 ? 'Upstream rate limit reached.' : `Upstream service error (HTTP ${status}).`,
        retryAfterMs === undefined ? {} : { retryAfterSeconds: Math.ceil(retryAfterMs / 1000) },
      );
    }
  }
}

export interface AccessToken {
  value: string;
  /** Epoch milliseconds. */
  expiresAt: number;
}

/**
 * Holds an access token and refreshes it before expiry. Concurrent callers
 * share a single in-flight refresh. Refresh failures are not cached.
 */
export class RefreshingToken {
  private current: AccessToken | undefined;
  private pending: Promise<AccessToken> | undefined;

  constructor(
    private readonly refresh: () => Promise<AccessToken>,
    private readonly skewMs = 60_000,
    private readonly now: () => number = Date.now,
  ) {}

  async get(): Promise<string> {
    if (this.current && this.current.expiresAt - this.skewMs > this.now()) return this.current.value;
    return (await this.forceRefresh()).value;
  }

  invalidate(): void {
    this.current = undefined;
  }

  forceRefresh(): Promise<AccessToken> {
    this.pending ??= this.refresh()
      .then((token) => {
        this.current = token;
        return token;
      })
      .finally(() => {
        this.pending = undefined;
      });
    return this.pending;
  }
}
