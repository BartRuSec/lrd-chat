import { getDb } from '../db/db.js';
import {
  categoryEmbeddingText,
  sessionEmbeddingText,
  withE5Prefix,
  isE5Model,
  normalizeVector,
  sumVectors,
  scoreCategories,
  type ClassifiableCategory,
} from './classification.embeddingClassifier.js';
import type { ResolvedEmbeddings } from '../embeddings/embeddings.js';
import {
  CALIBRATION_MIN_ACTIVE_CATEGORIES,
  CALIBRATION_MIN_SESSIONS_PER_CATEGORY,
  CALIBRATION_MIN_TOTAL_SESSIONS,
  CALIBRATION_FLOOR_PERCENTILE,
  CALIBRATION_WRONG_PENALTY,
  CALIBRATION_EMBED_BATCH_SIZE,
  CATEGORY_CENTROID_MAX_MEMBERS,
} from '@lrdchat/constants';

export interface CalibrationEligibility {
  eligible: boolean;
  /** Active categories with at least `CALIBRATION_MIN_SESSIONS_PER_CATEGORY` labeled sessions. */
  qualifyingCategoryCount: number;
  totalLabeledSessions: number;
  perCategory: Array<{ categoryId: string; count: number }>;
}

/**
 * Cheap, read-only eligibility check — no embedding model touched. Labels are every currently
 * categorized session in an active (`auto_classify_active = 1`) category that has at least one
 * user/assistant message — a session with nothing to embed is never part of the actual
 * calibration sample (`getQualifyingLabeledMembers` drops it the same way), so counting it here
 * would let "eligible" promise a sample size the test can't actually deliver.
 */
export const checkCalibrationEligibility = (): CalibrationEligibility => {
  const db = getDb();
  const rows = db
    .prepare(
      `SELECT c.id AS categoryId, COUNT(DISTINCT s.id) AS count
       FROM categories c
       JOIN sessions s ON s.category_id = c.id
       JOIN messages m ON m.session_id = s.id AND m.role IN ('user', 'assistant')
       WHERE c.auto_classify_active = 1
       GROUP BY c.id`,
    )
    .all() as Array<{ categoryId: string; count: number }>;

  const qualifying = rows.filter((r) => r.count >= CALIBRATION_MIN_SESSIONS_PER_CATEGORY);
  const totalLabeledSessions = qualifying.reduce((sum, r) => sum + r.count, 0);

  return {
    eligible: qualifying.length >= CALIBRATION_MIN_ACTIVE_CATEGORIES && totalLabeledSessions >= CALIBRATION_MIN_TOTAL_SESSIONS,
    qualifyingCategoryCount: qualifying.length,
    totalLabeledSessions,
    perCategory: rows,
  };
};

interface LabeledMember {
  sessionId: string;
  categoryId: string;
  userMsg: string;
  aiMsg: string;
}

/** Same bound/ordering as `classification.centroid.ts`'s `getCategoryMemberSessionTexts`, but keeping each row's session id — needed to do leave-one-out per session. */
const getQualifyingLabeledMembers = (categoryIds: string[]): LabeledMember[] => {
  const db = getDb();
  const placeholders = categoryIds.map(() => '?').join(',');
  const sessionRows = db
    .prepare(
      `
      SELECT s.id AS id, s.category_id AS categoryId
      FROM sessions s
      JOIN (SELECT session_id, MAX(created_at) AS last_activity FROM messages GROUP BY session_id) m
        ON m.session_id = s.id
      WHERE s.category_id IN (${placeholders})
      ORDER BY m.last_activity DESC
    `,
    )
    .all(...categoryIds) as Array<{ id: string; categoryId: string }>;

  // Bound to CATEGORY_CENTROID_MAX_MEMBERS most-recently-active PER category, same as a real rebuild.
  const perCategoryCount = new Map<string, number>();
  const bounded = sessionRows.filter((r) => {
    const n = perCategoryCount.get(r.categoryId) ?? 0;
    if (n >= CATEGORY_CENTROID_MAX_MEMBERS) return false;
    perCategoryCount.set(r.categoryId, n + 1);
    return true;
  });

  const userStmt = db.prepare("SELECT content FROM messages WHERE session_id = ? AND role = 'user' ORDER BY created_at ASC LIMIT 1");
  const aiStmt = db.prepare("SELECT content FROM messages WHERE session_id = ? AND role = 'assistant' ORDER BY created_at ASC LIMIT 1");
  return bounded
    .map((r) => ({
      sessionId: r.id,
      categoryId: r.categoryId,
      userMsg: (userStmt.get(r.id) as { content: string } | undefined)?.content ?? '',
      aiMsg: (aiStmt.get(r.id) as { content: string } | undefined)?.content ?? '',
    }))
    .filter((m) => m.userMsg !== '' || m.aiMsg !== '');
};

