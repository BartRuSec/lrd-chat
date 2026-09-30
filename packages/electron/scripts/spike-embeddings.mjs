// Throwaway Phase-0 spike script — NOT wired into the app.
// Validates: (1) Xenova/multilingual-e5-small loads under device:'wasm',
// (2) progress_callback fires during download, (3) real cosine-similarity
// numbers for this app's actual category/session text shape, to recalibrate
// EMBEDDING_MATCH_FLOOR/_MARGIN. Run with: node scripts/spike-embeddings.mjs
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

// FINDING: even importing the "web" bundle directly does NOT force WASM —
// the library's own env detection (`apis.IS_NODE_ENV`) still swaps in
// onnxruntime-node internally whenever it detects Node (true for Electron's
// main process too), and "wasm" isn't even offered as a device in that case
// — only coreml/webgpu/cpu (all onnxruntime-node-backed). So there is no
// documented way to force pure onnxruntime-web/WASM from Node without
// patching the library (this is almost certainly WHY AnythingLLM forked
// it). Falling back to device: 'cpu' — same native-binding risk class as
// better-sqlite3, not avoided after all.
const { pipeline, env } = await import('@huggingface/transformers');
env.cacheDir = path.join(__dirname, '.spike-model-cache');

function cosineSimilarity(a, b) {
  let sum = 0;
  for (let i = 0; i < a.length; i++) sum += a[i] * b[i];
  return sum;
}

function normalize(vec) {
  let norm = 0;
  for (const v of vec) norm += v * v;
  norm = Math.sqrt(norm);
  return Float32Array.from(vec, (v) => v / norm);
}

async function main() {
  console.log('[spike] loading pipeline (device: wasm)...');
  const t0 = Date.now();
  const extractor = await pipeline('feature-extraction', 'Xenova/multilingual-e5-small', {
    device: 'cpu',
    progress_callback: (p) => {
      if (p.status === 'progress') {
        console.log(`[spike:progress] ${p.file} ${Math.round(p.progress ?? 0)}% (${p.loaded}/${p.total})`);
      } else {
        console.log(`[spike:progress] status=${p.status} file=${p.file ?? ''}`);
      }
    },
  });
  console.log(`[spike] pipeline loaded in ${Date.now() - t0}ms`);

  const texts = {
    gmailCategory:
      'query: Chats about: Gmail. Wiadomości email, ostatnie wyszukania mojej skrzynki odbiorczej email',
    emailSession:
      'query: User: Podsumuj najważniejsze wiadomości email z ostatniego tygodnia\nAssistant: Oto podsumowanie najważniejszych wiadomości z Twojej skrzynki odbiorczej za ostatni tydzień...',
    cryptoSession:
      'query: User: Jaka jest aktualna cena BTC i ETH, czy warto teraz kupować?\nAssistant: Obecna cena Bitcoina wynosi około...',
    politicsSession:
      'query: User: Co się dzieje ostatnio w wojnie na Ukrainie, jakie są najnowsze wiadomości od premiera?\nAssistant: Ostatnie wydarzenia obejmują...',
  };

  const embeddings = {};
  for (const [key, text] of Object.entries(texts)) {
    const output = await extractor(text, { pooling: 'mean', normalize: false });
    embeddings[key] = normalize(Array.from(output.data));
    console.log(`[spike] embedded "${key}" -> dim=${embeddings[key].length}`);
  }

  const matchScore = cosineSimilarity(embeddings.gmailCategory, embeddings.emailSession);
  const mismatchScoreCrypto = cosineSimilarity(embeddings.gmailCategory, embeddings.cryptoSession);
  const mismatchScorePolitics = cosineSimilarity(embeddings.gmailCategory, embeddings.politicsSession);

  console.log('\n[spike] === RESULTS ===');
  console.log(`Gmail-category vs matching email session (SHOULD be high): ${matchScore.toFixed(4)}`);
  console.log(`Gmail-category vs crypto session (SHOULD be low):          ${mismatchScoreCrypto.toFixed(4)}`);
  console.log(`Gmail-category vs politics session (SHOULD be low):        ${mismatchScorePolitics.toFixed(4)}`);
  console.log(`Margin (match - best mismatch): ${(matchScore - Math.max(mismatchScoreCrypto, mismatchScorePolitics)).toFixed(4)}`);
}

main().catch((err) => {
  console.error('[spike] FAILED:', err);
  process.exit(1);
});
