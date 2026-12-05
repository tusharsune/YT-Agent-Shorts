import { useEffect, useRef } from "react";
import { NavLink, Link, Outlet, useLocation } from "react-router-dom";
import dashboardCss from "../styles/dashboard.css?inline";
import { ROUTES } from "../lib/constants.js";
import Icon from "../lib/Icons.jsx";
import { usePeg } from "../state/PegboardContext.jsx";

export default function DashboardLayout() {
  const { prompts } = usePeg();
  const { pathname } = useLocation();
  const viewRef = useRef(null);
  const pending = prompts.filter(p => p.status === "pending").length;

  // On every route change: set the title, focus the main area, scroll to top (as the static version did).
  useEffect(() => {
    const id = pathname.replace(/^\//, "") || "home";
    const route = ROUTES.find(r => r.id === id);
    if (route) document.title = `${route.label} - Pegboard`;
    viewRef.current && viewRef.current.focus({ preventScroll: true });
    window.scrollTo(0, 0);
  }, [pathname]);

  return (
    <>
      <style>{dashboardCss}</style>
      <a className="skip" href="#view">Skip to content</a>

      <div className="shell">
        <nav className="rail" aria-label="Main">
          <Link className="brand" to="/home" aria-label="Pegboard home">
            <svg className="brand-mark" viewBox="0 0 32 32" aria-hidden="true">
              <circle cx="9" cy="9" r="3.2" /><circle cx="23" cy="9" r="3.2" />
              <circle cx="9" cy="23" r="3.2" /><circle className="peg" cx="23" cy="23" r="3.2" />
            </svg>
            <span className="brand-name">Pegboard</span>
          </Link>
          <ul id="nav" className="nav">
            {ROUTES.map(r => (
              <li key={r.id}>
                <NavLink to={`/${r.id}`} data-route={r.id}>
                  <Icon name={r.icon} />
                  <span className="lbl">{r.label}</span>
                  {r.id === "queue" && <span className="count" id="nav-count" hidden={pending === 0}>{pending}</span>}
                </NavLink>
              </li>
            ))}
          </ul>
          <p className="rail-foot">Prototype. Nothing here is saved or sent.</p>
        </nav>

        <main id="view" className="view" tabIndex={-1} ref={viewRef}>
          <Outlet />
        </main>
      </div>
    </>
  );
}
