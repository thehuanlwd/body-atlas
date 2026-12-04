# Body Atlas

**An open-source layered 2D SVG human body: skin, muscle, skeleton, organs and circulation, down to every single bone, muscle and organ. Plus a workflow that lets anyone, with the help of an AI agent, produce more parts.**

Kiroween 2026 · Category: **Frankenstein**

## Live demo

| | |
| --- | --- |
| [Home](https://thehuanlwd.github.io/body-atlas/) | Entry page |
| [SVG Studio](https://thehuanlwd.github.io/body-atlas/tools/svg-studio/) | Layer tree, 8-way gizmo, TPS anchors and M×N lattice warping for skeleton, organs and muscles. Read-only on the hosted site; run it locally to save. English / Chinese, picked from your browser language. |
| [Body Shape demo](https://thehuanlwd.github.io/body-atlas/apps/demo/index.html) | The web SDK in action: toggle layers on demand, reshape the body in real time (height, weight, shoulders, hips, leg length, muscle tone). |
| [Ghoul Hospital](https://thehuanlwd.github.io/body-atlas/apps/ghoul-hospital/index.html) | A small organ-swap game on the same SDK: take a job, unzip the patient, swap parts, sew them shut and throw the switch. Early prototype, best on desktop with a mouse. |

## Why "Frankenstein"

The project stitches together parts that were never meant to go together:

- An image-generation model whose colour-coded masks drive part cutting
- Bitmap-to-SVG vectorization and geometry clean-up (contour tracing, Bézier fitting)
- An open-source muscle topology, warped with thin-plate splines (TPS) onto our own body outline
- A zero-dependency Node.js build pipeline and an on-demand web SDK with real-time blend-shape morphing
- Kiro specs, steering and hooks driving the whole development process

## What is in the box

- **Assets.** Male and female bodies, each with 17 skin regions, 23 muscle groups, 18 bones, 12 organs and 6 facial openings (14 organ SVGs in total, some are gender-specific), all in one `viewBox="0 0 560 920"`. Organs are independent closed SVGs ordered by a z-order table.
- **Web SDK** (`packages/body-atlas-core`). Loads only the layers you ask for, emits hover/select events, accepts external state (colors, pulses) from a game, and morphs the body with six parameters. Types in `types.d.ts`.
- **Build pipeline** (`pipeline/`). Bakes the TPS-warped muscles, compiles organ transforms, splits assets per gender and layer, and validates the result against a contract.
- **SVG Studio** (`tools/svg-studio`). The visual editor used to align and warp parts, with automatic version snapshots and rollback.
- **AI asset workflow** (`scripts/lib`). Upload a colour-coded mask, get closed SVG paths normalised to the standard viewBox, preview them on the body, version them and rebuild. See `docs/svg-asset-workflow.md`. The image-generation step itself is done by your own agent or image model; this repo does not call any image API.
- **Ghoul Hospital** (`apps/ghoul-hospital`). An experimental organ-swap game built on the assets. Early prototype.

## Repository layout

```
body-atlas/
├── .kiro/                       # Kiro: specs / steering / hooks
├── assets-src/                  # Single source of truth (SVG + geometry + alignment params)
│   ├── shared/defs.svg
│   ├── body/{male,female}.json  # Outline, line art, three-region zoning
│   ├── layers/{skin,flesh,skeleton,organs,orifices}/
│   ├── morph/                   # Body-shape morph targets
│   └── align/                   # Editor-exported alignment params and version backups
├── pipeline/                    # Zero-dependency Node.js build
│   ├── build-assets.mjs
│   ├── build-morph-targets.mjs
│   └── validate-assets.mjs
├── packages/
│   ├── body-atlas-assets/       # Build output (do not edit by hand)
│   └── body-atlas-core/         # Web SDK
├── tools/                       # svg-studio, shared helpers, per-layer align tools
├── apps/                        # demo (SDK + body shape), ghoul-hospital (game)
├── scripts/dev-server.mjs       # Local server with /api/save-align and version rollback
└── docs/                        # Workflow and integration docs
```

## Quick start

Node.js `>= 18`, no `npm install` needed.

```sh
npm run build                 # build and validate assets into packages/body-atlas-assets/
node scripts/dev-server.mjs   # http://127.0.0.1:5173 (editor saves, versions and jobs work here)
```

Then open `http://127.0.0.1:5173/tools/svg-studio/` or `http://127.0.0.1:5173/apps/demo/index.html`.

Load only what you need, for example outline + skin + skeleton (about 160 KB for one gender):

```js
const manifest = await fetch('/assets/manifest.json').then(r => r.json());
const gender = 'female';
const [base, skin, skeleton] = await Promise.all([
  fetch(`/assets/${manifest.assets[gender].base.path}`).then(r => r.json()),
  fetch(`/assets/${manifest.assets[gender].skin.path}`).then(r => r.json()),
  fetch(`/assets/${manifest.assets[gender].skeleton.path}`).then(r => r.json()),
]);
```

Tests:

```sh
node --test tools/svg-studio/*.test.mjs   # editor logic
npm run test:ghoul                        # game logic
```

## Roadmap: online AI asset workflow

Turn the workflow into a website: type a part name, an agent produces a reference image and a colour-coded mask, the site cuts and vectorizes it, stores it in the version library and previews it on the body. Later: realistic and minimal styles, SDK and API, optional data integration. See `.kiro/specs/ai-asset-workflow/`.

## Built with Kiro

- `.kiro/steering/`: product positioning, directory and ID conventions, technical constraints.
- `.kiro/specs/`: requirements, design and task breakdown for the AI asset workflow and for the Ghoul Hospital game.
- `.kiro/hooks/`: saving a source asset under `assets-src/` rebuilds and validates the whole package.

A write-up of how each part was used is in [`docs/devpost-kiro-usage.md`](docs/devpost-kiro-usage.md).

## Third-party

The initial muscle-layer SVGs come from [suryamolly/muscle_mapper](https://github.com/suryamolly/muscle_mapper) (MIT). In this project they are TPS-mapped to our outline, clipped and hand-adjusted. See [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).

## License

MIT, see [LICENSE](LICENSE).
