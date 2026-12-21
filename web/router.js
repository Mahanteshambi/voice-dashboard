// Local voice-command router.
//
// Turns a transcript into a small JSON action that changes board variables.
// Runs in the browser in well under a millisecond, with no model and no network.
// Anything it cannot map to a UI action is labelled a "question" (sent to the
// LLM in slice 2) or "unknown" (nothing changes).
//
// Pure functions only, so the same file runs in the browser and in `node --test`.

/** Spoken words for each dimension, used for "by X", "clear the X", "all Xs". */
export const DIMENSIONS = {
  region: ["regions", "region", "continents", "continent"],
  nation: ["nations", "nation", "countries", "country"],
  customer: ["customers", "customer", "clients", "client", "accounts", "account"],
  segment: ["market segments", "market segment", "segments", "segment", "industries", "industry"],
  manufacturer: ["manufacturers", "manufacturer", "makers", "maker"],
  brand: ["brands", "brand"],
  part_type: ["part types", "part type", "product types", "product type", "product lines", "product line", "types", "type"],
  ship_mode: ["shipping modes", "shipping mode", "shipping methods", "shipping method", "ship modes", "ship mode", "shipping", "modes", "mode", "carriers", "carrier"],
  priority: ["order priorities", "order priority", "priorities", "priority"],
  year: ["years", "year", "yearly", "annually", "annual"],
  quarter: ["quarters", "quarter", "quarterly"],
  month: ["months", "month", "monthly"],
};

/** Drill path: setting a value on the left moves the breakdown to the right. */
export const CHILD = {
  region: "nation",
  nation: "customer",
  segment: "nation",
  manufacturer: "brand",
  brand: "part_type",
  part_type: "ship_mode",
  ship_mode: "priority",
  priority: "segment",
  year: "quarter",
  quarter: "month",
  month: "nation",
};

/** Strict hierarchies, for "zoom out" and for keeping filters consistent. */
export const PARENT = { nation: "region", brand: "manufacturer", quarter: "year", month: "quarter" };

/** Drill chains: a new filter higher up a chain resets the breakdown to its child. */
export const CHAINS = [
  ["region", "nation", "customer"],
  ["manufacturer", "brand", "part_type"],
  ["year", "quarter", "month"],
];
const sameChain = (a, b) => CHAINS.some((c) => c.includes(a) && c.includes(b));

export const FILTER_VARS = [
  "region", "nation", "segment", "manufacturer", "brand", "part_type",
  "ship_mode", "priority", "year", "quarter", "month",
];

const VALUE_SYNONYMS = {
  nation: {
    "United States": ["united states of america", "the united states", "the us", "the usa", "the states", "usa", "u s a", "u s", "us"],
    "United Kingdom": ["the uk", "great britain", "britain", "england", "u k", "uk"],
    "Saudi Arabia": ["saudi"],
    "Vietnam": ["viet nam"],
  },
  region: {
    "Middle East": ["mideast", "middle eastern"],
    "America": ["the americas", "americas"],
    "Europe": ["european"],
    "Asia": ["asian"],
    "Africa": ["african"],
  },
  segment: {
    "Automobile": ["automotive", "automobiles", "autos", "auto", "cars", "car"],
    "Building": ["construction", "buildings"],
    "Machinery": ["machines", "machine"],
    "Household": ["households", "home"],
    "Furniture": [],
  },
  ship_mode: {
    "Reg Air": ["regular air", "reg air", "regular airmail"],
    "FOB": ["f o b", "fob", "free on board"],
    "Ship": ["by ship", "by sea", "sea freight", "boat"],
    "Air": ["by air", "air freight", "air"],
    "Mail": ["by mail", "mail"],
    "Rail": ["by rail", "rail", "train"],
    "Truck": ["by truck", "trucks", "truck"],
  },
  part_type: {
    "Promo": ["promotional", "promotions", "promotion", "promos"],
  },
};

const MONTHS = ["january", "february", "march", "april", "may", "june", "july",
  "august", "september", "october", "november", "december"];
const MONTH_SHORT = { jan: 1, feb: 2, sept: 9, sep: 9, oct: 10, nov: 11, dec: 12, aug: 8 };

const UNITS = {
  zero: 0, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9,
  ten: 10, eleven: 11, twelve: 12, thirteen: 13, fourteen: 14, fifteen: 15, sixteen: 16,
  seventeen: 17, eighteen: 18, nineteen: 19,
};
const TENS = { twenty: 20, thirty: 30, forty: 40, fifty: 50, sixty: 60, seventy: 70, eighty: 80, ninety: 90 };
const ORDINALS = { first: 1, second: 2, third: 3, fourth: 4, "1st": 1, "2nd": 2, "3rd": 3, "4th": 4 };

