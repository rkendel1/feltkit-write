import { useState, type ChangeEvent } from "react";
import { useAction, useMutation, useQuery } from "@feltdb/feltkit/react";
import { api } from "../feltkit/_generated/api";
import { VOCABULARY_IDS } from "../shared/profile";

/** The person's preferences, stored in FeltDB. Each change is one mutation; nothing is kept in the browser. */
export function Settings({ onError }: { onError: (e: unknown) => void }) {
  const profile = useQuery(api.profile.get);
  const update = useMutation(api.profile.update);
  const status = useAction(api.writing.aiStatus);
  const [checked, setChecked] = useState<Awaited<ReturnType<typeof status.run>> | null>(null);
  if (!profile) return <div className="card muted">Loading…</div>;
  const p = profile.preferences;
  const set = (changes: Parameters<typeof update>[0]) => void update(changes).catch(onError);

  const exportProfile = () => {
    const blob = new Blob([JSON.stringify({ name: profile.name, ...p }, null, 2)], { type: "application/json" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = "feltkit-write-profile.json";
    a.click();
    URL.revokeObjectURL(a.href);
  };
  const importProfile = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      // The server validates every field against the profile schema; unknown keys are refused there.
      await update(JSON.parse(await file.text()));
    } catch (error) {
      onError(error);
    }
  };

  return (
    <div className="card settings">
      <h2>AI rewrites</h2>
      <label className="check">
        <input type="checkbox" checked={profile.aiEnabled} onChange={(e) => set({ aiEnabled: e.target.checked })} /> Use a model for rewrites
      </label>
      <p className="small muted">
        Off by default. When on, the text you ask to rewrite is sent to the model an admin chose in Studio → Models: keep it on this machine by pointing that at a local server (Ollama, llama.cpp).
        FeltKit records each generation, including the model's output, in this app's FeltDB as evidence. Spelling, grammar and the rule-based rewrites never use a model.
      </p>
      <button className="secondary" onClick={() => void status.run().then(setChecked).catch(onError)}>Check the model</button>
      {checked && (
        <p className="small">
          {checked.ready ? `Ready: ${checked.provider} / ${checked.model}.` : `Not ready. ${checked.problems.map((x) => `${x.message} ${x.fix}`).join(" ")}`}
        </p>
      )}

      <h2>Checks</h2>
      <label>
        Tone{" "}
        <select value={p.tone} onChange={(e) => set({ tone: e.target.value as typeof p.tone })}>
          {["neutral", "friendly", "professional", "confident", "casual"].map((t) => <option key={t}>{t}</option>)}
        </select>
      </label>
      <label>
        Flag sentences longer than{" "}
        <input type="number" min={8} max={120} value={p.maxSentenceWords} onChange={(e) => set({ maxSentenceWords: Number(e.target.value) })} /> words
      </label>
      <label className="check">
        <input type="checkbox" checked={p.contractions === "avoid"} onChange={(e) => set({ contractions: e.target.checked ? "avoid" : "allow" })} /> Avoid contractions
      </label>
      <label className="check">
        <input type="checkbox" checked={p.passiveVoice === "flag"} onChange={(e) => set({ passiveVoice: e.target.checked ? "flag" : "ignore" })} /> Flag passive voice
      </label>
      <fieldset>
        <legend>Words treated as correctly spelled</legend>
        {VOCABULARY_IDS.map((v) => (
          <label key={v} className="check">
            <input type="checkbox" checked={p.vocabularies.includes(v)} onChange={(e) => set({ vocabularies: e.target.checked ? [...p.vocabularies, v] : p.vocabularies.filter((x) => x !== v) })} /> {v} vocabulary
          </label>
        ))}
      </fieldset>

      <h2>Your dictionary</h2>
      {p.acceptedWords.length === 0 ? (
        <p className="muted small">Empty. Use "Add to dictionary" on a spelling suggestion.</p>
      ) : (
        <ul className="words">
          {p.acceptedWords.map((w) => (
            <li key={w}>
              {w} <button className="ghost" aria-label={`Remove ${w}`} onClick={() => set({ acceptedWords: p.acceptedWords.filter((x) => x !== w) })}>×</button>
            </li>
          ))}
        </ul>
      )}

      <h2>Your profile</h2>
      <div className="row">
        <button className="secondary" onClick={exportProfile}>Export</button>
        <label className="secondary button">
          Import <input type="file" accept="application/json" hidden onChange={(e) => void importProfile(e)} />
        </label>
      </div>
    </div>
  );
}
