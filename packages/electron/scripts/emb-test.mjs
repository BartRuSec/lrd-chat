// Manual diagnostic tool — NOT wired into the app. Scores one or more real
// sessions (by name, case-insensitive substring match) against every active
// category's REAL stored centroid, using the app's actual local embeddings
// model and the actual production FLOOR/MARGIN decision rule.
//
// Usage: pnpm emb:test "<session name or substring>" [modelId]
//   pnpm emb:test "Nocne ataki"
//   pnpm emb:test "Nocne ataki" Xenova/multilingual-e5-base
//
// Reads the REAL app database read-only — never writes to it. Local mode
// only (the model must already be downloaded via Settings). Scoring/decision
// logic is imported straight from `classification/embeddingClassifier.ts`
// (pure functions, no Electron/DB dependency) instead of being duplicated
// here, so this script can never drift from the production decision rule.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { register } from 'node:module';
import { DatabaseSync } from 'node:sqlite';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '..', '..', '..');

// `embeddingClassifier.ts` imports `@lrd-chat/shared/constants` — a tsconfig-only alias plain Node
// can't resolve on its own. See `emb-test-loader.mjs`.
register(new URL('./emb-test-loader.mjs', import.meta.url));

const { EMBEDDING_MATCH_FLOOR, EMBEDDING_MATCH_MARGIN, DEFAULT_LOCAL_EMBEDDING_MODEL_ID } = await import(
  path.join(repoRoot, 'packages/shared/src/constants.ts')
);
const { normalizeVector, scoreCategories, pickBestCategory, sessionEmbeddingText, withE5Prefix } = await import(
  path.join(repoRoot, 'packages/electron/src/classification/embeddingClassifier.ts')
);

const query = process.argv[2];
const modelId = process.argv[3] ?? DEFAULT_LOCAL_EMBEDDING_MODEL_ID;
if (!query) {
  console.error('Usage: pnpm emb:test "<session name or substring>" [modelId]');
  process.exit(1);
}

function userDataDir() {
  const { productName } = JSON.parse(fs.readFileSync(path.join(repoRoot, 'package.json'), 'utf8'));
  switch (process.platform) {
    case 'darwin':
      return path.join(os.homedir(), 'Library', 'Application Support', productName);
    case 'win32':
      return path.join(process.env.APPDATA ?? path.join(os.homedir(), 'AppData', 'Roaming'), productName);
    default:
      return path.join(process.env.XDG_CONFIG_HOME ?? path.join(os.homedir(), '.config'), productName);
  }
}

const dataDir = userDataDir();
const dbPath = path.join(dataDir, 'lrd-chat.db');
if (!fs.existsSync(dbPath)) {
  console.error(`No app database found at ${dbPath} — has the app been run at least once?`);
  process.exit(1);
}
const db = new DatabaseSync(dbPath, { readOnly: true });

// Kept local — pulling in `classification/categoryCentroid.ts` just for this 4-line BLOB codec
// would drag in `db.ts`, which imports `electron` and fails to load under plain Node.
function decodeEmbedding(blob) {
  if (!blob) return null;
  return new Float32Array(blob.buffer, blob.byteOffset, blob.byteLength / Float32Array.BYTES_PER_ELEMENT);
}
function firstExchange(sessionId) {
  const userMsg = db.prepare("SELECT content FROM messages WHERE session_id = ? AND role = 'user' ORDER BY created_at ASC LIMIT 1").get(sessionId)?.content ?? '';
  const aiMsg = db.prepare("SELECT content FROM messages WHERE session_id = ? AND role = 'assistant' ORDER BY created_at ASC LIMIT 1").get(sessionId)?.content ?? '';
  return { userMsg, aiMsg };
}
// Matches `embedding_model`'s stored format ('local:<modelId>') so `withE5Prefix`'s `isE5Model` check lines up.
const resolvedKey = `local:${modelId}`;

const sessions = db
  .prepare('SELECT id, name, category_id FROM sessions WHERE name LIKE ? ORDER BY created_at DESC')
  .all(`%${query}%`);
if (sessions.length === 0) {
  console.error(`No session found matching "${query}"`);
  process.exit(1);
}

const categories = db
  .prepare('SELECT id, name, embedding, embedding_model FROM categories WHERE auto_classify_active = 1 ORDER BY sort_order')
  .all();

console.log(`Model: ${modelId}  (device: cpu)`);
console.log(`Floor: ${EMBEDDING_MATCH_FLOOR}  Margin: ${EMBEDDING_MATCH_MARGIN}`);
console.log(`Loading pipeline...`);
const { pipeline, env } = await import('@huggingface/transformers');
env.cacheDir = path.join(dataDir, 'models');
const extractor = await pipeline('feature-extraction', modelId, { device: 'cpu' });
async function embed(texts) {
  const output = await extractor(texts, { pooling: 'mean', normalize: true });
  const dim = output.dims[output.dims.length - 1];
  const data = output.data;
  return texts.map((_, i) => data.slice(i * dim, (i + 1) * dim));
}

const categoryNameById = new Map(categories.map((c) => [c.id, c.name]));

for (const session of sessions) {
  const { userMsg, aiMsg } = firstExchange(session.id);
  const text = sessionEmbeddingText(userMsg, aiMsg);
  console.log(`\n${'='.repeat(70)}`);
  console.log(`Session: "${session.name}"  (category: ${session.category_id ?? '— none, on root —'})`);
  console.log(text.slice(0, 200) + (text.length > 200 ? '…' : ''));

  const [vector] = await embed(withE5Prefix(resolvedKey, 'query', [text]));

  const skipped = categories.filter((cat) => !cat.embedding || (cat.embedding_model && cat.embedding_model !== resolvedKey));
  const classifiable = categories
    .filter((cat) => !skipped.includes(cat))
    .map((cat) => ({ id: cat.id, embedding: normalizeVector(decodeEmbedding(cat.embedding)) }));

  console.log('');
  for (const cat of skipped) {
    console.log(`  ${cat.name.padEnd(24)} — ${!cat.embedding ? 'no embedding yet' : `embedded with ${cat.embedding_model}, not ${resolvedKey}`}`);
  }
  const ranked = scoreCategories(vector, classifiable);
  for (const r of ranked) {
    console.log(`  ${categoryNameById.get(r.categoryId).padEnd(24)} score=${r.score.toFixed(4)}`);
  }

  const match = pickBestCategory(vector, classifiable, EMBEDDING_MATCH_FLOOR, EMBEDDING_MATCH_MARGIN);
  if (ranked.length === 0) {
    console.log('\n-> no classifiable category available');
    continue;
  }
  const [best, second] = ranked;
  const margin = second ? best.score - second.score : Infinity;
  console.log(`\n-> best=${categoryNameById.get(best.categoryId)} margin=${margin.toFixed(4)}  ${match ? `ASSIGN to ${categoryNameById.get(match.categoryId)}` : 'no-match (stays on root)'}`);
}
process.exit(0);
