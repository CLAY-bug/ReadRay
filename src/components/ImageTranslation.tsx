import { useId } from "react";
import type { ImageBlock } from "../reading";
import type { ResolvedLanguage } from "../language";
import Icon from "./Icon";
import "./imageTranslation.css";

type Props = {
  blocks: ImageBlock[];
  language?: ResolvedLanguage;
  open: number[];
  toggle: (index: number) => void;
};

function Table({ rows, header }: Extract<ImageBlock, {type:"table"}>) {
  return <div className="image-table" tabIndex={0} role="region" aria-label="翻译表格">
    <table>
      {header && <thead><tr>{rows[0].map((cell,i) => <th key={i} scope="col">{cell}</th>)}</tr></thead>}
      <tbody>{rows.slice(header ? 1 : 0).map((row, i) =>
        <tr key={i}>{row.map((cell, j) => <td key={j}>{cell}</td>)}</tr>
      )}</tbody>
    </table>
  </div>;
}

// Preserve the actual arrow directions and labels. No inferred edges between loose nodes.
function Diagram({ lines }: {lines: string[]}) {
  return <ul className="image-diagram">
    {lines.map((line, i) => <li key={i} className={/[→←↔]/.test(line) ? "edge" : "node"}>
      {line.split(/([→←↔])/).map((part, n) => n % 2 ? <span key={n}>{part}</span> : part)}
    </li>)}
  </ul>;
}

// Give the reader a small, literal preview. Never infer a relationship or
// repeat a long caption next to its disclosure.
export function previewLabels(lines: string[]) {
  const labels = new Set<string>();
  for (const line of lines) {
    const item = line.split(/[→←↔]/, 1)[0].trim();
    if (item && [...item].length <= 24) labels.add(item);
    if (labels.size === 3) break;
  }
  return [...labels].join(" · ");
}

export default function ImageTranslation({ blocks, language, open, toggle }: Props) {
  const id = useId();
  function reveal(index: number, button: HTMLButtonElement) {
    // A disclosure can move the card into the full-width reader. Find the new
    // section after that transition instead of relying on a detached button.
    const card = button.closest(".explanation");
    const hadFocus = document.activeElement === button;
    toggle(index);
    requestAnimationFrame(() => {
      if (!card?.isConnected) return;
      const section = card.querySelector<HTMLElement>('[data-block="' + index + '"]');
      const viewport = section?.closest(".result-body");
      if (!section || !viewport) return;
      if (hadFocus && !button.isConnected) section.querySelector("button")?.focus({preventScroll:true});
      const bounds = viewport.getBoundingClientRect();
      const rect = section.getBoundingClientRect();
      // Show as much of the revealed text as fits, keeping its toggle reachable.
      const start = rect.top - bounds.top;
      const end = rect.bottom - bounds.bottom;
      if (start < 0) viewport.scrollTop += start;
      else if (end > 0) viewport.scrollTop += Math.min(start, end);
    });
  }
  return <article className="image-translation" aria-label="译文" lang={language}>
    {blocks.map((block, index) => {
      switch (block.type) {
        case "meta": return <div key={index} className="image-meta">{block.text}</div>;
        case "title": return <h2 key={index}>{block.text}</h2>;
        case "heading": return <h3 key={index}>{block.text}</h3>;
        case "paragraph": return <p key={index}>{block.text}</p>;
        case "table": return <Table key={index} {...block} />;
      }
      const lines = block.text.split(/\r?\n/).map(part => part.trim()).filter(Boolean);
      if (block.type === "menu" || block.type === "list") {
        return <ul key={index} className={"image-" + block.type}>
          {lines.map((line, i) => <li key={i} className={/^(?:[-•·▪]|\d+[.、)])/.test(line) ? "marked" : undefined}>
            {line}
          </li>)}
        </ul>;
      }
      if (block.type === "diagram") return <Diagram key={index} lines={lines} />;
      const figure = block.type === "figure";
      const expanded = open.includes(index);
      const region = id + "-" + index;
      const hint = !expanded && previewLabels(lines);
      return <section className="image-more" data-block={index} key={index}>
        <button type="button" aria-controls={region} aria-expanded={expanded} onClick={e => reveal(index, e.currentTarget)}>
          <Icon name={figure ? "diagram" : "lines"} size={15} />
          {figure ? "示意图文字" : "附加信息"}
          {hint && <span className="image-hint">{hint}</span>}
          <small>{lines.length} 项</small>
          <Icon name="down" size={14} />
        </button>
        <div id={region} hidden={!expanded}>
          {expanded && (figure ? <Diagram lines={lines}/> : <p>{block.text}</p>)}
        </div>
      </section>;
    })}
  </article>;
}
