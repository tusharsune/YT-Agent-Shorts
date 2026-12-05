import { Fragment, useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import welcomeCss from "../../styles/welcome.css?inline";
import Preloader, { readSeen, markSeen } from "./Preloader.jsx";

/* Welcome page. Heavy motion lives here and only here. */

const HEADLINE = ["Every", "prompt", "has", "a", "place."];

export default function Welcome() {
  const navigate = useNavigate();
  const canvasRef = useRef(null);
  const rigRef = useRef(null);
  const enterRef = useRef(null);
  const apiRef = useRef({ flatten() {} });
  const leavingRef = useRef(false);
  const timersRef = useRef([]);

  const [flat, setFlat] = useState(false);
  const [hand, setHand] = useState(null);   // { cols, rows, delays }
  const [fill, setFill] = useState(false);

  // State classes on <html>, set before paint (the inline script in index.html does the same on first load).
  useLayoutEffect(() => {
    const root = document.documentElement;
    const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    root.classList.toggle("seen", readSeen());
    root.classList.toggle("motion", !reduce);
    root.classList.remove("live");
    return () => root.classList.remove("seen", "motion", "live");
  }, []);

  useEffect(() => { document.title = "Pegboard"; }, []);

  const goLive = useCallback(() => document.documentElement.classList.add("live"), []);

  /* Tilt (perspective rotation that follows the mouse) and the hole field (cursor-reactive pegboard holes). */
  useEffect(() => {
    const root = document.documentElement;
    const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const finePointer = window.matchMedia("(hover: hover) and (pointer: fine)").matches;
    const rig = rigRef.current, canvas = canvasRef.current, ctx = canvas.getContext("2d");
    let tiltRaf = 0, fieldRaf = 0, alive = true;

    // ----- tilt -----
    const tilt = { tx: 0, ty: 0, rx: 0, ry: 0, running: false, on: finePointer && !reduce };
    function tiltLoop() {
      tilt.rx += (tilt.tx - tilt.rx) * 0.08;
      tilt.ry += (tilt.ty - tilt.ry) * 0.08;
      rig.style.transform = `rotateX(${tilt.rx.toFixed(3)}deg) rotateY(${tilt.ry.toFixed(3)}deg)`;
      if (alive && (Math.abs(tilt.tx - tilt.rx) > 0.01 || Math.abs(tilt.ty - tilt.ry) > 0.01)) tiltRaf = requestAnimationFrame(tiltLoop);
      else tilt.running = false;
    }
    function kickTilt() { if (!tilt.running) { tilt.running = true; tiltRaf = requestAnimationFrame(tiltLoop); } }

    // ----- hole field -----
    const GAP = 36, R = 140;
    const cs = getComputedStyle(root);
    const col = { pine: cs.getPropertyValue("--pine").trim(), coral: cs.getPropertyValue("--coral").trim(), teal: cs.getPropertyValue("--teal").trim() };
    const fieldLive = finePointer && !reduce;
    let cols = 0, rows = 0, vals = new Float32Array(0), dpr = 1, running = false;
    const m = { x: -1e4, y: -1e4 };

    function draw() {
      ctx.clearRect(0, 0, canvas.width / dpr, canvas.height / dpr);
      let any = false;
      for (let j = 0; j < rows; j++) {
        for (let i = 0; i < cols; i++) {
          const k = j * cols + i, cx = i * GAP + GAP / 2, cy = j * GAP + GAP / 2;
          const d = Math.hypot(cx - m.x, cy - m.y);
          const target = d < R ? Math.pow(1 - d / R, 2) : 0;
          let v = vals[k];
          v += (target - v) * (target > v ? 0.25 : 0.07);
          if (v < 0.004) v = 0; else any = true;
          vals[k] = v;

          ctx.globalAlpha = 0.12;
          ctx.strokeStyle = col.pine;
          ctx.lineWidth = 1.5;
          ctx.beginPath(); ctx.arc(cx, cy, 3.2, 0, 6.2832); ctx.stroke();
          if (v > 0.02) {
            ctx.globalAlpha = 0.25 + 0.4 * v;
            ctx.fillStyle = (i * 7 + j * 3) % 5 < 3 ? col.coral : col.teal;
            ctx.beginPath(); ctx.arc(cx, cy, 3 + 7 * v, 0, 6.2832); ctx.fill();
          }
        }
      }
      return any;
    }
    function loop() {
      const any = draw();
      if (alive && (any || m.x > -1e3)) fieldRaf = requestAnimationFrame(loop); else running = false;
    }
    function kickField() { if (!running) { running = true; fieldRaf = requestAnimationFrame(loop); } }
    function resize() {
      dpr = Math.min(window.devicePixelRatio || 1, 2);
      canvas.width = innerWidth * dpr; canvas.height = innerHeight * dpr;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      cols = Math.ceil(innerWidth / GAP); rows = Math.ceil(innerHeight / GAP);
      vals = new Float32Array(cols * rows);
      draw();
    }

    const onMove = e => {
      if (e.pointerType !== "mouse") return;
      if (fieldLive) { m.x = e.clientX; m.y = e.clientY; kickField(); }
      if (tilt.on) {
        tilt.ty = (e.clientX / innerWidth - 0.5) * 2 * 8;   // rotateY, up to 8 degrees
        tilt.tx = -(e.clientY / innerHeight - 0.5) * 2 * 8; // rotateX
        kickTilt();
      }
    };
    const onLeave = () => {
      m.x = m.y = -1e4; kickField();
      tilt.tx = tilt.ty = 0; kickTilt();
    };

    window.addEventListener("resize", resize);
    document.addEventListener("pointermove", onMove);
    root.addEventListener("pointerleave", onLeave);
    resize();

    apiRef.current = { flatten() { tilt.on = false; tilt.tx = tilt.ty = 0; kickTilt(); } };

    return () => {
      alive = false;
      cancelAnimationFrame(tiltRaf);
      cancelAnimationFrame(fieldRaf);
      window.removeEventListener("resize", resize);
      document.removeEventListener("pointermove", onMove);
      root.removeEventListener("pointerleave", onLeave);
    };
  }, []);

  useEffect(() => () => timersRef.current.forEach(clearTimeout), []);

  /* Hand-off: pegs ripple out from the button, then the dashboard opens. */
  function onEnter(e) {
    if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    if (reduce || leavingRef.current) { if (leavingRef.current) e.preventDefault(); return; } // plain navigation
    e.preventDefault();
    leavingRef.current = true;
    markSeen();

    apiRef.current.flatten();   // flatten the tilt first
    setFlat(true);

    const SIZE = 64;
    const cols = Math.ceil(innerWidth / SIZE) + 1, rows = Math.ceil(innerHeight / SIZE) + 1;
    const offX = (innerWidth - cols * SIZE) / 2, offY = (innerHeight - rows * SIZE) / 2;
    const r = enterRef.current.getBoundingClientRect();
    const ox = r.left + r.width / 2, oy = r.top + r.height / 2;
    const maxD = Math.hypot(Math.max(ox, innerWidth - ox), Math.max(oy, innerHeight - oy));
    const delays = [];
    for (let j = 0; j < rows; j++) {
      for (let i = 0; i < cols; i++) {
        const cx = offX + i * SIZE + SIZE / 2, cy = offY + j * SIZE + SIZE / 2;
        delays.push(Math.round(Math.hypot(cx - ox, cy - oy) / maxD * 520));
      }
    }
    setHand({ cols, rows, delays, size: SIZE });
    timersRef.current.push(setTimeout(() => setFill(true), 880));
    timersRef.current.push(setTimeout(() => navigate("/home"), 1020));
  }

  return (
    <>
      <style>{welcomeCss}</style>

      <Preloader onLive={goLive} />

      <canvas id="holes" ref={canvasRef} aria-hidden="true"></canvas>

      <div className="page">
        <header className="top">
          <Link className="brand" to="/home" aria-label="Pegboard">
            <svg viewBox="0 0 32 32" aria-hidden="true">
              <circle cx="9" cy="9" r="3.2" /><circle cx="23" cy="9" r="3.2" />
              <circle cx="9" cy="23" r="3.2" /><circle className="peg" cx="23" cy="23" r="3.2" />
            </svg>
            <span>Pegboard</span>
          </Link>
        </header>

        <main className="hero">
          <div className="copy">
            <h1 aria-label="Every prompt has a place.">
              {HEADLINE.map((w, i) => (
                <Fragment key={w}>
                  <span className="w" aria-hidden="true"><span style={{ "--i": i }}>{w}</span></span>{" "}
                </Fragment>
              ))}
            </h1>
            <p className="lede">Pegboard keeps track of every image, clip and voice line a Short needs. Generate them wherever you like, then file each one where it belongs.</p>
            <div className="cta-row">
              <Link className="cta" id="enter" to="/home" ref={enterRef} onClick={onEnter}>Enter Pegboard</Link>
              <p className="cta-note">Opens the dashboard. Nothing is saved in this prototype.</p>
            </div>
          </div>

          <div className={`stage${flat ? " flat" : ""}`} aria-hidden="true">
            <div className="rig" id="rig" ref={rigRef}>
              <div className="surf s-queue" style={{ "--z": "0px", "--i": 0 }}>
                <div className="s-head"><strong>Prompt queue</strong><span>7 waiting</span></div>
                <ul className="s-rows">
                  <li className="r pending"><i className="h"></i><b>Scene 2</b><span>video</span><em>Slow push-in on the cube as the top layer turns on its own</em></li>
                  <li className="r pending"><i className="h"></i><b>Scene 3</b><span>image</span><em>Three faces partly aligned, saturated but natural</em></li>
                  <li className="r done"><i className="h on"></i><b>Scene 1</b><span>voice</span><em>Calm, close-mic, slightly amused</em></li>
                </ul>
              </div>
              <div className="surf s-strip" style={{ "--z": "50px", "--i": 1 }}>
                <div className="s-head"><strong>Ep 3, Why the last layer feels like magic</strong></div>
                <ol className="mini">
                  <li className="d"></li><li className="d"></li><li className="d"></li><li className="d"></li><li className="d"></li>
                  <li className="c"></li><li></li><li></li>
                </ol>
                <p className="mini-label">Assembled, ready to schedule</p>
              </div>
              <div className="surf s-cal" style={{ "--z": "100px", "--i": 2 }}>
                <span className="k">Next publish</span>
                <span className="big">Nov 27</span>
                <span className="chip">Rain on the window at 3am</span>
              </div>
            </div>
          </div>
        </main>
      </div>

      <div id="handoff" className={`handoff${hand ? " on" : ""}${fill ? " fill" : ""}`} aria-hidden="true"
           style={hand ? { gridTemplateColumns: `repeat(${hand.cols}, ${hand.size}px)`, gridTemplateRows: `repeat(${hand.rows}, ${hand.size}px)` } : undefined}>
        {hand && hand.delays.map((d, i) => <span className="hp" key={i} style={{ "--d": `${d}ms` }}></span>)}
      </div>
    </>
  );
}
