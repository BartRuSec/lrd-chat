export interface CategoryRow {
  id: string;
  name: string;
  sort_order: number;
  /** Persisted collapse state (schema v12): 0 = expanded, 1 = collapsed. */
  collapsed: number;
  /** Optional extra classification signal (schema v5). */
  description: string;
  /** Whether this category participates in auto-classification (schema v5; renamed from filter_active). */
  auto_classify_active: number;
  /** Cached embedding vector (schema v5) — Float32Array bytes, NULL = not yet computed. */
  embedding: Buffer | null;
  /** The embedding source `embedding` was computed with — `"local:<modelId>"`/`"api:<modelId>"`; a mismatch (model OR provider switched in Settings) invalidates it. */
  embedding_model: string | null;
  /** How many vectors are folded into `embedding` (the seed always counts as 1) — schema v6. Denominator for the running-mean fold. */
  embedding_count: number;
  created_at: number;
  updated_at: number;
}
