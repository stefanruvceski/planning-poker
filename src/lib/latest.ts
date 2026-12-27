import { sleep } from "./ticker";

/**
 * Delivers only the newest value, one request at a time, and keeps trying until
 * it lands. Clicking 3d and then 5d can never end up stored as 3d because the
 * first request was the slower one, and a vote made in a tunnel goes out when
 * the signal is back.
 */
export class LatestWriter<T> {
  private next: { value: T } | null = null;
  private running = false;

  constructor(
    private send: (value: T) => Promise<void>,
    private onChange: () => void = () => {},
    private wait: (ms: number) => Promise<void> = sleep
  ) {}

  /** The value still on its way, if any. */
  get pending(): { value: T } | null {
    return this.next;
  }

  push(value: T): void {
    this.next = { value };
    if (!this.running) void this.run();
  }

  /** Forget whatever has not been delivered yet. */
  cancel(): void {
    this.next = null;
  }

  private async run(): Promise<void> {
    this.running = true;
    let failures = 0;
    while (this.next) {
      const current = this.next;
      try {
        await this.send(current.value);
        failures = 0;
        if (this.next === current) this.next = null;
      } catch {
        await this.wait(Math.min(500 * 2 ** failures++, 5000));
      }
      this.onChange();
    }
    this.running = false;
  }
}
