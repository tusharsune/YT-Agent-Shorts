import PageHead from "../../components/PageHead.jsx";
import { TypeIcon } from "../../lib/Icons.jsx";
import { usePeg } from "../../state/PegboardContext.jsx";
import { TODAY, parseDate, fmtShort } from "../../lib/dates.js";

const COLUMNS = [
  { key: "type", label: "Type", width: "110px" },
  { key: "file", label: "File", width: "auto" },
  { key: "episode", label: "Episode", width: "34%" },
  { key: "date", label: "Date", width: "110px", cls: "col-when" }
];

const COMPARE = {
  type: (a, b) => a.type.localeCompare(b.type),
  file: (a, b) => a.file.localeCompare(b.file),
  episode: (a, b) => a.ep - b.ep || a.scene - b.scene,
  date: (a, b) => a.date.localeCompare(b.date)
};

export default function Library() {
  const { episodes, prompts, ui, patchUi } = usePeg();
  const l = ui.library;
  const epById = id => episodes.find(e => e.id === id);
  const eps = episodes.filter(e => prompts.some(p => p.ep === e.id && p.status === "fulfilled"));

  const q = l.q.trim().toLowerCase();
  const days = l.range === "all" ? null : Number(l.range);
  const dir = l.sortDir === "asc" ? 1 : -1;
  const items = prompts.filter(p => {
    if (p.status !== "fulfilled") return false;
    if (l.ep !== "all" && String(p.ep) !== l.ep) return false;
    if (days !== null && (parseDate(TODAY) - parseDate(p.date)) / 86400000 > days) return false;
    return !q || p.file.toLowerCase().includes(q) || p.text.toLowerCase().includes(q);
  }).sort((a, b) => dir * COMPARE[l.sortKey](a, b) || a.id - b.id);

  const sortBy = key => {
    if (l.sortKey === key) patchUi("library", { sortDir: l.sortDir === "asc" ? "desc" : "asc" });
    else patchUi("library", { sortKey: key, sortDir: key === "date" ? "desc" : "asc" });
  };

  const filtered = l.ep !== "all" || l.range !== "all";
  const clearSearch = () => patchUi("library", { q: "" });
  const clearAll = () => patchUi("library", { q: "", ep: "all", range: "all" });

  return (
    <>
      <PageHead title="Library" sub="Everything you have generated and filed, newest first." />
      <div className="filters">
        <div className="field grow">
          <label htmlFor="lib-q">Search files</label>
          <input type="search" id="lib-q" placeholder="Filename or prompt text" value={l.q}
                 onChange={e => patchUi("library", { q: e.target.value })} />
        </div>
        <div className="field">
          <label htmlFor="lib-ep">Episode</label>
          <select id="lib-ep" value={l.ep} onChange={e => patchUi("library", { ep: e.target.value })}>
            <option value="all">All episodes</option>
            {eps.map(e => <option key={e.id} value={e.id}>{`Ep ${e.id}, ${e.title}`}</option>)}
          </select>
        </div>
        <div className="field">
          <label htmlFor="lib-range">Date</label>
          <select id="lib-range" value={l.range} onChange={e => patchUi("library", { range: e.target.value })}>
            <option value="all">Any time</option>
            <option value="7">Last 7 days</option>
            <option value="30">Last 30 days</option>
          </select>
        </div>
      </div>
      <div id="lib-out">
        {!items.length ? (
          <div className="libwrap">
            <div className="calm">
              <div className="pegrow" aria-hidden="true">{Array.from({ length: 8 }, (_, i) => <i key={i}></i>)}</div>
              <p>
                {l.q.trim()
                  ? <>No files match <strong>{`"${l.q.trim()}"`}</strong>{filtered ? " with these filters." : "."}</>
                  : "No files match these filters."}
              </p>
              <div className="acts">
                {l.q.trim() && <button type="button" className="btn btn-small" onClick={clearSearch}>Clear search</button>}
                {filtered && <button type="button" className="btn btn-small" onClick={clearAll}>Clear filters</button>}
              </div>
            </div>
          </div>
        ) : (
          <>
            <p className="lib-count">{items.length} {items.length === 1 ? "file" : "files"}</p>
            <div className="libwrap">
              <table className="libtable">
                <colgroup>{COLUMNS.map(c => <col key={c.key} style={c.width === "auto" ? undefined : { width: c.width }} />)}</colgroup>
                <thead>
                  <tr>
                    {COLUMNS.map(c => (
                      <th key={c.key} scope="col" className={c.cls}
                          aria-sort={l.sortKey === c.key ? (l.sortDir === "asc" ? "ascending" : "descending") : undefined}>
                        <button type="button" className="sort" onClick={() => sortBy(c.key)}>
                          {c.label}<span className="caret" aria-hidden="true"></span>
                        </button>
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {items.map(p => (
                    <tr key={p.id}>
                      <td><TypeIcon type={p.type} />{p.type}</td>
                      <td className="file">{p.file}</td>
                      <td>{`Ep ${p.ep}, ${epById(p.ep).title}`}</td>
                      <td className="when">{fmtShort(p.date)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </>
        )}
      </div>
    </>
  );
}
