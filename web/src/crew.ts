/**
 * A few workers that start when there is work and end when there is none. Ending one is the only sure way to get its memory
 * back: the browser holds on to a worker's downloads for as long as the worker runs. It also stops whatever it was reading.
 */
export class Crew<Ask extends { id: number }, Answer extends { id: number }> {
  private team: { w: Worker; open: Map<number, (a: Answer) => void> }[] = [];
  private calls = 0;
  private rest = 0;
  constructor(private readonly make: () => Worker, private readonly size: number) {}
  ask(q: Omit<Ask, "id">): Promise<Answer> {
    clearTimeout(this.rest);
    if (!this.team.length) this.team = Array.from({ length: this.size }, () => {
      const w = this.make(), open = new Map<number, (a: Answer) => void>();
      w.onmessage = ({ data }: MessageEvent<Answer>) => {
        open.get(data.id)?.(data);
        open.delete(data.id);
        clearTimeout(this.rest);
        if (this.team.every((m) => !m.open.size)) this.rest = window.setTimeout(() => this.end(), 3000);
      };
      return { w, open };
    });
    const m = this.team.reduce((a, b) => (b.open.size < a.open.size ? b : a)), id = ++this.calls;
    return new Promise((ok) => (m.open.set(id, ok), m.w.postMessage({ ...q, id })));
  }
  /** Ends them all. What was asked and not answered never will be. */
  end() {
    clearTimeout(this.rest);
    for (const { w } of this.team.splice(0)) w.terminate();
  }
}
