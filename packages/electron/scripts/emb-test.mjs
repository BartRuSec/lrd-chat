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
// only (the model must already be downloaded via Settings); scoring math
// mirrors `packages/electron/src/db/embeddingClassifier.ts` — keep in sync
// if that decision rule ever changes.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '..', '..', '..');

const { EMBEDDING_MATCH_FLOOR, EMBEDDING_MATCH_MARGIN, DEFAULT_LOCAL_EMBEDDING_MODEL_ID } = await import(
  path.join(repoRoot, 'packages/shared/src/constants.ts')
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

function decodeEmbedding(blob) {
  if (!blob) return null;
  return new Float32Array(blob.buffer, blob.byteOffset, blob.byteLength / Float32Array.BYTES_PER_ELEMENT);
}
function normalize(vec) {
  let norm = 0;
  for (const v of vec) norm += v * v;
  norm = Math.sqrt(norm);
  return norm === 0 ? vec : Float32Array.from(vec, (v) => v / norm);
}
function cosineSimilarity(a, b) {
  let sum = 0;
  for (let i = 0; i < a.length; i++) sum += a[i] * b[i];
  return sum;
}
function firstExchangeText(sessionId) {
  const userMsg = db.prepare("SELECT content FROM messages WHERE session_id = ? AND role = 'user' ORDER BY created_at ASC LIMIT 1").get(sessionId)?.content ?? '';
  const aiMsg = db.prepare("SELECT content FROM messages WHERE session_id = ? AND role = 'assistant' ORDER BY created_at ASC LIMIT 1").get(sessionId)?.content ?? '';
  return `User: ${userMsg}\nAssistant: ${aiMsg}`.slice(0, 1500);
}
const isE5Model = (id) => /^Xenova\/multilingual-e5-/.test(id);
const withE5Prefix = (kind, text) => (isE5Model(modelId) ? `${kind}: ${text}` : text);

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

for (const session of sessions) {
  const text = firstExchangeText(session.id);
  console.log(`\n${'='.repeat(70)}`);
  console.log(`Session: "${session.name}"  (category: ${session.category_id ?? '— none, on root —'})`);
  console.log(text.slice(0, 200) + (text.length > 200 ? '…' : ''));

  const [vector] = await embed([withE5Prefix('query', text)]);
  const ranked = categories
    .map((cat) => {
      const raw = decodeEmbedding(cat.embedding);
      if (!raw) return { name: cat.name, score: null, note: 'no embedding yet' };
      if (cat.embedding_model && cat.embedding_model !== `local:${modelId}`) {
        return { name: cat.name, score: null, note: `embedded with ${cat.embedding_model}, not local:${modelId}` };
      }
      return { name: cat.name, score: cosineSimilarity(vector, normalize(raw)) };
    })
    .sort((a, b) => (b.score ?? -1) - (a.score ?? -1));

  console.log('');
  for (const r of ranked) {
    console.log(r.score === null ? `  ${r.name.padEnd(24)} — ${r.note}` : `  ${r.name.padEnd(24)} score=${r.score.toFixed(4)}`);
  }

  const scored = ranked.filter((r) => r.score !== null);
  const [best, second] = scored;
  if (!best) {
    console.log('\n-> no classifiable category available');
    continue;
  }
  const margin = second ? best.score - second.score : Infinity;
  const assign = best.score >= EMBEDDING_MATCH_FLOOR && margin >= EMBEDDING_MATCH_MARGIN;
  console.log(`\n-> best=${best.name} margin=${margin.toFixed(4)}  ${assign ? `ASSIGN to ${best.name}` : 'no-match (stays on root)'}`);
}
process.exit(0);
