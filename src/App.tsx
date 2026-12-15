import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { getCurrentWindow } from "@tauri-apps/api/window";
import ExplanationResultContent from "./components/ExplanationResultContent";
import Capture from "./components/Capture";
import DragHandle from "./components/DragHandle";
import Icon from "./components/Icon";
import Tooltip from "./components/Tooltip";
import { Copy } from "./components/ReadingTools";
import { mapExplanationCard, preferredAnchoredWidth, readingCandidate, type ExplanationResult } from "./explanationViewModel";
import type { ExplanationCard } from "./types/explanation";
import { useMotion, useTheme } from "./theme";
import { useAppIcon } from "./appIcon";
import { languages, readTargetLanguage, useTargetLanguage, type ResolvedLanguage } from "./language";
import { useOverlay } from "./useOverlay";
import { reduceMotion, snapshotWaiting } from "./cardMotion";
import { directCaptureEnabled, saveDirectCapture, shouldTranslateCapture, fromFile, fromScreen, imageSentence, readPaste, type Area, type ImageMode,
  type Picture, type Reading } from "./reading";
import { Requests, Tickets, needsSettings, retryLabel, waitLabel, type Job, type Ticket } from "./interaction";

type Answer = { stage: "result"; result: ExplanationResult; imageMode?: ImageMode; expanded: boolean; openBlocks?: number[]; scroll?: number };
type Activity = { stage: "loading"; job: Job; origin?: Answer } |
  { stage: "error"; job?: Job; origin?: Answer; message: string; recovered?: string };
type View = Answer | { stage: "tools" | "capture" | "input" | "probing" } |
  { stage: "photo"; picture: Picture } | Activity;

function Waiting({ job, cancel }: {job: Job; cancel: () => void}) {
  const [seconds, setSeconds] = useState(0);
  useEffect(() => {
    const started = performance.now();
    const timer = setInterval(() => setSeconds(Math.floor((performance.now() - started) / 1000)), 1000);
    return () => clearInterval(timer);
  }, []);
  const term = job.kind === "text" && job.context ? job.query : undefined;
  return <div className="waiting">
    <i className="fold" />
    <span role="status">{waitLabel(job)}</span>
    {seconds >= 3 && <small aria-hidden="true">· {seconds}s</small>}
    {term && <em>{term}</em>}
    <button aria-label="取消请求" data-hint="取消 · Esc" aria-keyshortcuts="Escape" className="tool" onClick={cancel}><Icon name="close" size={14}/></button>
  </div>;
}

function widthOf(view: View | null) {
  switch (view?.stage) {
    case "result": return preferredAnchoredWidth(view.result);
    case "photo": return 408;
    case "probing": return 176;
    case "loading": return view.job.kind === "image" ? 192 : 176;
    case "tools": return 304;
    default: return 368;
  }
}