const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const wordRe = (phrase) => new RegExp(`(?<![a-z0-9])${escapeRe(phrase)}(?![a-z0-9])`);

/** Lowercase, strip punctuation, and turn spoken numbers into digits. */
export function normalize(text) {
  let s = ` ${String(text).toLowerCase()} `
    .replace(/['’]s\b/g, "s")
    .replace(/[^a-z0-9\s]/g, " ")
    .replace(/\s+/g, " ");
  const tokens = s.trim().split(" ").filter(Boolean);
  const out = [];
  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i];
    if (t in TENS) {
      const next = tokens[i + 1];
      if (next in UNITS && UNITS[next] > 0 && UNITS[next] < 10) {
        out.push(String(TENS[t] + UNITS[next]));
        i++;
      } else out.push(String(TENS[t]));
    } else if (t in UNITS) out.push(String(UNITS[t]));
    else out.push(t);
  }
  s = ` ${out.join(" ")} `;
  // "19 95" (from "nineteen ninety five") -> 1995
  s = s.replace(/ 19 (9[0-9]) /g, " 19$1 ");
  // "brand 2 3" -> "brand 23"; "manufacturer 3" stays
  s = s.replace(/ brand ([1-5]) ([1-5]) /g, " brand $1$2 ");
  // two-digit year after "in", "of", "for", "year": "in 95" -> "in 1995"
  s = s.replace(/ (in|of|for|year|during) (9[2-8]) /g, " $1 19$2 ");
  // speech engines often split "into"
  s = s.replace(/ in to /g, " into ").replace(/ on to /g, " onto ");
  return s.replace(/\s+/g, " ").trim();
}

/** Damerau-Levenshtein distance (optimal string alignment), for near-miss words. */
export function editDistance(a, b) {
  const d = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array(b.length).fill(0)]);
  for (let j = 1; j <= b.length; j++) d[0][j] = j;
  for (let i = 1; i <= a.length; i++) {
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + cost);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) {
        d[i][j] = Math.min(d[i][j], d[i - 2][j - 2] + 1);
      }
    }
  }
  return d[a.length][b.length];
}

const FUZZY_VARS = ["nation", "region", "segment"];

/** Single-word values close to a misheard word: "germeny" -> Germany. */
function fuzzyValue(word, vocab) {
  if (word.length < 4 || /\d/.test(word)) return null;
  const limit = word.length >= 7 ? 2 : 1;
  let best = null;
  for (const v of FUZZY_VARS) {
    for (const value of vocab[v] || []) {
      const target = value.toLowerCase();
      if (target.includes(" ")) continue;
      const dist = editDistance(word, target);
      if (dist > 0 && dist <= limit && (!best || dist < best.dist)) best = { v, value, dist };
    }
  }
  return best;
}

function dimensionPattern() {
  const words = [];
  for (const [dim, syns] of Object.entries(DIMENSIONS)) for (const w of syns) words.push([w, dim]);
  words.sort((a, b) => b[0].length - a[0].length);
  return words;
}
const DIM_WORDS = dimensionPattern();

function findDimension(fragment) {
  for (const [w, dim] of DIM_WORDS) if (wordRe(w).test(fragment)) return dim;
  return null;
}

/** Build the phrase table for value matching from the board's vocabulary. */
function valuePhrases(vocab) {
  const entries = [];
  const add = (phrase, v, value) => entries.push({ phrase, v, value });
  for (const v of ["region", "nation", "segment", "ship_mode", "part_type"]) {
    for (const value of vocab[v] || []) {
      const syns = (VALUE_SYNONYMS[v] || {})[value];
      if (v === "ship_mode") {
        // Bare "ship" and "air" collide with ordinary words; use the listed phrases only.
        for (const p of syns || [value.toLowerCase()]) add(p, v, value);
        continue;
      }
      add(value.toLowerCase(), v, value);
      for (const p of syns || []) add(p, v, value);
    }
  }
  for (const value of vocab.manufacturer || []) {
    const n = value.replace(/\D/g, "");
    for (const p of [`manufacturer ${n}`, `maker ${n}`, `mfr ${n}`]) add(p, "manufacturer", value);
  }
  for (const value of vocab.brand || []) add(`brand ${value.replace(/\D/g, "")}`, "brand", value);
  for (const value of vocab.priority || []) {
    const w = value.toLowerCase();
    add(`${w} priority`, "priority", value);
    add(`priority ${w}`, "priority", value);
    if (w === "urgent") add("urgent", "priority", value);
    if (w === "not specified") add("unspecified priority", "priority", value);
  }
  entries.sort((a, b) => b.phrase.length - a.phrase.length);
  return entries;
}

