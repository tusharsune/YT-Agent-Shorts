import { Link } from "react-router-dom";
import PageHead from "../../components/PageHead.jsx";
import { usePeg } from "../../state/PegboardContext.jsx";
import { TODAY, fmtShort } from "../../lib/dates.js";

export default function PublishLog() {
  const { episodes } = usePeg();
  const live = episodes.filter(e => e.stage === 7).sort((a, b) => b.date.localeCompare(a.date));
  const next = episodes
    .filter(e => e.stage === 6 && e.date && e.date >= TODAY)
    .sort((a, b) => a.date.localeCompare(b.date))[0];

  return (
    <>
      <PageHead title="Publish log" sub="What has actually gone live." />
      <div className="tablewrap">
        <table>
          <thead>
            <tr><th scope="col">Date</th><th scope="col">Episode</th><th scope="col">Link</th></tr>
          </thead>
          <tbody>
            {live.map(e => (
              <tr key={e.id}>
                <td>{fmtShort(e.date)}</td>
                <td>{`Ep ${e.id}, ${e.title}`}</td>
                <td>
                  <a href="https://www.youtube.com/" target="_blank" rel="noopener">
                    Open on YouTube<span className="sr-only"> (placeholder link)</span>
                  </a>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        <p className="empty">Nothing else has gone live yet. The link above is a placeholder.</p>
        <p className="next-up">
          {next
            ? <span>Next up: <strong>{`Ep ${next.id}, ${next.title}`}</strong>{` on ${fmtShort(next.date)}.`}</span>
            : <span>Nothing is scheduled yet.</span>}
          <Link to="/calendar">Open the calendar</Link>
        </p>
      </div>
    </>
  );
}
