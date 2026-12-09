import { useEffect, useMemo, useState } from "react";
import { useAction, useFeltKit, useMutation, useQueryState } from "@feltdb/feltkit/react";
import { api } from "../feltkit/_generated/api";
import { applySuggestion } from "../shared/engine/text";
import type { RewriteGoal, Suggestion } from "../shared/engine/types";
import { Settings } from "./Settings";
import { PageAccess } from "./PageAccess";

/** Checks run when typing pauses: a check is a query, and every keystroke would be one. */
function useDebounced<T>(value: T, ms: number): T {
  const [v, setV] = useState(value);
  useEffect(() => {
    const t = setTimeout(() => setV(value), ms);
    return () => clearTimeout(t);
  }, [value, ms]);
  return v;
}

const RULE_GOALS: Array<[RewriteGoal, string]> = [
  ["fix-grammar", "Fix grammar"],
  ["concise", "Make concise"],
];
const MODEL_GOALS: Array<[RewriteGoal, string]> = [
  ["improve-clarity", "Improve clarity"],
  ["professional", "More professional"],
  ["friendly", "Friendlier"],
  ["confident", "More confident"],
  ["preserve-voice", "Polish, keep my voice"],
];

interface Proposal {
  original: string;
  rewritten: string;
  warnings: string[];
  origin: "deterministic" | "ai";
  source: string;
}

export function Writer({ onError }: { onError: (e: unknown) => void }) {
  const client = useFeltKit();
  const [text, setText] = useState("");
  const [ignored, setIgnored] = useState<Set<string>>(new Set());
  const [proposal, setProposal] = useState<Proposal | null>(null);
  const [tab, setTab] = useState<"write" | "settings">("write");
  const checked = useDebounced(text, 350);
  const result = useQueryState(api.writing.check, checked.trim() ? { text: checked } : "skip");
  const tone = useQueryState(api.writing.analyze, checked.trim() ? { text: checked } : "skip");
  const addWord = useMutation(api.profile.addWord);
  const model = useAction(api.writing.rewriteWithModel);

  // Suggestions for an older text are hidden rather than applied to the wrong place.
  const current = checked === text;
  const suggestions = useMemo(() => (result.data?.suggestions ?? []).filter((s) => !ignored.has(s.id)) as Suggestion[], [result.data, ignored]);

  const apply = (s: Suggestion, replacement: string) => {
    try {
      setText(applySuggestion(text, s, replacement).text);
    } catch (e) {
      onError(e);
    }
  };

  const ruleRewrite = async (goal: RewriteGoal) => {
    try {
      const r = await client.query(api.writing.rewrite, { text, goal, scope: "selection" });
      setProposal({ original: r.original, rewritten: r.rewritten, warnings: r.meaning.warnings, origin: "deterministic", source: "rules" });
    } catch (e) {
      onError(e);
    }
  };

  const modelRewrite = async (goal: RewriteGoal) => {
    try {
      const r = await model.run({ text, goal, scope: "selection" });
      setProposal({ original: r.original, rewritten: r.rewritten, warnings: r.meaning.warnings, origin: "ai", source: [r.provenance.provider, r.provenance.model].filter(Boolean).join(" / ") || "model" });
    } catch (e) {
      onError(e);
    }
  };

  return (
    <main className="writer">
      <nav className="tabs">
        <button className={tab === "write" ? "" : "ghost"} onClick={() => setTab("write")}>Write</button>
        <button className={tab === "settings" ? "" : "ghost"} onClick={() => setTab("settings")}>Settings</button>
      </nav>
      <PageAccess onError={onError} />
      {tab === "settings" ? (
        <Settings onError={onError} />
      ) : (
        <div className="writer-grid">
          <section className="card">
            <textarea
              className="editor"
              value={text}
              onChange={(e) => setText(e.target.value)}
              placeholder="Write or paste text here. It is checked by rules on the server you run, and never stored."
              spellCheck={false}
              aria-label="Your text"
            />
            <div className="row">
              {RULE_GOALS.map(([g, label]) => (
                <button key={g} className="secondary" disabled={!text.trim()} onClick={() => void ruleRewrite(g)}>{label}</button>
              ))}
              {MODEL_GOALS.map(([g, label]) => (
                <button key={g} className="secondary" disabled={!text.trim() || model.running} onClick={() => void modelRewrite(g)} title="Uses the model an admin configured, only if you turned AI on in Settings">
                  {label} ✦
                </button>
              ))}
              {model.running && <button className="ghost" onClick={() => model.cancel()}>Stop</button>}
            </div>
            {model.running && <pre className="stream" aria-live="polite">{model.text || "Waiting for the model…"}</pre>}
            {proposal && (
              <div className="proposal" role="region" aria-label="Proposed rewrite">
                <div className="muted small">Proposal from {proposal.origin === "ai" ? `a model (${proposal.source})` : "rules"}. Nothing changes until you accept it.</div>
                {proposal.warnings.map((w) => <div key={w} className="warning">⚠ {w}</div>)}
                <p className="rewritten">{proposal.rewritten}</p>
                <div className="row">
                  <button disabled={proposal.original !== text} onClick={() => (setText(proposal.rewritten), setProposal(null))} title={proposal.original !== text ? "The text changed since this was proposed" : ""}>Accept</button>
                  <button className="ghost" onClick={() => setProposal(null)}>Discard</button>
                </div>
              </div>
            )}
          </section>
          <aside className="card">
            <h2>
              Suggestions {result.data && current ? <span className="muted">({suggestions.length})</span> : null}
            </h2>
            {!text.trim() && <p className="muted">Nothing to check yet.</p>}
            {text.trim() && !current && <p className="muted">Checking…</p>}
            {result.error && <p className="warning">{result.error.message}</p>}
            {current &&
              suggestions.map((s) => (
                <div key={s.id} className="suggestion">
                  <div className="small muted">{s.category}</div>
                  <div>
                    <s>{s.original}</s> {s.replacement !== null && <>→ <strong>{s.replacement}</strong></>}
                  </div>
                  <div className="small">{s.explanation}</div>
                  <div className="row">
                    {s.replacement !== null && s.range && <button onClick={() => apply(s, s.replacement!)}>Apply</button>}
                    {s.alternatives.slice(0, 3).map((a) => (
                      <button key={a} className="secondary" onClick={() => apply(s, a)}>{a}</button>
                    ))}
                    {s.category === "spelling" && (
                      <button className="ghost" onClick={() => void addWord({ word: s.original }).catch(onError)}>Add to dictionary</button>
                    )}
                    <button className="ghost" onClick={() => setIgnored(new Set(ignored).add(s.id))}>Ignore</button>
                  </div>
                </div>
              ))}
            {current && tone.data && (
              <div className="small muted tone">
                {tone.data.readability.words} words · {tone.data.readability.sentences} sentences
                {tone.data.readability.fleschReadingEase !== undefined && <> · reading ease {Math.round(tone.data.readability.fleschReadingEase)}</>}
                {tone.data.signals.length > 0 && <> · {tone.data.signals.map((s) => s.label).join(", ")}</>}
              </div>
            )}
          </aside>
        </div>
      )}
    </main>
  );
}
