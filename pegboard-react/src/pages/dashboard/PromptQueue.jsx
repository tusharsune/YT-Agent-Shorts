import { useState } from "react";
import { Link } from "react-router-dom";
import PageHead from "../../components/PageHead.jsx";
import Status from "../../components/Status.jsx";
import ZipReceipt from "../../components/ZipReceipt.jsx";
import ExportPreview from "../../components/ExportPreview.jsx";
import { TypeIcon } from "../../lib/Icons.jsx";
import { usePeg } from "../../state/PegboardContext.jsx";
import { reduceMotion } from "../../lib/dates.js";
import { generatedFileName } from "../../lib/constants.js";

/* The visible rows are a snapshot of ids, taken when the filter or episode changes
   (and when the screen opens). Fulfilling a prompt does NOT re-run the filter, so a
   fulfilled row stays put and its peg can drop. */
function snapshotIds(prompts, filter, ep) {
  return prompts
    .filter(p => (ep === "all" || String(p.ep) === ep) && (filter === "all" || p.status === "pending"))
    .sort((a, b) => (a.status === b.status ? 0 : a.status === "pending" ? -1 : 1) || a.ep - b.ep || a.scene - b.scene)
    .map(p => p.id);
}

const pad = n => String(n).padStart(2, "0");

function exportText(ep, list) {
  const lines = ["Pegboard batch export", `Ep ${ep.id}: ${ep.title}`, `${list.length} pending prompts`, ""];
  list.forEach(p => lines.push(`Scene ${p.scene} (${p.type})`, p.text, ""));
  return lines.join("\n").trimEnd();
}

function QueueRow({ prompt: p, episode, pegDelay, onUpload }) {
  const [open, setOpen] = useState(false);
  const [copied, setCopied] = useState(false);
  const done = p.status === "fulfilled";
  const pegging = pegDelay !== undefined && !reduceMotion();

  const copy = () => {
    const finish = () => { setCopied(true); setTimeout(() => setCopied(false), 1500); };
    if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(p.text).then(finish, finish);
    else finish();
  };

  return (
    <li className={`qrow${done ? " is-done" : ""}${pegging ? " is-pegging" : ""}`}
        data-id={p.id}
        style={pegDelay !== undefined ? { "--d": `${pegDelay}ms` } : undefined}>
      <span className="hole" aria-hidden="true"></span>
      <div className="qmeta">
        <span className="qscene">{`Scene ${p.scene}`}</span>
        <span className="qtype"><TypeIcon type={p.type} />{p.type}</span>
        <span className="qep">{`Ep ${p.ep}, ${episode.title}`}</span>
      </div>
      <div className="qprompt">
        <p className={open ? "" : "clamp"} id={`pt-${p.id}`}>{p.text}</p>
        <button type="button" className="link-btn" aria-expanded={open} aria-controls={`pt-${p.id}`}
                onClick={() => setOpen(o => !o)}>
          {open ? "Show less" : "Show more"}
        </button>
      </div>
      <div className="qactions">
        <button type="button" className="btn btn-small" onClick={copy}>{copied ? "Copied" : "Copy prompt"}</button>
        {done ? (
          <span className="done-label">{`Fulfilled, ${p.file}`}</span>
        ) : (
          <label className="btn btn-primary btn-small">Upload file
            <input className="sr-only" type="file"
                   accept={p.type === "image" ? "image/*" : p.type === "video" ? "video/*" : "audio/*"}
                   onChange={e => { const f = e.target.files && e.target.files[0]; if (f) onUpload(p.id, f.name); }} />
          </label>
        )}
      </div>
    </li>
  );
}

