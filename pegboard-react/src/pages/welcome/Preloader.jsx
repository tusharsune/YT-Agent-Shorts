import { useEffect, useState } from "react";

const TOTAL = 24, MIN = 1800, CAP = 3000;
export const SEEN_KEY = "pegboard-welcome";

export const readSeen = () => { try { return !!sessionStorage.getItem(SEEN_KEY); } catch (e) { return false; } };
export const markSeen = () => { try { sessionStorage.setItem(SEEN_KEY, "1"); } catch (e) { /* storage unavailable */ } };

/* A board filling with pegs as the count climbs. Runs once per session. */
export default function Preloader({ onLive }) {
  const [seen] = useState(readSeen);
  const [pct, setPct] = useState(0);
  const [out, setOut] = useState(false);
  const [hidden, setHidden] = useState(seen);

  useEffect(() => {
    if (seen) { onLive(); return; }

    const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    let raf = 0, finished = false, skipped = false, fontsReady = false, alive = true;
    const timers = [];
    const later = (fn, ms) => timers.push(setTimeout(fn, ms));

    if (document.fonts && document.fonts.ready) document.fonts.ready.then(() => { fontsReady = true; });
    else fontsReady = true;

    function finish() {
      if (finished) return;
      finished = true;
      document.removeEventListener("keydown", onKey);
      setOut(true);
      later(onLive, reduce ? 0 : 260);
      later(() => { if (alive) { setHidden(true); markSeen(); } }, reduce ? 0 : 700);
    }

    function onKey(e) { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); skipped = true; } }
    document.addEventListener("keydown", onKey);

    if (reduce) {
      setPct(100);
      later(finish, 300);
    } else {
      const start = performance.now();
      const tick = now => {
        const t = skipped ? 1 : Math.min(1, (now - start) / MIN);
        let p = Math.round((1 - Math.pow(1 - t, 3)) * 100);
        // Hold at 99 until the heading font is ready, but never longer than CAP.
        if (p >= 100 && !fontsReady && !skipped && now - start < CAP) p = 99;
        setPct(p);
        if (p >= 100) later(finish, 160);
        else raf = requestAnimationFrame(tick);
      };
      raf = requestAnimationFrame(tick);
    }

    return () => {
      alive = false;
      cancelAnimationFrame(raf);
      timers.forEach(clearTimeout);
      document.removeEventListener("keydown", onKey);
    };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const shown = Math.floor(pct / 100 * TOTAL);

  return (
    <div id="preloader" role="status" aria-label="Loading Pegboard" className={out ? "out" : undefined} hidden={hidden}>
      <div className="pl-board">
        <div className="pl-grid" id="plGrid" aria-hidden="true">
          {Array.from({ length: TOTAL }, (_, i) => (
            <span key={i} className={`pl-hole${i === TOTAL - 1 ? " last" : ""}${i < shown ? " on" : ""}`}></span>
          ))}
        </div>
      </div>
      <div className="pl-count" aria-hidden="true"><span id="plNum">{pct}</span><span className="pl-pct">%</span></div>
      <p className="pl-label">Setting up the board</p>
      <p className="pl-skip">Press Enter to skip</p>
    </div>
  );
}