const RE = {
  reset: /\b(reset( everything| all| the (board|dashboard|filters))?|start over|clear (all|everything)( filters)?|remove all filters|show everything|show all( the)? data|from scratch)\b/,
  undo: /\b(undo|go back|back up|previous view|take that back)\b/,
  up: /\b(drill up|zoom out|go up|roll up|up a level|one level up|level up)\b/,
  drill: /\b(drill|drills|drilling|drilled|trill|zoom|zooming|zoomed|dig|deep dive|double click|focus|expand|open up|break open|go into|look into)\b/,
  question: /^(why|how come|how did|how does|how much|how many|what|which|who|where|when|explain|is|are|did|does|do|can you explain|tell me why|compare)\b/,
  why: /\b(why|explain|reason|cause|caused|driver|drivers|driving|insight|insights|anomal)/,
  clearDim: /\b(clear|remove|drop|reset|forget|without|ignore|no)( the| any)? ([a-z ]+?)( filter| filters)?$/,
  allDim: /\b(all|any|every|each)( the)? ([a-z]+( [a-z]+)?)/,
  by: /\b(by|per|across|over|break(ing)?( it| this| that)? down by|broken down by|split by|split it by|group(ed)? by|for each|for every|compare)( the)? ([a-z ]+)/,
};

// Ordinary words that must never be "corrected" into a value.
const STOPWORDS = new Set(("show only just with into onto from that this then them they there their what when "
  + "where which while about after again all also back down drill zoom focus over please revenue sales "
  + "orders order total some much many more most less like look make give tell break split group each every "
  + "other change chart graph board filter filters clear remove reset value values level levels year years "
  + "month months quarter quarters let lets data view can could would should have want need okay yeah").split(" "));

const ADVERB_BREAKDOWN = { monthly: "month", quarterly: "quarter", yearly: "year", annually: "year", annual: "year" };

/**
 * Route a transcript to an action.
 * @param {string} transcript what the user said or typed
 * @param {object} vocab {region: [...], nation: [...], ..., parents: {nation: {Germany: "Europe"}}}
 * @returns {object} action, e.g. {type: "update", set: {region: "Europe"}, clear: [], breakdown: "nation"}
 */
export function route(transcript, vocab) {
  const text = normalize(transcript);
  if (!text) return { type: "unknown", text };
  if (RE.reset.test(text)) return { type: "reset" };
  if (RE.undo.test(text)) return { type: "undo" };
  if (RE.up.test(text)) return { type: "up" };

  // Open questions go to the LLM before any value matching ("why did Europe drop?").
  if (RE.why.test(text)) return { type: "question", text: transcript };

  let rest = ` ${text} `;
  const set = {};
  const take = (re, fn) => {
    const m = rest.match(re);
    if (m) {
      fn(m);
      rest = rest.replace(m[0], " ");
    }
    return m;
  };

  // Time: year, quarter, month.
  take(/(?<![0-9])(199[2-8])(?![0-9])/, (m) => (set.year = Number(m[1])));
  take(/\bq ?([1-4])\b/, (m) => (set.quarter = Number(m[1])));
  take(/\b(first|second|third|fourth|1st|2nd|3rd|4th|[1-4]) quarter\b/, (m) => (set.quarter = ORDINALS[m[1]] ?? Number(m[1])));
  take(/\bquarter ([1-4])\b/, (m) => (set.quarter = Number(m[1])));
  for (let i = 0; i < 12; i++) {
    const name = MONTHS[i];
    const re = name === "may"
      ? /\b(in|for|of|during|to|only|just) may\b|\bmay (?=199)/
      : wordRe(name);
    if (take(re, () => (set.month = i + 1))) break;
  }
  if (set.month === undefined) {
    for (const [abbr, n] of Object.entries(MONTH_SHORT)) {
      if (take(wordRe(abbr), () => (set.month = n))) break;
    }
  }

  // Named values (longest phrase first, each span used once).
  for (const { phrase, v, value } of valuePhrases(vocab)) {
    if (set[v] !== undefined) continue;
    take(wordRe(phrase), () => (set[v] = value));
  }

  // Near misses from speech recognition: "germeny" -> Germany (only if nothing exact matched there).
  for (const word of rest.trim().split(" ")) {
    if (STOPWORDS.has(word) || DIM_WORDS.some(([w]) => w === word)) continue;
    const hit = fuzzyValue(word, vocab);
    if (hit && set[hit.v] === undefined) {
      set[hit.v] = hit.value;
      rest = rest.replace(wordRe(word), " ");
    }
  }

  // Breakdown: "by nation", "break it down by brand", "monthly".
  let breakdown;
  const by = rest.match(RE.by);
  if (by) breakdown = findDimension(by[by.length - 1]) || undefined;
  if (!breakdown) {
    for (const [w, dim] of Object.entries(ADVERB_BREAKDOWN)) if (wordRe(w).test(rest)) breakdown = dim;
  }

  // Clearing: "clear the region", "all countries", "any segment".
  const clear = [];
  const cd = rest.trim().match(RE.clearDim);
  if (cd) {
    const dim = findDimension(cd[3]);
    if (dim && FILTER_VARS.includes(dim)) clear.push(dim);
  }
  const all = rest.match(RE.allDim);
  if (all) {
    const dim = findDimension(all[3]);
    if (dim && FILTER_VARS.includes(dim) && !clear.includes(dim)) clear.push(dim);
  }

  const drill = RE.drill.test(text);
  const changed = Object.keys(set).length > 0 || clear.length > 0 || breakdown;
  if (!changed) {
    if (drill) return { type: "drill" };
    if (RE.question.test(text)) return { type: "question", text: transcript };
    return { type: "unknown", text: transcript };
  }
  const action = { type: "update", set, clear };
  if (breakdown) action.breakdown = breakdown;
  if (drill) action.drill = true;
  return action;
}

