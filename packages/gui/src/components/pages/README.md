# pages

Top-level screens. This app has exactly one page: **`src/App.tsx`** (kept at the
renderer root by project convention — it is the Vite entry-graph page and wires
`stores/`, `hooks/` and `theme`, so moving it two levels down would churn every
store/hook/theme relative import for zero user-facing benefit). It is documented
here rather than moved.

See `packages/gui/COMPONENTS.md` for the full component catalog.
