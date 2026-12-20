export interface OperationalTelemetrySnapshot {
  started: number;
  deduplicated: number;
  succeeded: number;
  failed: number;
  cancelled: number;
  active: number;
  queued: number;
  max_concurrency: number;
  total_latency_ms: number;
  avg_latency_ms: number;
  max_latency_ms: number;
}

export class OperationCancelledError extends Error {
  public readonly code = "OPERATION_CANCELLED";

  constructor(message: string = "Operation was cancelled via AbortSignal") {
    super(message);
    this.name = "OperationCancelledError";
  }
}

function toAbortError(signal: AbortSignal): Error {
  const reason: unknown = signal.reason;
  if (reason instanceof Error) {
    return reason;
  }
  if (typeof reason === "string" && reason.length > 0) {
    return new OperationCancelledError(reason);
  }
  return new OperationCancelledError();
}

function isAbortLikeError(err: unknown, signal?: AbortSignal): boolean {
  if (signal?.aborted) return true;
  if (err instanceof OperationCancelledError) return true;
  if (err instanceof Error) {
    if (err.name === "AbortError") return true;
    const code = (err as { code?: unknown }).code;
    if (code === "ABORT_ERR" || code === "OPERATION_CANCELLED") return true;
  }
  return false;
}

interface SharedFlight<V> {
  controller: AbortController;
  promise: Promise<V>;
  activeWaiters: number;
}

/**
 * Coalesces identical concurrent async operations under a single underlying execution.
 *
 * Cancellation semantics:
 * - If one caller aborts while other callers are still awaiting the same key, only the
 *   aborted caller rejects; the shared execution continues for remaining callers.
 * - If every caller awaiting a key aborts, the shared AbortController is aborted and
 *   the cache slot is released immediately.
 * - Once the underlying promise settles (resolves or rejects), the slot is released so
 *   future calls execute fresh.
 */
export class InFlightDeduplicator<K = string, V = unknown> {
  private readonly flights = new Map<K, SharedFlight<V>>();
  private startedCount = 0;
  private deduplicatedCount = 0;
  private succeededCount = 0;
  private failedCount = 0;
  private cancelledCount = 0;
  private totalLatencyMs = 0;
  private maxLatencyMs = 0;
  private completedSamples = 0;

  public inFlightCount(): number {
    return this.flights.size;
  }

  public has(key: K): boolean {
    return this.flights.has(key);
  }

  public run(
    key: K,
    task: (signal: AbortSignal) => Promise<V>,
    callerSignal?: AbortSignal,
  ): Promise<V> {
    if (callerSignal?.aborted) {
      this.cancelledCount += 1;
      return Promise.reject(toAbortError(callerSignal));
    }

    let flight = this.flights.get(key);
    if (flight) {
      this.deduplicatedCount += 1;
    } else {
      this.startedCount += 1;
      const controller = new AbortController();
      const startedAt = performance.now();

      const sharedPromise = Promise.resolve()
        .then(() => task(controller.signal))
        .then(
          (value) => {
            const elapsed = Math.max(0, performance.now() - startedAt);
            this.succeededCount += 1;
            this.totalLatencyMs += elapsed;
            this.maxLatencyMs = Math.max(this.maxLatencyMs, elapsed);
            this.completedSamples += 1;
            return value;
          },
          (err) => {
            const elapsed = Math.max(0, performance.now() - startedAt);
            this.totalLatencyMs += elapsed;
            this.maxLatencyMs = Math.max(this.maxLatencyMs, elapsed);
            this.completedSamples += 1;
            if (isAbortLikeError(err, controller.signal)) {
              this.cancelledCount += 1;
            } else {
              this.failedCount += 1;
            }
            throw err;
          },
        )
        .finally(() => {
          if (this.flights.get(key)?.controller === controller) {
            this.flights.delete(key);
          }
        });

      // Avoid unhandled rejection if all callers detach before the underlying task rejects.
      sharedPromise.catch(() => undefined);

      flight = {
        controller,
        promise: sharedPromise,
        activeWaiters: 0,
      };
      this.flights.set(key, flight);
    }

    const activeFlight = flight;
    activeFlight.activeWaiters += 1;

    return new Promise<V>((resolve, reject) => {
      let settled = false;

      const onCallerAbort = () => {
        if (settled) return;
        settled = true;
        this.cancelledCount += 1;
        activeFlight.activeWaiters = Math.max(0, activeFlight.activeWaiters - 1);
        if (activeFlight.activeWaiters === 0) {
          if (this.flights.get(key) === activeFlight) {
            this.flights.delete(key);
          }
          activeFlight.controller.abort(callerSignal ? toAbortError(callerSignal) : undefined);
        }
        reject(callerSignal ? toAbortError(callerSignal) : new OperationCancelledError());
      };

      if (callerSignal) {
        callerSignal.addEventListener("abort", onCallerAbort, { once: true });
      }

      activeFlight.promise.then(
        (value) => {
          if (settled) return;
          settled = true;
          callerSignal?.removeEventListener("abort", onCallerAbort);
          activeFlight.activeWaiters = Math.max(0, activeFlight.activeWaiters - 1);
          resolve(value);
        },
        (err) => {
          if (settled) return;
          settled = true;
          callerSignal?.removeEventListener("abort", onCallerAbort);
          activeFlight.activeWaiters = Math.max(0, activeFlight.activeWaiters - 1);
          reject(err);
        },
      );
    });
  }

