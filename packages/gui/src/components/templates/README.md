# templates

Screen frames that compose organisms into a full page without owning business
logic. **Currently unused** in this app — the single screen is the `App` page
(`src/App.tsx`) plus the app-chrome strip in `layouts/`. If a second screen is
ever added, its frame (sidebar + top bar + content slots, no store reads) lands
here.

See `packages/gui/COMPONENTS.md` for the full component catalog.
