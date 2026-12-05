import { STAGES } from "../lib/constants.js";

export default function StageStrip({ stage }) {
  return (
    <ol className="strip" aria-label={`Stage: ${STAGES[stage]}`}>
      {STAGES.map((s, i) => (
        <li key={s}
            className={i < stage || stage === 7 ? "done" : i === stage ? "current" : ""}
            aria-current={i === stage ? "step" : undefined}>
          <span className="peg-dot" aria-hidden="true"></span>
          <span className="stage">{s}</span>
        </li>
      ))}
    </ol>
  );
}