  public getMetrics(): OperationalTelemetrySnapshot {
    return {
      started: this.startedCount,
      deduplicated: this.deduplicatedCount,
      succeeded: this.succeededCount,
      failed: this.failedCount,
      cancelled: this.cancelledCount,
      active: this.flights.size,
      queued: 0,
      max_concurrency: Number.POSITIVE_INFINITY,
      total_latency_ms: Math.round(this.totalLatencyMs * 100) / 100,
      avg_latency_ms:
        this.completedSamples > 0
          ? Math.round((this.totalLatencyMs / this.completedSamples) * 100) / 100
          : 0,
      max_latency_ms: Math.round(this.maxLatencyMs * 100) / 100,
    };
  }
}

export interface BoundedExecutorOptions {
  maxConcurrency: number;
  deduplicateByKey?: boolean;
}

export interface ExecuteOptions {
  dedupKey?: string;
  signal?: AbortSignal;
}

interface QueueEntry {
  grant: () => void;
  cancel: () => void;
}

/**
 * Concurrency-bounded executor with optional in-flight deduplication, AbortSignal
 * support for both queued and active work, and secret-free operational telemetry.
 */
export class BoundedExecutor {
  public readonly maxConcurrency: number;
  private readonly deduplicator: InFlightDeduplicator<string, unknown> | null;
  private activeCount = 0;
  private readonly queue: QueueEntry[] = [];

  private startedCount = 0;
  private deduplicatedCount = 0;
  private succeededCount = 0;
  private failedCount = 0;
  private cancelledCount = 0;
  private totalLatencyMs = 0;
  private maxLatencyMs = 0;
  private completedSamples = 0;

  constructor(options: BoundedExecutorOptions) {
    if (!Number.isInteger(options.maxConcurrency) || options.maxConcurrency < 1) {
      throw new Error("BoundedExecutor requires maxConcurrency >= 1");
    }
    this.maxConcurrency = options.maxConcurrency;
    this.deduplicator = options.deduplicateByKey
      ? new InFlightDeduplicator<string, unknown>()
      : null;
  }

  private acquireSlot(signal?: AbortSignal): Promise<void> {
    if (signal?.aborted) {
      return Promise.reject(toAbortError(signal));
    }
    if (this.activeCount < this.maxConcurrency) {
      this.activeCount += 1;
      return Promise.resolve();
    }

    return new Promise<void>((resolve, reject) => {
      let settled = false;

      const onAbort = () => {
        if (settled) return;
        settled = true;
        const idx = this.queue.indexOf(entry);
        if (idx >= 0) {
          this.queue.splice(idx, 1);
        }
        reject(signal ? toAbortError(signal) : new OperationCancelledError());
      };

      const entry: QueueEntry = {
        grant: () => {
          if (settled) return;
          settled = true;
          signal?.removeEventListener("abort", onAbort);
          this.activeCount += 1;
          resolve();
        },
        cancel: onAbort,
      };

      this.queue.push(entry);
      if (signal) {
        signal.addEventListener("abort", onAbort, { once: true });
      }
    });
  }

