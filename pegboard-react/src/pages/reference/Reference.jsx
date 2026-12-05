import { useEffect, useRef, useState } from "react";
import referenceCss from "../../styles/reference.css?inline";

/* The original "interaction lab" reference page (preloader, cursor trail, scroll stack), ported unchanged. */

export default function Reference() {
  const trailRef = useRef(null);
  const [count, setCount] = useState(0);
  const [done, setDone] = useState(false);
  const rafRef = useRef(0);

  useEffect(() => { document.title = "Interaction Lab — three effects, rebuilt lean"; }, []);

  /* 1. Preloader (with replay) */
  function run() {
    setDone(false);
    const start = performance.now();
    const duration = 1200;
    const tick = now => {
      const t = Math.min(1, (now - start) / duration);
      const eased = 1 - Math.pow(1 - t, 3);
      setCount(Math.round(eased * 100));
      if (t < 1) rafRef.current = requestAnimationFrame(tick);
      else setDone(true);
    };
    rafRef.current = requestAnimationFrame(tick);
  }
  useEffect(() => {
    run();
    return () => cancelAnimationFrame(rafRef.current);
  }, []);

  /* 2. Cursor trail */
  useEffect(() => {
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    const canvas = trailRef.current, ctx = canvas.getContext("2d");
    let particles = [], raf = 0, alive = true, lastSpawn = 0;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);

    function resize() {
      canvas.width = window.innerWidth * dpr;
      canvas.height = window.innerHeight * dpr;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    }
    resize();
    window.addEventListener("resize", resize);

    const onMove = e => {
      const now = performance.now();
      if (now - lastSpawn < 16) return;
      lastSpawn = now;
      particles.push({ x: e.clientX, y: e.clientY, r: 6 + Math.random() * 4, life: 1 });
      if (particles.length > 60) particles.shift();
    };
    window.addEventListener("mousemove", onMove);

    function frame() {
      ctx.clearRect(0, 0, window.innerWidth, window.innerHeight);
      particles.forEach(p => {
        ctx.globalAlpha = p.life * 0.5;
        ctx.beginPath();
        ctx.arc(p.x, p.y, p.r * p.life, 0, Math.PI * 2);
        ctx.fillStyle = getComputedStyle(document.documentElement).getPropertyValue("--accent") || "#e8a33d";
        ctx.fill();
        p.life -= 0.035;
      });
      particles = particles.filter(p => p.life > 0);
      if (alive) raf = requestAnimationFrame(frame);
    }
    raf = requestAnimationFrame(frame);

    return () => {
      alive = false;
      cancelAnimationFrame(raf);
      window.removeEventListener("resize", resize);
      window.removeEventListener("mousemove", onMove);
    };
  }, []);

  /* 3. Scroll stack */
  useEffect(() => {
    const cards = Array.from(document.querySelectorAll(".stack-card"));
    if (!cards.length) return;
    const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    let raf = 0, alive = true;

    function update() {
      cards.forEach((card, i) => {
        const next = cards[i + 1];
        if (!next) return;
        const nextRect = next.getBoundingClientRect();
        const cardRect = card.getBoundingClientRect();
        const travel = cardRect.top - nextRect.top;
        const progress = Math.min(1, Math.max(0, travel / cardRect.height));
        if (reduce) { card.style.transform = ""; card.style.filter = ""; return; }
        card.style.transform = `scale(${1 - progress * 0.06})`;
        card.style.filter = `brightness(${1 - progress * 0.5})`;
      });
      if (alive) raf = requestAnimationFrame(update);
    }
    raf = requestAnimationFrame(update);
    return () => { alive = false; cancelAnimationFrame(raf); };
  }, []);

  return (
    <>
      <style>{referenceCss}</style>

      {/* ===== PRELOADER ===== */}
      <div id="preloader" className={done ? "done" : undefined} aria-hidden={done}>
        <div className="preloader-inner">
          <span className="preloader-count" id="preloaderCount">{count}</span>
          <span className="preloader-label">loading lab</span>
        </div>
      </div>

      {/* ===== CURSOR TRAIL CANVAS (site-wide, decorative, non-interactive) ===== */}
      <canvas id="trailCanvas" ref={trailRef} aria-hidden="true"></canvas>

      {/* ===== NAV ===== */}
      <header className="nav">
        <span className="nav-mark">LAB</span>
        <nav className="nav-links">
          <a href="#trail">cursor&nbsp;trail</a>
          <a href="#stack">scroll&nbsp;stack</a>
          <a href="#replay" id="replayBtn"
             onClick={e => { e.preventDefault(); cancelAnimationFrame(rafRef.current); run(); }}>replay preloader</a>
        </nav>
      </header>

      {/* ===== HERO ===== */}
      <section className="hero">
        <h1>Three effects from one<br />agency template, rebuilt lean.</h1>
        <p className="hero-sub">No framework, no template bloat — just the mechanics behind a preloader, a cursor trail, and a stacking project showcase, written so you can read every line.</p>
        <a className="hero-cue" href="#trail">scroll to see them run ↓</a>
      </section>

      {/* ===== 01 CURSOR TRAIL EXPLAINER ===== */}
      <section className="panel" id="trail">
        <span className="panel-index">01</span>
        <h2>Cursor trail</h2>
        <p>A fixed, full-screen canvas sits above the page with <code>pointer-events: none</code>. Every mouse move spawns a short-lived particle; each frame, every particle fades and is redrawn. Move your cursor anywhere on this page to see it.</p>
      </section>

      {/* ===== 02 SCROLL STACK ===== */}
      <section className="panel" id="stack-intro">
        <span className="panel-index">02</span>
        <h2>Scroll stack</h2>
        <p>Each card below is <code>position: sticky</code> at the same offset. As you scroll past one, the next card slides over it while the previous one scales down and dims — a lightweight read on the stack effect agency sites use for project showcases.</p>
      </section>

      <section className="stack" id="stack">
        <article className="stack-card" style={{ "--c": "#e8a33d" }}>
          <span className="stack-tag">01 / design</span>
          <h3>Editorial illustration set</h3>
          <p>Packaging, print, marketing collateral — one visual system across every touchpoint.</p>
        </article>
        <article className="stack-card" style={{ "--c": "#5fb3a3" }}>
          <span className="stack-tag">02 / build</span>
          <h3>Interactive product concept</h3>
          <p>UI/UX and front-end for a small team's flagship release.</p>
        </article>
        <article className="stack-card" style={{ "--c": "#c97de0" }}>
          <span className="stack-tag">03 / brand</span>
          <h3>Studio identity refresh</h3>
          <p>Logo, type system and a motion language the brand can reuse anywhere.</p>
        </article>
      </section>

      <footer className="footer">
        <p>Built as a reference, not a finished site — see <code>ANTIGRAVITY_PROMPT.md</code> for what's next.</p>
      </footer>
    </>
  );
}
