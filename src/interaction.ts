import type {TargetLanguage} from "./language";
import type {Picture} from "./reading";

export type Job = {kind: "text"; query?: string; context?: string} |
  {kind: "image"; picture: Picture};

export type Ticket = {
  id: number;
  entry: "selection" | "tools" | "input" | "capture";
  editor: boolean;
};

// 取词在后台完成，每次快捷键只接收一次最终结果。
export class Tickets {
  private latest = 0;

  accept({id}: Ticket) {
    if (id <= this.latest) return false;
    this.latest = id;
    return true;
  }

  hide(id: number) {
    this.latest = Math.max(this.latest, id);
  }
}

function sameRequest(a: Job, b: Job) {
  return a.kind === "text" ? b.kind === "text" && a.query === b.query && a.context === b.context :
    b.kind === "image" && a.picture === b.picture;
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
  if (job.kind === "image") return "重译图片";
  return job.context ? "重新查词" : "重新翻译";
}

export function needsSettings(message: string) {
  return /API Key|密钥|设置|DEEPSEEK_MODEL/.test(message);
}

export function waitLabel(job: Job) {
  return job.kind === "image" ? "识图翻译中" :
    job.context ? "正在查词" : "正在翻译";
}