  private releaseSlot(): void {
    this.activeCount = Math.max(0, this.activeCount - 1);
    while (this.activeCount < this.maxConcurrency && this.queue.length > 0) {
      const next = this.queue.shift();
      if (next) {
        next.grant();
        break;
      }
    }
  }

  private async runSlotBound<T>(
    task: (signal: AbortSignal) => Promise<T>,
    signal?: AbortSignal,
  ): Promise<T> {
    const startedAt = performance.now();
    try {
      await this.acquireSlot(signal);
    } catch (err) {
      this.cancelledCount += 1;
      throw err;
    }

    const controller = new AbortController();
    const forwardAbort = () => {
      controller.abort(signal ? toAbortError(signal) : undefined);
    };
    if (signal) {
      if (signal.aborted) {
        this.releaseSlot();
        this.cancelledCount += 1;
        throw toAbortError(signal);
      }
      signal.addEventListener("abort", forwardAbort, { once: true });
    }

    this.startedCount += 1;
    try {
      const result = await task(controller.signal);
      const elapsed = Math.max(0, performance.now() - startedAt);
      this.succeededCount += 1;
      this.totalLatencyMs += elapsed;
      this.maxLatencyMs = Math.max(this.maxLatencyMs, elapsed);
      this.completedSamples += 1;
      return result;
    } catch (err) {
      const elapsed = Math.max(0, performance.now() - startedAt);
      this.totalLatencyMs += elapsed;
      this.maxLatencyMs = Math.max(this.maxLatencyMs, elapsed);
      this.completedSamples += 1;
      if (isAbortLikeError(err, signal) || isAbortLikeError(err, controller.signal)) {
        this.cancelledCount += 1;
      } else {
        this.failedCount += 1;
      }
      throw err;
    } finally {
      signal?.removeEventListener("abort", forwardAbort);
      this.releaseSlot();
    }
  }

  public execute<T>(
    task: (signal: AbortSignal) => Promise<T>,
    options: ExecuteOptions = {},
  ): Promise<T> {
    if (options.dedupKey && this.deduplicator) {
      const wasInFlight = this.deduplicator.has(options.dedupKey);
      if (wasInFlight) {
        this.deduplicatedCount += 1;
      }
      return this.deduplicator.run(
        options.dedupKey,
        (sharedSignal) => this.runSlotBound(task, sharedSignal),
        options.signal,
      ) as Promise<T>;
    }
    return this.runSlotBound(task, options.signal);
  }

  public async map<T, R>(
    items: readonly T[],
    worker: (item: T, index: number, signal: AbortSignal) => Promise<R>,
    options: { signal?: AbortSignal; keyOf?: (item: T, index: number) => string } = {},
  ): Promise<R[]> {
    return Promise.all(
      items.map((item, idx) =>
        this.execute((sig) => worker(item, idx, sig), {
          signal: options.signal,
          dedupKey: options.keyOf ? options.keyOf(item, idx) : undefined,
        }),
      ),
    );
  }

  public getMetrics(): OperationalTelemetrySnapshot {
    return {
      started: this.startedCount,
      deduplicated: this.deduplicatedCount,
      succeeded: this.succeededCount,
      failed: this.failedCount,
      cancelled: this.cancelledCount,
      active: this.activeCount,
      queued: this.queue.length,
      max_concurrency: this.maxConcurrency,
      total_latency_ms: Math.round(this.totalLatencyMs * 100) / 100,
      avg_latency_ms:
        this.completedSamples > 0
          ? Math.round((this.totalLatencyMs / this.completedSamples) * 100) / 100
          : 0,
      max_latency_ms: Math.round(this.maxLatencyMs * 100) / 100,
    };
  }
}
