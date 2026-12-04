# How Body Atlas was built with Kiro

Draft text for the Devpost "How did you use Kiro" field. Everything below can be checked in this repository.

## The project in two sentences

Body Atlas is an open-source layered 2D SVG human body (skin, muscle, skeleton, organs, circulation) with a zero-dependency web SDK, a visual editor and a workflow for adding new parts with the help of an AI agent. The category is Frankenstein because the project stitches together an image-generation model, bitmap-to-SVG vectorization, an open-source muscle topology warped with thin-plate splines, and a Node.js build pipeline.

Live: https://thehuanlwd.github.io/body-atlas/ · Source: https://github.com/thehuanlwd/body-atlas

## Steering: rules the agent could not forget

Three files in `.kiro/steering/` are loaded into every session:

- `product.md`: what the project is, the five layers, the contest constraints, and the rule that `assets-src/` is the only source of truth.
- `structure.md`: directory responsibilities, the `viewBox="0 0 560 920"` convention, naming rules (lowercase pinyin or English, no spaces), and "run `npm run build` after changing `assets-src/`".
- `tech.md`: Node >= 18, ES modules, zero npm dependencies, vanilla HTML/CSS/JS, path-traversal rules for server APIs (`path.basename` plus a whitelist), API keys only in environment variables, and "never loosen `validate-assets.mjs` to make a check pass; fix the asset instead".

The practical effect: generated code kept the zero-dependency rule, never edited build output in `packages/body-atlas-assets/`, and the server routes validate their input the same way every time.

## Hook: build and validate on every asset save

`.kiro/hooks/build-on-asset-save.json` fires on file save for any `assets-src/**/*.svg|json` and runs `npm run build`, which rebuilds the package and runs the contract validator. A bad edit to a bone, an organ or an alignment file shows up seconds after saving, not at release time.

## Specs: two features designed before they were coded

| Spec | Size | What it drove |
| --- | --- | --- |
| `ai-asset-workflow` | 6 requirements, design, 6 task groups | The mask-to-SVG vectorizer (`scripts/lib/vectorize.mjs`), version snapshots and rollback (`versions.mjs`), the jobs API with input validation (`jobs.mjs`), the build gate (`build.mjs`) and the Studio panels for jobs, alignment preview and versions. |
| `clocktower-lab-game` (Ghoul Hospital) | 28 requirements, a long design document, task list | A game whose logic layer is pure functions (RNG, geometry, zipper, phase machine, physics, scoring, session) with 210 tests, kept apart from the DOM layer. |

Requirements are written as acceptance criteria ("WHEN ... THEN the system SHALL ..."), and the task lists point back to requirement numbers. For the vectorizer and the version store, the specs asked for property-based tests, so we have property tests for "every output path is closed and inside the viewBox" and "the number of versions never decreases across any sequence of saves and rollbacks". The game has its own small property-test helper with reproducible seeds.

## Conversation: where specs stopped and iteration took over

The game's feel (camera zoom, picking up instruments, snapping parts back, the fridge, the wrench that straightens a crooked part) was tuned by conversation: describe what feels wrong, change it, look at it in a headless browser, repeat. The last stretch of the project was done the same way: a static-hosting fix for SVG Studio, tab navigation, a full English/Chinese interface, and a shared i18n engine, each checked by driving a real browser against the hosted site.

## What we would tell another Kiro user

- Put the "do not" rules in steering (never edit build output, never loosen the validator). They are the rules that save the most time.
- A save hook that runs the whole build is cheap and catches contract breaks early.
- Specs paid off for logic with clear invariants (vectorizer, versions, game rules). They paid off less for visual feel, which needed fast hands-on iteration.

## Honest status

- The AI image-generation step is not built into the site. The workflow accepts a colour-coded mask produced by your own agent or image model and does the cutting, vectorizing, versioning, preview and build.
- The hosted SVG Studio is read-only. Saving, versions and jobs need the local dev server (`node scripts/dev-server.mjs`).
- Ghoul Hospital is an early prototype and is not linked from the home page.
