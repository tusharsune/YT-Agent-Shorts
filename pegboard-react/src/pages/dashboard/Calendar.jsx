import { useState } from "react";
import PageHead from "../../components/PageHead.jsx";
import Status from "../../components/Status.jsx";
import { usePeg } from "../../state/PegboardContext.jsx";
import { TODAY, parseDate, iso, fmtShort, fmtLong, reduceMotion } from "../../lib/dates.js";
import { settleDelays } from "../../lib/settle.js";

const DOWS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

export default function Calendar() {
  const { episodes, ui, patchUi, schedule } = usePeg();
  const c = ui.calendar;
  const [warn, setWarn] = useState(false);
  // Chips assigned during this visit that should settle in (id -> delay ms). Starts empty, so nothing animates on load.
  const [fresh, setFresh] = useState({});
  const say = (status, w) => { patchUi("calendar", { status }); setWarn(!!w); };

  const ready = episodes.filter(e => e.stage === 5 && !e.date);
  const first = new Date(c.year, c.month, 1);
  const label = first.toLocaleDateString("en-US", { month: "long", year: "numeric" });
  const start = new Date(c.year, c.month, 1 - first.getDay());

  const cells = [];
  for (let i = 0; i < 42; i++) {
    const dt = new Date(start.getFullYear(), start.getMonth(), start.getDate() + i);
    if (i >= 35 && dt.getMonth() !== c.month) break;
    const key = iso(dt);
    const here = episodes.filter(e => e.date === key);
    const past = key < TODAY;
    cells.push(
      <button type="button" key={key}
              className={`day${dt.getMonth() !== c.month ? " other" : ""}${key === TODAY ? " today" : ""}`}
              disabled={past}
              aria-label={`${fmtLong(key)}${here.length ? ", " + here.map(e => e.title).join(", ") : ""}`}
              onClick={() => onDay(key)}>
        <span className="dn">{dt.getDate()}</span>
        {here.map(e => (
          <span key={e.id}
                className={`chip${e.stage === 7 ? " live" : ""}${fresh[e.id] !== undefined ? " settle" : ""}`}
                style={fresh[e.id] !== undefined ? { "--d": `${fresh[e.id]}ms` } : undefined}>{e.title}</span>
        ))}
      </button>
    );
  }

  function onDay(date) {
    if (!c.picked) return say("Pick an episode on the right first.", true);
    if (episodes.some(ep => ep.date === date)) return say("That day already has an episode.", true);
    const ep = episodes.find(e => e.id === c.picked);
    schedule([{ id: ep.id, date }]);
    setFresh(settleDelays([ep.id], { reduce: reduceMotion() }));
    patchUi("calendar", { picked: null, status: `Ep ${ep.id} is set for ${fmtShort(date)}.` });
    setWarn(false);
  }

  function onScheduleAll() {
    const taken = new Set(episodes.map(e => e.date).filter(Boolean));
    let dt = parseDate(TODAY);
    const items = ready.map(ep => {
      do { dt = new Date(dt.getFullYear(), dt.getMonth(), dt.getDate() + 1); } while (taken.has(iso(dt)));
      taken.add(iso(dt));
      return { id: ep.id, date: iso(dt) };
    });
    schedule(items);
    setFresh(settleDelays(items.map(it => it.id), { reduce: reduceMotion() }));
    patchUi("calendar", {
      picked: null,
      status: `Scheduled ${ready.length} ${ready.length === 1 ? "episode" : "episodes"} on the next free days.`
    });
    setWarn(false);
  }

  const month = delta => {
    const d = new Date(c.year, c.month + delta, 1);
    setFresh({});
    patchUi("calendar", { year: d.getFullYear(), month: d.getMonth() });
  };

  return (
    <>
      <PageHead title="Calendar" sub="Choose a finished episode, then click a day to give it a publish date." />
      <div className="cal-wrap">
        <div>
          <div className="cal-nav">
            <button type="button" className="btn btn-small" aria-label="Previous month" onClick={() => month(-1)}>Prev</button>
            <h2 aria-live="polite">{label}</h2>
            <button type="button" className="btn btn-small" aria-label="Next month" onClick={() => month(1)}>Next</button>
          </div>
          <div className="cal-grid">
            {DOWS.map(d => <div className="cal-dow" key={d}>{d}</div>)}
            {cells}
          </div>
        </div>
        <aside className="ready" aria-label="Ready to schedule">
          <h2>Ready to schedule</h2>
          <p className="p">{ready.length ? "Pick one, then a day." : "Every finished episode has a date."}</p>
          {ready.map(e => (
            <button type="button" className="pick" key={e.id} aria-pressed={c.picked === e.id}
                    onClick={() => { setFresh({}); patchUi("calendar", { picked: c.picked === e.id ? null : e.id, status: "" }); }}>
              {e.title}
            </button>
          ))}
          <div className="foot">
            <button type="button" className="btn btn-primary" disabled={!ready.length} onClick={onScheduleAll}>Schedule all</button>
            <Status id="cal-status" text={c.status} warn={warn} />
          </div>
        </aside>
      </div>
    </>
  );
}
