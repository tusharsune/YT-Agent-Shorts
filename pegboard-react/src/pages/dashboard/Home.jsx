import { Link } from "react-router-dom";
import PageHead from "../../components/PageHead.jsx";
import { usePeg } from "../../state/PegboardContext.jsx";
import { TODAY, fmtShort } from "../../lib/dates.js";

export default function Home() {
  const { episodes, prompts } = usePeg();
  const pending = prompts.filter(p => p.status === "pending").length;
  const inProgress = episodes.filter(e => e.stage < 7).length;
  const upcoming = episodes
    .filter(e => e.date && e.date >= TODAY && e.stage === 6)
    .sort((a, b) => a.date.localeCompare(b.date))[0];

  return (
    <>
      <PageHead title="Where things stand" sub="A quick look. Nothing here needs you urgently." />
      <div className="figures">
        <div className="figure pending">
          <div className="num">{pending}</div>
          <p className="what">Prompts waiting</p>
          <p className="note">Ready to copy into Gemini, AI Studio or Flow.</p>
        </div>
        <div className="figure progress">
          <div className="num">{inProgress}</div>
          <p className="what">Episodes in progress</p>
          <p className="note">{episodes.length - inProgress} already live.</p>
        </div>
        <div className="figure next">
          <div className="num">{upcoming ? fmtShort(upcoming.date) : "None"}</div>
          <p className="what">Next publish</p>
          <p className="note">{upcoming ? upcoming.title : "Nothing is scheduled yet."}</p>
        </div>
      </div>
      <div className="home-line">
        <Link className="btn btn-primary" to="/queue">Open prompt queue</Link>
        <Link className="btn" to="/calendar">See the calendar</Link>
      </div>
    </>
  );
}
