import type { HeldoutCorpus } from '../heldout/types.js';
import { D17MF_POOLS, type D17MfLabel, type D17MfPoolId, type D17MfWorld } from './multifact.js';
import { D17MF_PROTOCOL } from './multifact-study.js';

type Gold = { labels: Record<string, D17MfLabel>; worlds: Record<string, D17MfWorld> };
// ---------- shortcut audit ----------
const NAME = /\b[A-Z][a-z0-9]{4}\b/g;
const CLASSES = ['relation', 'contrastive', 'negation', 'unrelated', 'enabled', 'disabled'] as const;
function lineClass(line: string, pool: D17MfPoolId): number {
  const p = D17MF_POOLS[pool];
  if (line.includes(' does not ')) return 2;
  if (line.includes(` ${p.contrastive} `)) return 1;
  if (line.includes(` ${p.unrelated} `)) return 3;
  if (line.includes(` ${p.relation} `)) return 0;
  if (line.endsWith(` is ${p.enabled}.`)) return 4;
  if (line.endsWith(` is ${p.disabled}.`)) return 5;
  return 6;
}
export function d17MultifactFeatures(payload: string, pool: D17MfPoolId) {
  const facts = payload.split('\nFacts:\n')[1]!.split('\nQuestion:')[0]!.split('\n').slice(0, -1);
  const q = /can reach (\S+)\?$/.exec(payload)![1]!, s = /established that (\S+) can reach/.exec(payload)![1]!;
  const classes = facts.map(line => lineClass(line, pool)), span = Math.max(1, facts.length - 1);
  const words = payload.replace(NAME, 'ENTITY').split(/\s+/).filter(Boolean);
  const mentions = (name: string) => facts.map((line, i) => line.split(/[ .]/).includes(name) ? i : -1).filter(i => i >= 0);
  const subj = mentions(s), dest = mentions(q);
  const scalar: Record<string, number> = { lines: facts.length, chars: payload.length, digits: (payload.match(/\d/g) ?? []).length, words: words.length,
    entities: new Set(facts.join(' ').match(NAME) ?? []).size, subjectMentions: subj.length, destinationMentions: dest.length,
    subjectFirstPos: subj.length ? subj[0]! / span : -1, destinationFirstPos: dest.length ? dest[0]! / span : -1,
    subjectBeforeDestination: subj.length && dest.length ? Number(subj[0]! < dest[0]!) : -1,
    firstLineClass: classes[0] ?? -1, lastLineClass: classes.at(-1) ?? -1 };
  CLASSES.forEach((name, c) => {
    const positions = classes.map((k, i) => k === c ? i / span : -1).filter(v => v >= 0);
    scalar[name] = positions.length;
    scalar[`meanPos_${name}`] = positions.length ? positions.reduce((a, b) => a + b, 0) / positions.length : -1;
    scalar[`minPos_${name}`] = positions.length ? Math.min(...positions) : -1;
    scalar[`maxPos_${name}`] = positions.length ? Math.max(...positions) : -1;
  });
  const tokens: Record<string, number> = {};
  for (const w of words) tokens[w] = (tokens[w] ?? 0) + 1;
  return { scalar, tokens };
}
function balanced(rows: ReadonlyArray<{ y: boolean; predict: boolean }>) {
  const pos = rows.filter(r => r.y), neg = rows.filter(r => !r.y);
  if (!pos.length || !neg.length) return 0.5;
  return (pos.filter(r => r.predict).length / pos.length + neg.filter(r => !r.predict).length / neg.length) / 2;
}
type Rule = (x: Record<string, number>) => boolean;
type Example = { x: Record<string, number>; y: boolean; id: string };
function bestThreshold(train: readonly Example[], keys: readonly string[]): Rule {
  let best: { score: number; rule: Rule } = { score: -1, rule: () => false };
  for (const key of keys) {
    const values = [...new Set(train.map(r => r.x[key] ?? 0))].sort((a, b) => a - b);
    for (const t of values) for (const above of [true, false]) {
      const rule: Rule = x => above ? (x[key] ?? 0) >= t : (x[key] ?? 0) < t;
      const score = balanced(train.map(r => ({ y: r.y, predict: rule(r.x) })));
      if (score > best.score) best = { score, rule };
    }
  }
  return best.rule;
}
function stumpTree(train: readonly Example[], keys: readonly string[]): Rule {
  const root = bestThreshold(train, keys), left = train.filter(r => root(r.x)), right = train.filter(r => !root(r.x));
  const l = left.length ? bestThreshold(left, keys) : () => false, r = right.length ? bestThreshold(right, keys) : () => false;
  return x => root(x) ? l(x) : r(x);
}
/** Class-balanced L2 logistic regression on standardized features (fixed iterations and step: deterministic). */
function logistic(train: readonly Example[], keys: readonly string[]): Rule {
  const mean = keys.map(k => train.reduce((s, r) => s + (r.x[k] ?? 0), 0) / train.length);
  const sd = keys.map((k, j) => Math.sqrt(train.reduce((s, r) => s + ((r.x[k] ?? 0) - mean[j]!) ** 2, 0) / train.length) || 1);
  const z = (x: Record<string, number>) => keys.map((k, j) => ((x[k] ?? 0) - mean[j]!) / sd[j]!);
  const pos = train.filter(r => r.y).length, neg = train.length - pos, w = new Array(keys.length + 1).fill(0);
  const data = train.map(r => ({ v: z(r.x), y: Number(r.y), weight: r.y ? 0.5 / Math.max(1, pos) : 0.5 / Math.max(1, neg) }));
  for (let it = 0; it < 200; it++) {
    const g = new Array(keys.length + 1).fill(0);
    for (const d of data) {
      const p = 1 / (1 + Math.exp(-(w[0] + d.v.reduce((s, v, j) => s + v * w[j + 1], 0))));
      const e = (p - d.y) * d.weight; g[0] += e; d.v.forEach((v, j) => { g[j + 1] += e * v; });
    }
    for (let j = 0; j < w.length; j++) w[j] -= 0.5 * (g[j] + (j ? 0.01 * w[j] : 0));
  }
  return x => w[0] + z(x).reduce((s, v, j) => s + v * w[j + 1], 0) > 0;
}
function crossValidated(rows: readonly Example[], learn: (train: readonly Example[]) => Rule, folds: number) {
  const ordered = [...rows].sort((a, b) => a.id < b.id ? -1 : 1), predictions: Array<{ y: boolean; predict: boolean }> = [];
  for (let k = 0; k < folds; k++) {
    const rule = learn(ordered.filter((_, i) => i % folds !== k));
    for (const r of ordered.filter((_, i) => i % folds === k)) predictions.push({ y: r.y, predict: rule(r.x) });
  }
  return +balanced(predictions).toFixed(4);
}
/** D29-style shortcut audit, counts and line order included: no surface learner may predict gold above the limit. */
export function d17MultifactShortcutAudit(corpus: HeldoutCorpus, gold: Gold) {
  const { folds, limit } = D17MF_PROTOCOL.shortcutAudit;
  const groups = new Map<string, Array<{ x: Record<string, number>; t: Record<string, number>; y: boolean; id: string }>>();
  for (const row of corpus.rows.filter(r => r.split === 'test')) {
    const world = gold.worlds[row.id]!, key = `${world.layout}:${world.pool}:h${world.hops}`;
    const f = d17MultifactFeatures(String((row.input as { payload: string }).payload), world.pool);
    groups.set(key, [...(groups.get(key) ?? []), { x: f.scalar, t: f.tokens, y: gold.labels[row.id] === 'yes', id: row.id }]);
  }
  const results = [...groups].sort(([a], [b]) => a < b ? -1 : 1).map(([group, rows]) => {
    const scalarKeys = Object.keys(rows[0]!.x).sort(), tokenKeys = [...new Set(rows.flatMap(r => Object.keys(r.t)))].sort();
    const tokenRows = rows.map(r => ({ x: r.t, y: r.y, id: r.id }));
    const scores = { scalarThreshold: crossValidated(rows, train => bestThreshold(train, scalarKeys), folds),
      tokenThreshold: crossValidated(tokenRows, train => bestThreshold(train, tokenKeys), folds),
      depth2Tree: crossValidated(rows, train => stumpTree(train, scalarKeys), folds),
      logistic: crossValidated(rows, train => logistic(train, scalarKeys), folds) };
    const max = Math.max(...Object.values(scores));
    return { group, n: rows.length, yes: rows.filter(r => r.y).length, scores, max, passes: group.startsWith('d17-faithful') ? null : max <= limit };
  });
  const equalized = results.filter(r => r.passes !== null);
  const audit = { schemaVersion: 'decision-d17mf-shortcut-audit/v2', limit, folds, groups: results,
    equalizedPasses: equalized.every(r => r.passes), equalizedMax: Math.max(...equalized.map(r => r.max)),
    controlMax: Math.max(...results.filter(r => r.passes === null).map(r => r.max)) };
  return audit;
}