function deepestSet(keys) {
  // The most specific of the variables just set decides the next breakdown.
  const order = ["nation", "region", "brand", "manufacturer", "part_type", "month", "quarter",
    "year", "segment", "ship_mode", "priority"];
  return order.find((k) => keys.includes(k));
}

/**
 * Apply an action to the board state and return the new state.
 * State: {vars: {region: "Europe", ...}, breakdown: "nation"}.
 */
export function apply(state, action, vocab, initial = { vars: {}, breakdown: "region" }) {
  const vars = { ...state.vars };
  let breakdown = state.breakdown;
  const parents = vocab.parents || {};

  if (action.type === "reset") return structuredClone(initial);
  if (action.type === "up") {
    const parent = PARENT[breakdown];
    if (parent) {
      delete vars[parent];
      return { vars, breakdown: parent };
    }
    // Not in a strict hierarchy: drop the most specific filter.
    const k = deepestSet(Object.keys(vars));
    if (k) delete vars[k];
    return { vars, breakdown: k || breakdown };
  }
  if (action.type === "drill") {
    return { vars, breakdown: CHILD[breakdown] || breakdown };
  }
  if (action.type !== "update") return state;

  for (const k of action.clear || []) {
    delete vars[k];
    // Clearing a parent also clears its children ("all regions" drops the nation too).
    for (const [child, parent] of Object.entries(PARENT)) if (parent === k) delete vars[child];
  }
  for (const [k, v] of Object.entries(action.set || {})) {
    vars[k] = v;
    // Keep strict hierarchies consistent.
    const parentVar = PARENT[k];
    const parentValue = parents[k]?.[v];
    if (parentVar && parentValue) vars[parentVar] = parentValue;
    for (const [child, p] of Object.entries(PARENT)) {
      if (p !== k || vars[child] === undefined) continue;
      const childParent = parents[child]?.[vars[child]];
      if (childParent && childParent !== v) delete vars[child];
    }
  }

  const setKeys = Object.keys(action.set || {});
  if (action.breakdown) {
    breakdown = action.breakdown;
  } else if (setKeys.length) {
    const deepest = deepestSet(setKeys);
    // Drill, or the breakdown now shows a single bar: move one level down.
    const moved = action.drill || setKeys.includes(breakdown) || vars[breakdown] !== undefined
      || sameChain(deepest, breakdown);
    if (moved) {
      breakdown = CHILD[deepest] || breakdown;
    }
  }
  return { vars, breakdown };
}

/** URL query for the dbt Charts board: ?region=Europe&breakdown=nation */
export function toQuery(state) {
  const p = new URLSearchParams();
  for (const k of FILTER_VARS) if (state.vars[k] !== undefined) p.set(k, String(state.vars[k]));
  p.set("breakdown", state.breakdown);
  return p.toString();
}