export default function PromptQueue() {
  const { episodes, prompts, ui, patchUi, fulfil } = usePeg();
  const q = ui.queue;
  const [ids, setIds] = useState(() => snapshotIds(prompts, q.filter, q.ep));
  const [pegs, setPegs] = useState({});       // prompt id -> stagger delay (ms) for rows pegged on this view
  const [warn, setWarn] = useState(false);
  const [over, setOver] = useState(false);
  const [receipt, setReceipt] = useState(null);
  const [preview, setPreview] = useState(null);
  const [complete, setComplete] = useState([]); // episodes that just got their last prompt

  const epById = id => episodes.find(e => e.id === id);
  const say = (status, w) => { patchUi("queue", { status }); setWarn(!!w); };

  const pendingPrompts = prompts.filter(p => p.status === "pending");
  const waitingEps = new Set(pendingPrompts.map(p => p.ep)).size;
  const options = episodes.filter(e => prompts.some(p => p.ep === e.id));

  const resetNotes = () => { setReceipt(null); setPreview(null); setComplete([]); setWarn(false); };
  const setFilter = filter => { patchUi("queue", { filter, status: "" }); setIds(snapshotIds(prompts, filter, q.ep)); setPegs({}); resetNotes(); };
  const setEp = ep => { patchUi("queue", { ep, status: "" }); setIds(snapshotIds(prompts, q.filter, ep)); setPegs({}); resetNotes(); };

  // Episodes whose every remaining pending prompt is in this batch will move to Assembled.
  const noteCompleted = batchIds => {
    const batch = new Set(batchIds);
    const done = episodes.filter(e => {
      if (e.stage !== 4) return false;
      const pend = prompts.filter(p => p.ep === e.id && p.status === "pending");
      return pend.length > 0 && pend.every(p => batch.has(p.id));
    });
    if (done.length) setComplete(prev => [...prev, ...done.filter(d => !prev.some(x => x.id === d.id))]);
  };

  const uploadOne = (id, fileName) => {
    noteCompleted([id]);
    fulfil([{ id, file: fileName }]);
    setPegs(p => ({ ...p, [id]: 0 }));
  };

  const handleZip = file => {
    if (!file) return;
    const pend = ids.map(id => prompts.find(p => p.id === id)).filter(p => p.status === "pending");
    if (!pend.length) return say("Nothing pending to match.", true);
    noteCompleted(pend.map(p => p.id));
    fulfil(pend.map(p => ({ id: p.id, file: null })));
    setPegs(p => { const next = { ...p }; pend.forEach((x, i) => { next[x.id] = i * 80; }); return next; });
    setPreview(null);
    setReceipt({
      zip: file.name,
      matched: pend.map(p => ({ id: p.id, scene: p.scene, type: p.type, ep: p.ep, file: generatedFileName(p) })),
      // Mock: one extra file in the zip that carries no scene or type.
      unmatched: [{ name: `ep${pad(pend[0].ep)}_cover.png`, reason: "No scene or type in the filename" }]
    });
    say("");
  };

  const onExport = () => {
    if (q.ep === "all") return say("Choose an episode first. A batch export covers one episode.", true);
    const ep = epById(Number(q.ep));
    const list = prompts.filter(p => p.ep === ep.id && p.status === "pending").sort((a, b) => a.scene - b.scene);
    if (!list.length) { setPreview(null); return say(`Ep ${q.ep} has no pending prompts to export.`, true); }
    setReceipt(null);
    setPreview({ name: `ep${pad(ep.id)}_prompts.txt`, count: list.length, text: exportText(ep, list) });
    say("");
  };

  return (
    <>
      <PageHead title="Prompt queue" sub="Copy a prompt, generate it elsewhere, then upload the file back here." />
      <div className="toolbar">
        <div className="seg" role="group" aria-label="Show">
          <button type="button" aria-pressed={q.filter === "pending"} onClick={() => setFilter("pending")}>Pending</button>
          <button type="button" aria-pressed={q.filter === "all"} onClick={() => setFilter("all")}>All</button>
        </div>
        <label className="sr-only" htmlFor="q-ep">Episode</label>
        <select id="q-ep" value={q.ep} onChange={e => setEp(e.target.value)}>
          <option value="all">All episodes</option>
          {options.map(e => <option key={e.id} value={e.id}>{`Ep ${e.id}, ${e.title}`}</option>)}
        </select>
        <span className="grow" id="queue-summary">{pendingPrompts.length} waiting across {waitingEps} {waitingEps === 1 ? "episode" : "episodes"}</span>
        <button type="button" className="btn" onClick={onExport}>Batch export</button>
      </div>

      <label className={`drop${over ? " is-over" : ""}`} id="drop" htmlFor="zip"
             onDragEnter={e => { e.preventDefault(); setOver(true); }}
             onDragOver={e => { e.preventDefault(); setOver(true); }}
             onDragLeave={e => { e.preventDefault(); setOver(false); }}
             onDrop={e => { e.preventDefault(); setOver(false); if (e.dataTransfer && e.dataTransfer.files[0]) handleZip(e.dataTransfer.files[0]); }}>
        <div>
          <strong>Upload a zip of generated files</strong>
          <p>Files are matched to prompts by scene number and type, like ep01_s03_image.png.</p>
        </div>
        <span className="btn btn-primary">Choose zip</span>
        <input className="sr-only" type="file" id="zip" accept=".zip,application/zip"
               onChange={e => { handleZip(e.target.files[0]); e.target.value = ""; }} />
      </label>

      <Status id="queue-status" text={q.status} warn={warn} />

      <div className="queue-notes" aria-live="polite">
        {complete.map(e => (
          <div className="notice" key={e.id}>
            <span className="msg">{`Ep ${e.id} has everything it needs and moved to Assembled.`}</span>
            <Link className="link-btn" to="/calendar">Schedule it</Link>
            <button type="button" className="link-btn" onClick={() => setComplete(c => c.filter(x => x.id !== e.id))}>Dismiss</button>
          </div>
        ))}
        {receipt && <ZipReceipt receipt={receipt} onDismiss={() => setReceipt(null)} />}
        {preview && <ExportPreview preview={preview} onClose={() => setPreview(null)} />}
      </div>

      <ul className="qlist" id="qlist">
        {ids.length === 0 ? (
          <li className="calm">
            <div className="pegrow" aria-hidden="true">{Array.from({ length: 8 }, (_, i) => <i className="on" key={i}></i>)}</div>
            <p><strong>All caught up.</strong> Every prompt in this view is fulfilled.</p>
          </li>
        ) : ids.map(id => {
          const p = prompts.find(x => x.id === id);
          return <QueueRow key={id} prompt={p} episode={epById(p.ep)} pegDelay={pegs[id]} onUpload={uploadOne} />;
        })}
      </ul>
    </>
  );
}
