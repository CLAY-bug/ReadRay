import type {TargetLanguage} from "./language";
import type {ImageMode, Picture} from "./reading";

export type Job = {kind: "text"; query?: string; context?: string} |
  {kind: "image"; picture: Picture; mode: ImageMode};

export type Ticket = {
  id: number;
  entry: "probing" | "selection" | "tools" | "input" | "capture" | "fixed";
  fixed: boolean;
  editor: boolean;
};

// A slow UIA read can issue two tickets with the same id. Only the transition
// from passive feedback to a usable selection or the launcher is valid.
export class Tickets {
  private latest = 0;
  private probe?: number;

  accept({id, entry}: Ticket) {
    if (id < this.latest || (id === this.latest &&
        (this.probe !== id || (entry !== "selection" && entry !== "tools")))) return false;
    this.latest = id;
    this.probe = entry === "probing" ? id : undefined;
    return true;
  }

  hide(id: number) {
    this.latest = Math.max(this.latest, id);
    if (this.probe === id) this.probe = undefined;
  }
}

function sameRequest(a: Job, b: Job) {
  return a.kind === "text" ? b.kind === "text" && a.query === b.query && a.context === b.context :
    b.kind === "image" && a.picture === b.picture && a.mode === b.mode;
}

// Revision numbers also travel to Rust. Cancellation advances the revision
// before sending the IPC message, so a late success or failure cannot win.
export class Requests {
  private revision = 0;
  private job?: Job;
  private language?: TargetLanguage;
  private timer?: ReturnType<typeof setTimeout>;

  current(n: number) { return this.revision === n; }

  next() {
    this.finish(this.revision);
    return ++this.revision;
  }

  start(job: Job, timeout: (cancelRevision: number) => void, language: TargetLanguage = "auto") {
    if (this.job && this.language === language && sameRequest(this.job, job)) return;
    const n = this.next();
    this.job = job;
    this.language = language;
    // Allow the native 10 s / 35 s network limits to report a specific error first.
    this.timer = setTimeout(() => {
      if (this.current(n)) timeout(this.next());
    }, job.kind === "image" ? 38_000 : 13_000);
    return n;
  }

  finish(n: number) {
    if (!this.current(n)) return;
    clearTimeout(this.timer);
    this.timer = undefined;
    this.job = undefined;
  }
}

export function retryLabel(job: Job) {
  if (job.kind === "image") return job.mode === "extract" ? "重新取字" : "重译图片";
  return job.context ? "重新查词" : "重新翻译";
}

export function needsSettings(message: string) {
  return /API Key|密钥|设置|DEEPSEEK_MODEL/.test(message);
}

export function waitLabel(job: Job) {
  return job.kind === "image" ? (job.mode === "extract" ? "正在取字" : "识图翻译中") :
    job.context ? "正在查词" : "正在翻译";
}
