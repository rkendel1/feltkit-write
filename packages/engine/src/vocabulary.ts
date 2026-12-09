/**
 * Vocabulary packs: words that are correct in everyday business, technical and informal writing but missing
 * from the Hunspell en_US dictionary. Base forms only; regular inflections are generated (`onboard` also
 * covers onboards/onboarded/onboarding). Irregular forms are listed explicitly.
 *
 * Packs are chosen per profile. They never contain misspellings and are not a way to silence unknown words:
 * every entry is a real, commonly written word in its domain.
 */
import { VOCABULARY_IDS, type VocabularyId } from "@feltkit-write/profile";

export { VOCABULARY_IDS, type VocabularyId };

const PACKS: Record<VocabularyId, string> = {
  business: `
    onboard offboard upskill reskill learnings roadmap roadmapping stakeholder deliverable workstream offsite
    timebox deprioritize reprioritize uplift upsell backfill opex capex accrual fintech edtech proptech insurtech
    healthtech ecommerce omnichannel touchpoint actionable monetize incentivize operationalize productize rebrand
    signoff followup walkthrough writeup standup synergize whitepaper webinar scorecard playbook leaderboard
    ideate ideation frontline nearshore outreach cofounder reorg invoicing payroll renewals offboarding preorder
    upfront downsell crowdfund microsite multichannel teammate teammates handoff paywall checkout deliverables
    hyperscaler hypergrowth headcount onsite pushback buyin trialist upskilling learnings partnering scaleup
  `,
  technical: `
    async auth config env repo rebase linter lint monorepo codebase dataset toolchain runtime middleware hotfix
    changelog webhook microservice frontend backend fullstack devops localhost subdomain dropdown checkbox tooltip
    navbar sidebar refactor deserialize tokenizer tokenize enum struct mutex namespace cron regex stdout stdin
    stderr npm json yaml uptime failover rollback idempotent distroless containerize kubectl cli gui api url uri
    ui ux timestamp workflow dev prod infra admin args param params init gzip plugin readme iframe webpage login
    logout signup username screenshot bugfix prerelease autoscale upstream downstream keystroke codegen transpile
    minify bundler polyfill typecheck serverless multithreaded unmount rerender viewport hardcode todo chatbot
    dedupe upsert boolean impl repos configs envs subnet hostname filename filepath pathname dataframe
    hashmap lookup lookups inbox frontends backends rebased rebasing webhooks refactoring rerun reindex
    pagination paginate backoff throttling sharding shard dockerfile dockerize virtualenv venv jsonl csv tsv
    stacktrace traceback debugger linting autocomplete autocompletion autosave preload prefetch lazyload
    onboarding offline online wifi bluetooth smartphone desktop touchscreen
  `,
  informal: `
    lol btw omg haha hahaha tbh idk imo imho brb thx ty np pls plz ok yeah yep yup nope nah gonna wanna gotta
    kinda sorta dunno lemme gimme ya fyi asap wfh eod eow lgtm ptal afaik iirc ftw cuz tho thru omw ttyl
    shoutout emoji meme okay hmm hmmm ugh oops whoa yay woohoo
  `,
};

/** Irregular or non-generated forms. */
const EXTRA: Partial<Record<VocabularyId, string[]>> = {
  technical: ["reran", "rebuilt", "set up", "teardown", "teardowns"],
  business: ["learnings"],
};

/** Regular English inflections of a base form. Generated forms are only ever used as "known word" lookups. */
export function inflections(word: string): string[] {
  const w = word.toLowerCase();
  const out = new Set([w]);
  if (!/^[a-z]+$/.test(w) || w.length < 3) return [...out];
  const vowel = (c: string | undefined) => !!c && "aeiou".includes(c);
  const last = w[w.length - 1]!;
  // Plural / third person.
  if (/(s|x|z|ch|sh)$/.test(w)) out.add(`${w}es`);
  else if (last === "y" && !vowel(w[w.length - 2])) out.add(`${w.slice(0, -1)}ies`);
  else out.add(`${w}s`);
  // Past, progressive, agent.
  const base = last === "e" ? w.slice(0, -1) : last === "y" && !vowel(w[w.length - 2]) ? null : w;
  if (base !== null) {
    out.add(`${base}ed`).add(`${base}ing`).add(`${base}er`).add(`${base}ers`).add(`${base}ings`);
  } else {
    out.add(`${w.slice(0, -1)}ied`).add(`${w}ing`).add(`${w.slice(0, -1)}ier`);
  }
  // Consonant doubling for short-vowel endings ("rerun" → "rerunning").
  if (/[^aeiou][aeiou][bdgklmnprt]$/.test(w)) out.add(`${w}${last}ed`).add(`${w}${last}ing`).add(`${w}${last}er`);
  return [...out];
}

const cache = new Map<VocabularyId, Set<string>>();

/** All forms in a pack, lowercase. */
export function vocabulary(id: VocabularyId): Set<string> {
  let set = cache.get(id);
  if (!set) {
    set = new Set<string>();
    for (const word of PACKS[id].split(/\s+/).filter(Boolean)) for (const f of inflections(word)) set.add(f);
    for (const word of EXTRA[id] ?? []) set.add(word.toLowerCase());
    cache.set(id, set);
  }
  return set;
}

/** Which pack, if any, makes a word known. */
export function vocabularyOf(word: string, ids: readonly VocabularyId[]): VocabularyId | null {
  const w = word.toLowerCase().replace(/’/g, "'");
  for (const id of ids) if (vocabulary(id).has(w)) return id;
  return null;
}