export default function Translation() {
  useAppIcon();
  const [theme] = useTheme();
  const [language] = useTargetLanguage();
  const [motionReduced] = useMotion();
  const [view, setView] = useState<View | null>(null);
  const [parent, setParent] = useState<Answer>();
  const [draft,setDraft] = useState("");
  const [pinned,setPinned] = useState(false);
  const [fixed,setFixed] = useState(false);
  const [editor,setEditor] = useState(false);
  const [saved,setSaved] = useState(false);
  const [direct, setDirect] = useState(directCaptureEnabled);
  const [notice,setNotice] = useState("");
  const [drag,setDrag] = useState(false);
  const [moveRevision, setMoveRevision] = useState(0);
  const pinning = useRef(false);
  const closing = useRef(false);
  const current = useRef(0);
  const [tickets] = useState(() => new Tickets());
  const [requests] = useState(() => new Requests());
  const lookupSource = useRef<Answer | undefined>(undefined);
  const [pinPending, setPinPending] = useState(false);
  const card = useRef<HTMLElement>(null);
  const capsule = useRef<ReturnType<typeof snapshotWaiting>>(undefined);

  // 提前加载标题和音标字体，避免第一次显示后再次换行、变高。
  useEffect(() => {
    const style = getComputedStyle(document.documentElement);
    const families = theme === "linear" ? ["--display", "--mono"] : ["--display", "--sans"];
    for (const family of new Set(families.map(name => style.getPropertyValue(name)))) {
      void document.fonts.load("16px " + family).catch(() => {});
    }
  }, [theme]);

  const clear = useCallback(() => {
    requests.next();
    lookupSource.current = undefined;
    capsule.current = undefined;
    tickets.hide(current.current);
    current.current = 0;
    closing.current = false;
    setView(null); setDraft(""); setParent(undefined); setNotice(""); setDrag(false);
    setMoveRevision(0);
  }, [requests,tickets]);

  const cancel = useCallback(() => {
    const id = current.current;
    const revision = requests.next();
    if (id) void invoke("cancel_request", {id, revision}).catch(() => {});
    return revision;
  }, [requests]);

  const close = useCallback(() => {
    if (pinning.current || closing.current || !current.current) return;
    closing.current = true;
    const id = current.current;
    const n = cancel();
    const hide = () => {
      if (current.current !== id || !requests.current(n)) return;
      if (pinned) void invoke("close_pinned_card").catch(e => {
        closing.current = false;
        if (card.current) card.current.inert = false;
        setNotice(String(e));
      });
      else { clear(); void invoke("hide_overlay",{id}).catch(() => {}); }
    };
    if (!card.current || reduceMotion()) hide();
    else {
      card.current.inert = true;
      const fade = card.current.animate([{opacity:1},{opacity:0,transform:"translateY(4px)"}],
        {duration:120});
      fade.onfinish = fade.oncancel = hide;
    }
  }, [cancel,clear,pinned,requests]);

  const run = useCallback(async (job: Job, origin?: Answer) => {
    const id = current.current;
    if (!id || closing.current || pinning.current) return;
    // A pinned card can outlive several settings changes. Read once per explicit action.
    const targetLanguage = readTargetLanguage();
    const n = requests.start(job, revision => {
      void invoke("cancel_request", {id, revision}).catch(() => {});
      setView({stage:"error", job, origin:lookupSource.current, message:"等待超时，已停止本次请求。"});
    }, targetLanguage);
    if (!n) return;
    lookupSource.current = origin;
    setNotice("");
    setView({stage:"loading",job,origin});
    try {
      let answer: Answer;
      if (job.kind === "image") {
        const raw = await invoke<Reading>("read_image",{id,revision:n,image:job.picture.data,mode:job.mode,targetLanguage});
        if (!requests.current(n)) return;
        if (raw.issue) {
          setView({stage:"error",job,message:raw.issue,recovered:raw.sourceText});
          return;
        }
        answer = {stage:"result",expanded:false,result:imageSentence(raw),
          imageMode: job.mode};
      } else {
        const result = await invoke<{card: ExplanationCard; targetLanguage: ResolvedLanguage}>(
          "translate_selection", {id, revision:n, query:job.query, context:job.context, targetLanguage});
        answer = {stage:"result",expanded:false,result:{
          ...mapExplanationCard(result.card), targetLanguage: result.targetLanguage,
          reverse: targetLanguage === "auto" && result.targetLanguage === "en",
        }};
      }
      if (requests.current(n)) {
        const source = lookupSource.current;
        if (source) {
          const scroll = card.current?.querySelector(".result-body")?.scrollTop ?? 0;
          setParent(previous => previous ?? {...source,scroll});
          lookupSource.current = undefined;
        }
        if (job.kind === "text" && !source) capsule.current = snapshotWaiting(card.current);
        setView({...answer,scroll:0});
      }
    } catch (e) {
      if (!requests.current(n)) return;
      setView({stage:"error",job,origin:lookupSource.current,message:String(e)==="selection_cancelled" ? "请求已取消。" : String(e)});
    } finally { requests.finish(n); }
  }, [requests]);

  const grab = useCallback(async (desktop?:Area, points?:number[], sendDirectly = false) => {
    const n = requests.next();
    setMoveRevision(0);
    setNotice("");
    setSaved(!desktop);
    try {
      const buffer = await invoke<ArrayBuffer>("grab_region",{id:current.current,desktop,points});
      if (!requests.current(n)) return;
      const picture = fromScreen(buffer);
      if (shouldTranslateCapture(desktop, sendDirectly)) {
        void run({kind:"image", mode:"translate", picture});
      } else {
        setDirect(directCaptureEnabled());
        setView({stage:"photo", picture});
      }
    } catch(e) {
      if (requests.current(n)) setView({stage:"error",message:String(e)});
    }
  }, [requests,run]);

  useEffect(() => {
    if (pinned) return;
    let active = true;
    async function consume() {
      const ticket = await invoke<Ticket | null>("take_selection");
      if (!active || !ticket || !tickets.accept(ticket)) return;
      if (current.current !== ticket.id) clear();
      current.current = ticket.id;
      setFixed(ticket.fixed); setEditor(ticket.editor); setSaved(false);
      if (ticket.entry === "selection") void run({kind:"text"});
      else if (ticket.entry === "fixed") void grab();
      else setView({stage:ticket.entry});
    }
    const overlay = getCurrentWindow();
    const handlers = Promise.all([
      overlay.listen("readray://selection", () => void consume().catch(() => {})),
      overlay.listen<number>("readray://hidden", ({payload}) => {
        tickets.hide(payload);
        if (current.current === payload) clear();
      }),
    ]);
    void handlers.then(consume).catch(() => {});
    return () => { active=false; void handlers.then(list => list.forEach(off => off())); };
  }, [clear,pinned,run,grab,tickets]);

  function back() {
    if (pinning.current || closing.current) return;
    const pending = view?.stage === "loading" || view?.stage === "error" ? view : undefined;
    if (!parent && !pending?.origin && !(pending && (pending.job?.kind === "image" || draft))) {
      close();
      return;
    }
    cancel();
    setNotice("");
    if (pending?.origin) setView(pending.origin);
    else if (parent) {setView(parent); setParent(undefined);}
    else if (pending?.job?.kind === "image") setView({stage:"photo",picture:pending.job.picture});
    else setView({stage:"input"});
  }

  useEffect(() => {
    const escape = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !e.isComposing) back();
    };
    window.addEventListener("keydown", escape);
    return () => window.removeEventListener("keydown", escape);
  });

  async function stagePaste(read: () => Promise<string | Picture>) {
    if (closing.current) return;
    const n = requests.next();
    // The clipboard listener survives photo-to-photo replacements. Keep the
    // actual current preview, never a picture captured by an earlier render.
    const fallback = () => setView(currentView => currentView?.stage === "photo" ? currentView : {stage:"input"});
    setNotice("");
    const timer = setTimeout(() => {
      if (!requests.current(n)) return;
      requests.next();
      fallback();
      setNotice("读取超时，请直接输入或按 Ctrl + V 粘贴。");
    }, 6000);
    try {
      const value = await read();
      if (!requests.current(n)) return;
      if (typeof value === "string") {
        if (!value.trim()) throw "没有可粘贴的文字。";
        setDraft(old => old + value);
        setView({stage:"input"});
      } else setView({stage:"photo",picture:value});
    } catch (e) {
      if (requests.current(n)) {fallback(); setNotice(String(e));}
    } finally { clearTimeout(timer); }
  }

  const canPaste = view?.stage === "tools" || view?.stage === "input" || view?.stage === "photo";
  useEffect(() => {
    function paste(e: ClipboardEvent) {
      if (!canPaste || !e.clipboardData) return;
      const file = e.clipboardData.files[0];
      if (file) { e.preventDefault(); void stagePaste(() => fromFile(file)); }
      else if (view?.stage !== "input" || !(e.target instanceof HTMLTextAreaElement)) {
        e.preventDefault();
        const text = e.clipboardData.getData("text/plain");
        void stagePaste(async () => text);
      }
    }
    function prevent(e: DragEvent) {e.preventDefault();}
    window.addEventListener("paste",paste);
    window.addEventListener("dragover",prevent);
    window.addEventListener("drop",prevent);
    return () => {
      window.removeEventListener("paste",paste);
      window.removeEventListener("dragover",prevent);
      window.removeEventListener("drop",prevent);
    };
  }, [canPaste,view?.stage]);

  async function remember() {
    const id = current.current;
    try {
      await invoke("remember_region",{id,enabled:!saved});
      if (current.current === id) {setFixed(!saved); setSaved(!saved);}
    } catch(e) { if (current.current === id) setNotice(String(e)); }
  }

  async function pin() {
    if (pinning.current || closing.current) return;
    if (pinned) { close(); return; }
    const owner = current.current;
    pinning.current = true;
    setPinPending(true);
    setNotice("");
    try {
      await invoke("promote_overlay_to_pinned_card", { id:owner });
      if (current.current === owner) setPinned(true);
    } catch (e) { if (current.current === owner) setNotice(String(e)); }
    finally { pinning.current = false; setPinPending(false); }
  }

  const id = current.current;
  const activity = view?.stage === "loading" || view?.stage === "error" ? view : undefined;
  const result = view?.stage === "result" ? view : activity?.origin;
  const display = result ?? view;
  const reading = useOverlay(card,id,widthOf(display),view?.stage === "loading" && !result && view.job.kind === "text" && !draft,
    moveRevision, display, theme + notice + String(editor && !draft) + (result && activity?.stage || ""), close,
    capsule, motionReduced, !!result?.imageMode && readingCandidate(result.result, result.expanded, result.imageMode === "extract"));

  // Restore the exact place in the source, including the long-reader layout.
  useLayoutEffect(() => {
    if (!result) return;
    const body = card.current?.querySelector(".result-body");
    if (body && result.scroll !== undefined) body.scrollTop = result.scroll;
  }, [result, reading]);

  if (!view) return null;
  if (view.stage === "capture") return <Capture key={id} id={id} finish={grab} cancel={close}
    fail={message => setView({stage:"error",message})} />;
  const shoot = () => {
    requests.next();
    setMoveRevision(0);
    setNotice(""); setView({stage:"capture"});
  };
  const edit = () => {requests.next(); setNotice(""); setView({stage:"input"});};
  const pinLabel = pinPending ? "正在固定" : pinned ? "关闭固定卡片" : "固定卡片";
  const updateResult = (next: Answer) => {
    const answer = {...next,scroll:undefined};
    if (activity) lookupSource.current = answer;
    setView(activity ? {...activity, origin:answer} : answer);
  };
  const retry = (job: Job) => <button className="primary" data-hint={job.kind === "image" ? "将此图片重新发送给 DeepSeek" : undefined}
    aria-description={job.kind === "image" ? "将此图片重新发送给 DeepSeek" : undefined}
    onClick={() => void run(job,activity?.origin)}><Icon name="retry" />{retryLabel(job)}</button>;
  const title = (label: string) => <header className="compose-title">
    <i className="fold"/>{label}
    <button className="tool" onClick={close} aria-label="关闭" data-hint="关闭"><Icon name="close"/></button>
  </header>;
  return <>
    <article key={id} className="card" data-stage={display?.stage} data-drag={drag} ref={card} aria-live="polite"
      onDragOver={e => { if (canPaste && e.dataTransfer.types.includes("Files")) {e.preventDefault(); setDrag(true);} }}
      onDragLeave={e => { if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDrag(false); }}
      onDrop={e => {
        e.preventDefault(); setDrag(false);
        const file = e.dataTransfer.files[0];
        if (canPaste && file) void stagePaste(() => fromFile(file));
      }}>
      <DragHandle id={id} onMoved={() => setMoveRevision(value => value + 1)} />
      {notice && <p className="error" role="alert">{notice}</p>}
      {view.stage === "tools" && <div className="launcher">
        <i className="fold"/>
        <button className="tool" onClick={shoot}><Icon name="scan"/>截图</button>
        <button className="tool" onClick={edit}><Icon name="edit"/>输入</button>
        <button className="tool" onClick={() => void stagePaste(readPaste)}><Icon name="paste"/>粘贴</button>
        {fixed && <button className="tool" data-hint="重新截取固定区域" aria-label="重新截取固定区域" onClick={() => void grab()}><Icon name="retry"/></button>}
      </div>}
      {view.stage === "input" && <>
        {title(language === "auto" ? "多语种翻译" : "译为" + languages[language])}
        {editor && !draft && <button className="tool editor" onClick={() => void stagePaste(() => invoke<string>("read_editor",{id}))}>
          <Icon name="lines"/>读取原输入框 · 仅预览
        </button>}
        <textarea autoFocus value={draft} placeholder="输入文字，或粘贴、拖入图片" spellCheck={false} autoComplete="off"
          onChange={e => {requests.next(); setDraft(e.target.value); setEditor(false); setNotice("");}}
          onKeyDown={e => {
            if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
              e.preventDefault();
              if (draft.trim()) void run({kind:"text",query:draft});
            }
          }}/>
        <div className="actions">
          <button className="tool" onClick={shoot}><Icon name="scan"/>截图</button>
          <button className="tool" onClick={() => void stagePaste(readPaste)}><Icon name="paste"/>粘贴</button>
          <button className="primary" disabled={!draft.trim()} onClick={() => void run({kind:"text",query:draft})}>翻译 ↵</button>
        </div>
      </>}
      {view.stage === "photo" && <>
        {title(view.picture.shot ? "框选预览" : "图片预览")}
        <img className="photo" src={view.picture.data} width={view.picture.width} height={view.picture.height}
          alt="待发送的图片" />
        <div className="photo-options">
          <small>{view.picture.width} × {view.picture.height}</small>
          {view.picture.shot && <button className="tool" aria-pressed={saved} onClick={remember}>
            <Icon name={saved ? "check" : "scan"} size={14}/>{saved ? "已记住区域" : "记住区域"}</button>}
          <button className="tool" onClick={view.picture.shot ? shoot : edit}>{view.picture.shot ? "重选" : "返回输入"}</button>
        </div>
        <p className="disclosure"><Icon name="shield" size={15}/>选择以下操作会将这张图片发送给 DeepSeek。</p>
        {view.picture.shot && <label className="direct-option">
          <input type="checkbox" checked={direct} onChange={e => {
            try { saveDirectCapture(e.target.checked); setDirect(e.target.checked); }
            catch { setNotice("无法保存截图偏好。"); }
          }}/>
          下次框选直接发送给 DeepSeek 翻译
        </label>}
        <div className="actions">
          {(["extract","translate"] as const).map(mode =>
            <button key={mode} className={mode === "translate" ? "primary" : ""}
              onClick={() => void run({kind:"image",mode,picture:view.picture})}>
              {mode === "extract" ? "只取字" : language === "auto" ? "翻译" : "译为" + languages[language]}
            </button>)}
        </div>
      </>}
      {result && (
        <ExplanationResultContent result={result.result} highlightText={result.result.sourceText}
          pin={<button className="pin" onClick={pin} aria-label={pinLabel} data-hint={pinLabel}
            disabled={pinPending} aria-busy={pinPending} aria-pressed={pinned || pinPending}>
            <Icon name="pin" size={18} />
          </button>}
          openBlocks={result.openBlocks} toggleBlock={index => {
            const open = result.openBlocks ?? [];
            updateResult({...result, openBlocks: open.includes(index) ? open.filter(i => i !== index) : [...open,index]});
          }}
          reading={reading} expanded={result.expanded} toggle={() => updateResult({...result,expanded:!result.expanded})}
          activity={activity && <div className="lookup-progress">
            {activity.stage === "loading" ? <Waiting key={activity.job.kind === "text" ? activity.job.query : ""} job={activity.job} cancel={back}/> : <>
              <span role="alert">{activity.message}</span>
              <div className="actions">
                <button className="quiet" onClick={back}>返回阅读</button>
                {needsSettings(activity.message) && <button onClick={() => void invoke("open_settings")}>设置</button>}
                {activity.job && retry(activity.job)}
              </div>
            </>}
          </div>}
          imageMode={result.imageMode} back={parent ? back : undefined} lookup={(query,context) => {
            void run({kind:"text",query,context},result);
          }}/>
      )}
      {view.stage === "probing" && <div className="waiting" role="status"><i className="fold" />正在读取选区</div>}
      {!result && view.stage === "loading" && <Waiting job={view.job} cancel={back}/>}
      {!result && view.stage === "error" && <>
        <p className="failure" role="alert"><Icon name="alert" size={18} />{view.message}</p>
        {view.recovered && <section className="recovered">
          <h2>识别原文<Copy text={view.recovered} label="复制原文" /></h2>
          <p tabIndex={0}>{view.recovered}</p>
        </section>}
        <div className="actions">
          {view.job?.kind === "image" ? <>
            <button className="quiet" onClick={back}>返回预览</button>
            {view.job.picture.shot && <button onClick={shoot}>重新框选</button>}
          </> : draft ? <button className="quiet" onClick={back}>返回编辑</button> :
            <button className="quiet" onClick={shoot}>重新截图</button>}
          {needsSettings(view.message) && <button onClick={() => { if (!pinned) close(); void invoke("open_settings"); }}>打开设置</button>}
          {view.job && retry(view.job)}
        </div>
      </>}
    </article>
    <Tooltip key={id + ":" + view.stage} />
  </>;
}
