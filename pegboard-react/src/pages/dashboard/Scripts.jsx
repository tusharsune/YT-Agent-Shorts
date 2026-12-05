import { useState } from "react";
import PageHead from "../../components/PageHead.jsx";
import { usePeg } from "../../state/PegboardContext.jsx";
import { STAGES } from "../../lib/constants.js";

const band = s => (s >= 8 ? { name: "Strong", range: "8 or above" } : s >= 7 ? { name: "Solid", range: "7 to 7.9" } : { name: "Needs work", range: "below 7" });

export default function Scripts() {
  const { episodes, ui, patchUi } = usePeg();
  // The meter only animates after you pick a script in this visit, never when the screen opens.
  const [picked, setPicked] = useState(false);
  const sel = episodes.find(e => e.id === ui.scripts.sel);
  const s = sel.hook.score;
  const cls = s >= 8 ? "" : s >= 7 ? "mid" : "low";
  const b = band(s);

  return (
    <>
      <PageHead title="Scripts" sub="Pick an episode to read its script and hook score." />
      <div className="split">
        <ul className="script-list" aria-label="Episodes">
          {episodes.map(e => (
            <li key={e.id}>
              <button type="button" aria-current={e.id === sel.id}
                      onClick={() => { setPicked(true); patchUi("scripts", { sel: e.id }); }}>
                <span className="t">{e.title}</span>
                <span className="s">{`Ep ${e.id}, ${STAGES[e.stage].toLowerCase()}`}</span>
              </button>
            </li>
          ))}
        </ul>
        <article className="script-doc" id="script-doc">
          <h2>{sel.title}</h2>
          <p className="sub" style={{ color: "var(--ink-muted)" }}>{`Ep ${sel.id}, ${STAGES[sel.stage].toLowerCase()}`}</p>
          <div className="hook">
            <div className="score">{s.toFixed(1)}<small> / 10</small></div>
            <div>
              <div className={`meter ${cls}`} role="img" aria-label={`Hook strength ${s} out of 10, ${b.name}`}>
                <span key={sel.id} className={picked ? "grow" : undefined} style={{ width: `${s * 10}%` }}></span>
                <i className="tick" style={{ left: "70%" }}></i>
                <i className="tick" style={{ left: "80%" }}></i>
              </div>
              <p className="band"><strong>{b.name}</strong>{`${b.range}. Ticks mark 7 and 8.`}</p>
            </div>
            <p className="note">{sel.hook.note}</p>
          </div>
          {sel.script.map((sc, i) => (
            <div className="scene" key={i}>
              <span className="n">{`Scene ${i + 1}`}</span>
              <div>
                <p className="line">{sc.line}</p>
                <p className="dir">{`Visual: ${sc.visual} Voice: ${sc.voice}`}</p>
              </div>
            </div>
          ))}
        </article>
      </div>
    </>
  );
}