const percentile = (values: number[], p: number): number => {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.floor(p * (sorted.length - 1))));
  return sorted[idx];
};

interface ScoredSession {
  bestCategoryId: string;
  bestScore: number;
  secondScore: number | null;
  correctCategoryId: string;
}

const evaluate = (scored: ScoredSession[], floor: number, margin: number): { correct: number; wrong: number; skipped: number } => {
  let correct = 0;
  let wrong = 0;
  for (const s of scored) {
    const actualMargin = s.secondScore === null ? Infinity : s.bestScore - s.secondScore;
    const assigned = s.bestScore >= floor && actualMargin >= margin;
    if (!assigned) continue;
    if (s.bestCategoryId === s.correctCategoryId) correct++;
    else wrong++;
  }
  return { correct, wrong, skipped: scored.length - correct - wrong };
};

export interface CalibrationResult {
  proposedThreshold: number;
  proposedMargin: number;
  sampleSize: number;
  current: { correct: number; wrong: number; skipped: number };
  proposed: { correct: number; wrong: number; skipped: number };
}

export type CalibrationOutcome = { eligible: true; result: CalibrationResult } | { eligible: false };

/**
 * Read-only calibration test: never calls `ensureCategoryEmbeddings`, `rebuildCategoryCentroid`,
 * or any `fold*`/`commit*` — every category centroid used here is a fresh, in-memory sum (seed +
 * members, built the same way a real rebuild would), never the stored `categories.embedding`.
 * That sidesteps both hazards of touching the stored sum directly: the query/passage prefix
 * asymmetry, and the `CATEGORY_CENTROID_MAX_MEMBERS` cap silently dropping an old member — here
 * every member vector is held individually, so leave-one-out is an exact in-memory subtraction.
 *
 * Methodology: labels are the sessions already sitting in a qualifying active category. For each,
 * score it against every qualifying category with ITS OWN category's centroid rebuilt minus
 * itself (leave-one-out) — otherwise a session would always win its own category by having
 * contributed to it. There are no negative examples (every label is a "should classify"
 * session), so the floor is calibrated as a low percentile of good matches' own-category score
 * (reject at most `CALIBRATION_FLOOR_PERCENTILE` of them), while the margin is chosen from the
 * observed best/runner-up gaps to maximize `correct - CALIBRATION_WRONG_PENALTY * wrong`.
 */
