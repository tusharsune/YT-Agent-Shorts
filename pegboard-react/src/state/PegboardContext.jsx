import { createContext, useContext, useReducer, useState, useCallback, useMemo } from "react";
import { createInitialData } from "../data/mock.js";
import { TODAY } from "../lib/dates.js";
import { generatedFileName } from "../lib/constants.js";

/* Mock data as React state. Nothing persists: a refresh resets everything. */

function reducer(state, action) {
  switch (action.type) {
    case "fulfil": {
      const byId = new Map(action.items.map(it => [it.id, it]));
      const prompts = state.prompts.map(p => {
        const it = byId.get(p.id);
        if (!it || p.status === "fulfilled") return p;
        return { ...p, status: "fulfilled", date: TODAY, file: it.file || generatedFileName(p) };
      });
      // When an episode's last prompt is fulfilled, it moves on to the next stage.
      const touched = new Set(state.prompts.filter(p => byId.has(p.id)).map(p => p.ep));
      const episodes = state.episodes.map(e =>
        touched.has(e.id) && e.stage === 4 && !prompts.some(p => p.ep === e.id && p.status === "pending")
          ? { ...e, stage: 5 } : e);
      return { ...state, prompts, episodes };
    }
    case "schedule": {
      const byId = new Map(action.items.map(it => [it.id, it.date]));
      return {
        ...state,
        episodes: state.episodes.map(e => (byId.has(e.id) ? { ...e, date: byId.get(e.id), stage: 6 } : e))
      };
    }
    default:
      return state;
  }
}

// View state that the static version kept at module level, so it survives route changes.
const initialUi = {
  queue: { filter: "pending", ep: "all", status: "" },
  library: { q: "", ep: "all", range: "all", sortKey: "date", sortDir: "desc" },
  scripts: { sel: 1 },
  calendar: { year: 2026, month: 10, picked: null, status: "" },
  settings: { notify: true }
};

const Ctx = createContext(null);
export const usePeg = () => useContext(Ctx);

export function PegboardProvider({ children }) {
  const [data, dispatch] = useReducer(reducer, undefined, createInitialData);
  const [ui, setUi] = useState(initialUi);

  const patchUi = useCallback((key, patch) =>
    setUi(u => ({ ...u, [key]: { ...u[key], ...patch } })), []);
  const fulfil = useCallback(items => dispatch({ type: "fulfil", items }), []);
  const schedule = useCallback(items => dispatch({ type: "schedule", items }), []);

  const value = useMemo(
    () => ({ episodes: data.episodes, prompts: data.prompts, ui, patchUi, fulfil, schedule }),
    [data, ui, patchUi, fulfil, schedule]);

  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}
