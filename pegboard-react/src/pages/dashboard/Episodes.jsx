import PageHead from "../../components/PageHead.jsx";
import StageStrip from "../../components/StageStrip.jsx";
import { usePeg } from "../../state/PegboardContext.jsx";
import { fmtShort } from "../../lib/dates.js";

export default function Episodes() {
  const { episodes, prompts } = usePeg();
  return (
    <>
      <PageHead title="Episodes" sub="Every Short, and how far along it is." />
      <div className="panel">
        {episodes.map(e => {
          const waiting = prompts.filter(p => p.ep === e.id && p.status === "pending").length;
          const meta = e.stage === 7 ? `Live since ${fmtShort(e.date)}`
            : e.stage === 6 ? `Scheduled for ${fmtShort(e.date)}`
            : waiting ? `${waiting} prompts waiting` : "Nothing waiting on you";
          return (
            <section className="episode" aria-label={`Episode ${e.id}`} key={e.id}>
              <div className="episode-top">
                <h2><span className="code">Ep {e.id}</span>{e.title}</h2>
                <span className="meta">{meta}</span>
              </div>
              <StageStrip stage={e.stage} />
            </section>
          );
        })}
      </div>
    </>
  );
}