export const runCalibration = async (resolved: ResolvedEmbeddings, currentFloor: number, currentMargin: number): Promise<CalibrationOutcome> => {
  const eligibility = checkCalibrationEligibility();
  if (!eligibility.eligible) return { eligible: false };

  const db = getDb();
  const categoryIds = eligibility.perCategory
    .filter((r) => r.count >= CALIBRATION_MIN_SESSIONS_PER_CATEGORY)
    .map((r) => r.categoryId);
  const categoryRows = db
    .prepare(`SELECT id, name, description FROM categories WHERE id IN (${categoryIds.map(() => '?').join(',')})`)
    .all(...categoryIds) as Array<{ id: string; name: string; description: string }>;

  const members = getQualifyingLabeledMembers(categoryIds);
  const membersByCategory = new Map<string, LabeledMember[]>();
  for (const m of members) membersByCategory.set(m.categoryId, [...(membersByCategory.get(m.categoryId) ?? []), m]);

  // One batch: category seeds ('passage'), every member AS a centroid member ('passage'), and —
  // ONLY for an E5 model, where the prefix actually changes the text — every member AGAIN as the
  // session being tested ('query'). Every other model embeds 'query:'/'passage:'-prefixed text
  // identically, so a non-E5 run skips that second pass entirely (half the embed cost).
  const e5 = isE5Model(resolved.key);
  const seedTexts = withE5Prefix(resolved.key, 'passage', categoryRows.map((c) => categoryEmbeddingText(c.name, c.description)));
  const memberPassageTexts = withE5Prefix(resolved.key, 'passage', members.map((m) => sessionEmbeddingText(m.userMsg, m.aiMsg)));
  const memberQueryTexts = e5 ? withE5Prefix(resolved.key, 'query', members.map((m) => sessionEmbeddingText(m.userMsg, m.aiMsg))) : [];
  // Chunked — neither embeddings backend batches internally (`embedTexts`/`embedTextsLocal` send
  // whatever array they're given in one call), and this one can run into the thousands
  // (categories + up to 2x members), well past what an OpenAI-compatible endpoint accepts per request.
  const allVectors = await embedInBatches(resolved, [...seedTexts, ...memberPassageTexts, ...memberQueryTexts]);

  const seedVectors = allVectors.slice(0, categoryRows.length);
  const memberPassageVectors = allVectors.slice(categoryRows.length, categoryRows.length + members.length);
  const memberQueryVectors = e5 ? allVectors.slice(categoryRows.length + members.length) : memberPassageVectors;

  const seedVectorById = new Map(categoryRows.map((c, i) => [c.id, seedVectors[i]]));
  const passageVectorBySession = new Map(members.map((m, i) => [m.sessionId, memberPassageVectors[i]]));
  const queryVectorBySession = new Map(members.map((m, i) => [m.sessionId, memberQueryVectors[i]]));

  // Full (all-members-included) raw sum per category, normalized ONCE here — the common case
  // (every category except the member's own) reuses it as-is; only the member's own category
  // needs a fresh leave-one-out subtract + re-normalize, inside the loop below. Without this, the
  // loop would re-normalize every category for every member (members × categories allocations —
  // at the data-size cap, on the order of 500k `Float32Array`s, synchronously on the main process).
  const fullSumByCategory = new Map(
    categoryRows.map((c) => [
      c.id,
      sumVectors([mustGet(seedVectorById, c.id), ...(membersByCategory.get(c.id) ?? []).map((m) => mustGet(passageVectorBySession, m.sessionId))]),
    ]),
  );
  const normalizedFullByCategory = new Map(categoryRows.map((c) => [c.id, { id: c.id, embedding: normalizeVector(mustGet(fullSumByCategory, c.id)) }]));

  const scored: ScoredSession[] = [];
  for (const m of members) {
    const ownLeaveOneOut: ClassifiableCategory = {
      id: m.categoryId,
      embedding: normalizeVector(subtract(mustGet(fullSumByCategory, m.categoryId), mustGet(passageVectorBySession, m.sessionId))),
    };
    const candidates: ClassifiableCategory[] = categoryRows.map((c) => (c.id === m.categoryId ? ownLeaveOneOut : mustGet(normalizedFullByCategory, c.id)));
    const ranked = scoreCategories(mustGet(queryVectorBySession, m.sessionId), candidates);
    const [best, second] = ranked;
    scored.push({ bestCategoryId: best.categoryId, bestScore: best.score, secondScore: second?.score ?? null, correctCategoryId: m.categoryId });
  }

  const goodScores = scored.filter((s) => s.bestCategoryId === s.correctCategoryId).map((s) => s.bestScore);
  const proposedThreshold = percentile(goodScores.length > 0 ? goodScores : scored.map((s) => s.bestScore), CALIBRATION_FLOOR_PERCENTILE);

  const marginCandidates = new Set<number>([0]);
  for (const s of scored) {
    if (s.bestScore >= proposedThreshold && s.secondScore !== null) marginCandidates.add(s.bestScore - s.secondScore);
  }

  let proposedMargin = 0;
  let bestObjective = -Infinity;
  for (const m of [...marginCandidates].sort((a, b) => a - b)) {
    const { correct, wrong } = evaluate(scored, proposedThreshold, m);
    const objective = correct - CALIBRATION_WRONG_PENALTY * wrong;
    // >= (not >) so later, LARGER margin values win ties — safer default.
    if (objective >= bestObjective) {
      bestObjective = objective;
      proposedMargin = m;
    }
  }

  return {
    eligible: true,
    result: {
      // Rounded for display/storage only — `proposed` below is evaluated against the PRECISE
      // values, so the reported correct/wrong/skipped counts stay exact; rounding a threshold
      // around e.g. 0.897 or a margin around 0.0055 to this many decimals can't flip a real
      // decision boundary in practice, and a 16-digit float in the Settings field helps no one.
      proposedThreshold: round(proposedThreshold, 3),
      proposedMargin: round(proposedMargin, 4),
      sampleSize: scored.length,
      current: evaluate(scored, currentFloor, currentMargin),
      proposed: evaluate(scored, proposedThreshold, proposedMargin),
    },
  };
};

/** Every call site here looks up a key it just inserted itself — a miss means a real bug, not a user-reachable state. */
const mustGet = <K, V>(map: Map<K, V>, key: K): V => {
  const value = map.get(key);
  if (value === undefined) throw new Error(`matchCalibration: expected key ${String(key)} to be present`);
  return value;
};

const embedInBatches = async (resolved: ResolvedEmbeddings, texts: string[]): Promise<Float32Array[]> => {
  const out: Float32Array[] = [];
  for (let i = 0; i < texts.length; i += CALIBRATION_EMBED_BATCH_SIZE) {
    out.push(...(await resolved.embed(texts.slice(i, i + CALIBRATION_EMBED_BATCH_SIZE))));
  }
  return out;
};

const round = (value: number, decimals: number): number => {
  const factor = 10 ** decimals;
  return Math.round(value * factor) / factor;
};

const subtract = (a: Float32Array, b: Float32Array): Float32Array => {
  const out = new Float32Array(a.length);
  for (let i = 0; i < a.length; i++) out[i] = a[i] - b[i];
  return out;
};
