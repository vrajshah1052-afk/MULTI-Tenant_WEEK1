function percentile(values: number[], p: number): number {
  if (values.length === 0) return 0;
  const sorted = values.slice().sort((a, b) => a - b);
  const idx = Math.min(
    sorted.length - 1,
    Math.max(0, Math.ceil((p / 100) * sorted.length) - 1)
  );
  return Math.round(sorted[idx] * 100) / 100;
}

class RollingWindow {
  private readonly samples: number[] = [];
  private readonly max: number;

  constructor(max = 500) {
    this.max = max;
  }

  push(val: number): void {
    if (!Number.isFinite(val) || val < 0) return;
    this.samples.push(val);
    if (this.samples.length > this.max) this.samples.shift();
  }

  summary() {
    return {
      count: this.samples.length,
      p50Ms: percentile(this.samples, 50),
      p95Ms: percentile(this.samples, 95),
      avgMs:
        this.samples.length === 0
          ? 0
          : Math.round(
              (this.samples.reduce((a, b) => a + b, 0) / this.samples.length) *
                100
            ) / 100,
    };
  }
}

export class EngineMetrics {
  public readonly eventToPending = new RollingWindow();
  public readonly pendingToRunning = new RollingWindow();
  public readonly totalRunDuration = new RollingWindow();
  public readonly discriminatorQueryMs = new RollingWindow();
  public readonly dedicatedQueryMs = new RollingWindow();

  public totalRunsStarted = 0;
  public totalRunsCompleted = 0;
  public totalRunsCompensated = 0;
  public totalRunsFailed = 0;
  public totalTriggerEvents = 0;
  public changeStreamEventsSeen = 0;
  public changeStreamReconnects = 0;

  snapshot() {
    return {
      counters: {
        totalRunsStarted: this.totalRunsStarted,
        totalRunsCompleted: this.totalRunsCompleted,
        totalRunsCompensated: this.totalRunsCompensated,
        totalRunsFailed: this.totalRunsFailed,
        totalTriggerEvents: this.totalTriggerEvents,
        changeStreamEventsSeen: this.changeStreamEventsSeen,
        changeStreamReconnects: this.changeStreamReconnects,
      },
      latency: {
        eventToPending: this.eventToPending.summary(),
        pendingToRunning: this.pendingToRunning.summary(),
        totalRunDuration: this.totalRunDuration.summary(),
        queryByMode: {
          discriminator: this.discriminatorQueryMs.summary(),
          dedicatedDb: this.dedicatedQueryMs.summary(),
        },
      },
    };
  }
}

export { percentile };
