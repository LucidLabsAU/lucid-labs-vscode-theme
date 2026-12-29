# Lucid Labs VS Code Theme Factory

Monorepo that generates multiple branded VS Code colour themes from shared templates. Each brand defines a colour palette; templates define the full theme structure with `{{role}}` placeholders; the generator substitutes colours to produce final theme JSON files.

> **Precedence**: Inherits global (`~/.claude/CLAUDE.md`), workspace (`~/Documents/GitHub/CLAUDE.md`), and org (`LucidLabsAU/CLAUDE.md`). This file owns only repo-specific concerns.

## Commands

```bash
# Generate all theme files from templates + brand configs
npm run generate

# Generate a single brand
node scripts/generate.js --brand lucid-labs

# Lint all generated themes
npm run lint

# Unit tests (single file: node --test scripts/test/jsonc.test.js) and WCAG contrast audit
npm test
node scripts/check-contrast.js

# Bump every extension's version + changelog in one pass (for template/brand releases)
npm run bump -- --minor -m "What changed"

# Package all extensions
npm run package:all

# Package a single extension
cd extensions/lucid-labs && npx vsce package

# Map colours a newer VS Code added or removed, then regenerate and bump (runs weekly in CI)
npm run sync:registry
```

`@vscode/vsce` is a devDependency: run `npm install` once.

## Architecture

```text
brands/<name>/brand.json      → Colour palette (semantic roles per dark/light variant)
templates/base-dark.jsonc      → Dark theme template with {{role}} placeholders
templates/base-light.jsonc     → Light theme template with {{role}} placeholders
scripts/generate.js            → Substitutes brand colours into templates → JSON
extensions/<name>/themes/      → Generated theme files (committed)
extensions/<name>/package.json → VS Code extension manifest
```

### Key files

- **Brand configs**: `brands/*/brand.json` — ~40 semantic colour roles per variant (background, foreground, accent, keyword, string, function, etc.)
- **Templates**: `templates/base-*.jsonc` — 1010 UI colour keys (full VS Code 1.151 colour registry), 55 tokenColor entries, 15 semantic tokens with `{{role}}` placeholders
- **Copilot Instructions**: `.github/copilot-instructions.md` — full guide for AI agents to create new brand themes
- **Generator**: `scripts/generate.js` — supports `{{role}}`, `{{role}}XX` (alpha suffix), `{{a|b|c}}` (fallback chains)
- **Linter**: `scripts/lint-themes.js` — checks for deprecated properties, comments, and missing transparency
- **CI/CD**: `.github/workflows/auto-publish.yml` — sequential publish with change detection, Marketplace Trusted Publishing (`vsce publish --oidc`, no PAT)

### Current brands

Versions are the `version` field in each `extensions/<slug>/package.json` — never duplicate them here.

| Brand | Extension ID |
|-------|-------------|
| Lucid Labs | `lucidlabs.lucid-labs-theme` |
| CHARLI Health | `lucidlabs.charli-health-theme` |
| Perfection Fresh | `lucidlabs.perfection-fresh-theme` |
| Australian Food & Fibre | `lucidlabs.australian-food-fibre-theme` |
| Banjo Loans | `lucidlabs.banjo-loans-theme` |
| Progenesis | `lucidlabs.progenesis-theme` |
| Queensland | `lucidlabs.queensland-theme` |
| New South Wales | `lucidlabs.new-south-wales-theme` |
| Victoria | `lucidlabs.victoria-theme` |
| Tasmania | `lucidlabs.tasmania-theme` |
| South Australia | `lucidlabs.south-australia-theme` |
| Western Australia | `lucidlabs.western-australia-theme` |
| Northern Territory | `lucidlabs.northern-territory-theme` |
| ACT | `lucidlabs.act-theme` |
| Pax8 (suite: everyday + Beyond 2027 Sydney/San Diego/Madrid) | `lucidlabs.pax8-theme` |
| CyberMattLee (variants: Matt Lee Full Beard / Matt Lee Shaved) | `lucidlabs.cybermattlee-theme` |
| Draffin Street Furniture | `lucidlabs.draffin-theme` |

## Repo-specific gotchas

- **The repo updates itself**: `.github/workflows/registry-sync.yml` runs weekly, maps new VS Code colours, then merges and publishes with no review. Dependabot PRs merge once the CI gates pass. Failures of the sync or a publish open an issue.
- **Mapping a new colour by hand**: add it to `scripts/registry-overrides.json` before the sync first sees it, or edit the templates afterwards. The sync never changes a key the templates already have, unless VS Code removes or deprecates it.
- **gh-aw is the one manual upgrade**: `gh extension upgrade aw && gh aw upgrade --no-agent --no-skill`. `GITHUB_TOKEN` cannot push workflow files, so CI cannot do it.
- **Husky pre-commit hook** runs `npm run generate && npm run lint && npm test` to ensure generated themes are always up-to-date and valid.
- **gh-aw workflows**: `.github/workflows/*.lock.yml` are compiled from the sibling `*.md` (auto-brand-theme, ci-failure-fix, continuous-docs). Edit the `.md`, then run `gh aw compile`; never hand-edit the lock files.
- **Adding a new brand**: create `brands/<name>/brand.json` with palette mapped to semantic roles, add `brands/<name>/icon.png` (256x256 PNG) and `brands/<name>/README.md`, create `extensions/<name>/{package.json,.vscodeignore,CHANGELOG.md}` (`LICENSE` is auto-copied), then run `npm run generate`. The brand/extension directory name is the slug; the npm `name` may differ (e.g. `charli` → `charli-health-theme`).
- **Release flow**: bump version in `extensions/<name>/package.json` and update `CHANGELOG.md`, push to `main`. Auto-publish workflow detects changed extensions and publishes to the marketplace via Trusted Publishing (GitHub OIDC, no stored PAT). Manual dispatch (`workflow_dispatch`) publishes all extensions. Already-published versions skip gracefully.
- **Template/brand releases need version bumps**: a `templates/` or `brands/` change triggers a publish of ALL extensions, but any extension whose version already exists on the marketplace is skipped — the change ships nowhere without bumps. Run `npm run bump -- --minor -m "..."` first; the workflow emits a warning if a template-triggered run published nothing.
- **CI drift gate**: `.github/workflows/ci.yml` regenerates themes and fails if the committed output differs — pre-commit hooks can be skipped, CI cannot.
