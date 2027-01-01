## v1.4.0 — 2027-01-01

### ✨ Features
- **action**: support --package, notes-sync, and gate verify in [#22](https://github.com/cutver/release-pr/pull/22) ([6d62582](https://github.com/cutver/release-pr/commit/6d62582e87ca71bf2d62a0b863cc32d59894775a)) by @Row0902

### 👥 Contributors
@Row0902

[Compare v1.3.0...v1.4.0](https://github.com/cutver/release-pr/compare/v1.3.0...v1.4.0)
## v1.3.0 — 2026-12-30

### ✨ Features
- **promote**: validate minimum cutver version before touching Git in [#19](https://github.com/cutver/release-pr/pull/19) ([6c5bb81](https://github.com/cutver/release-pr/commit/6c5bb8120efe8f2a8b9919f8d6daff7eae58de1e)) by @Row0902
- **plan**: consume releasable, tag_prefix, and notes_path from plan --json in [#18](https://github.com/cutver/release-pr/pull/18) ([ddd5f3e](https://github.com/cutver/release-pr/commit/ddd5f3e68b32cb763da03531f8d2c87186a18555)) by @Row0902
- **observability**: add step summary, warn on changelog fallback, and align label color in [#17](https://github.com/cutver/release-pr/pull/17) ([4d0d3d2](https://github.com/cutver/release-pr/commit/4d0d3d2ee6304286abc5ea2fe222fdbbf2d9757a)) by @Row0902

### 📚 Documentation
- **release**: add v1.3.0 release notes and compatibility declaration in [#20](https://github.com/cutver/release-pr/pull/20) ([81990d8](https://github.com/cutver/release-pr/commit/81990d896e4f5a9c33d779d8a218de65cc7bbd06)) by @Row0902
- **brand**: align README mark and badges with Larimar palette in [#13](https://github.com/cutver/release-pr/pull/13) ([86710c3](https://github.com/cutver/release-pr/commit/86710c3b967ae91eb155d21850a42d47677615cd)) by @Row0902
- **skills**: point Scoop and Homebrew commands to cutver org in [#11](https://github.com/cutver/release-pr/pull/11) ([d8ac15f](https://github.com/cutver/release-pr/commit/d8ac15fedcd552c3c75e1152cb05cca4e90d7595)) by @Row0902

### 👥 Contributors
@Row0902

[Compare v1.2.0...v1.3.0](https://github.com/cutver/release-pr/compare/v1.2.0...v1.3.0)
## v1.2.0 — 2026-12-27

### ✨ Features
- **release-pr**: promote body to H2, fix dry-run identity, dogfood release-pr, bump github-publish 0.3.0 in [#7](https://github.com/cutver/release-pr/pull/7) ([0f6b7eb](https://github.com/cutver/release-pr/commit/0f6b7ebb763f91d0309c6954cdab70ea43092008)) by @Row0902

### 🐛 Fixes
- **pr-body**: render HTTP(S) gate run URLs as clickable links in [#6](https://github.com/cutver/release-pr/pull/6) ([7b8c747](https://github.com/cutver/release-pr/commit/7b8c7479ac53a99efe433f5bc2975226b5fa7c9a)) by @Row0902

### 📚 Documentation
- **readme**: update README for v1.1.0 promote, channels, and templates in [#5](https://github.com/cutver/release-pr/pull/5) ([16d62e2](https://github.com/cutver/release-pr/commit/16d62e259f018b12dcfe6d4ab39f3c4ba7b042f2)) by @Row0902

### 🛠️ Maintenance
- **plugins**: bump github-publish pin to 0.3.1 in [#9](https://github.com/cutver/release-pr/pull/9) ([95948e8](https://github.com/cutver/release-pr/commit/95948e8f505742c5c6d664f640374f3d24e93342)) by @Row0902
- **release**: upgrade checkout and setup-node to v7 in [#8](https://github.com/cutver/release-pr/pull/8) ([d1880c5](https://github.com/cutver/release-pr/commit/d1880c5b0def60aa3b4305a96e4bed8330e89a65)) by @Row0902

### 👥 Contributors
@Row0902

[Compare v1.1.0...v1.2.0](https://github.com/cutver/release-pr/compare/v1.1.0...v1.2.0)
## v1.1.0 — 2026-12-27

### ✨ Features
- **release-pr**: migrate to strict TypeScript, resolve #1-#3, and add Cutver 2.3.0 promote and PR label lifecycle in [#4](https://github.com/cutver/release-pr/pull/4) ([c1491e3](https://github.com/cutver/release-pr/commit/c1491e3c9f0f869cf99565d94cc7b3a96e989b92)) by @Row0902

### 👥 Contributors
@Row0902

[Compare v1.0.2...v1.1.0](https://github.com/cutver/release-pr/compare/v1.0.2...v1.1.0)
## v1.0.2 — 2026-12-17

### 🐛 Fixes
- **phase-b**: render markdown via changelog latest and auto-resume existing tag ([25a5b4f](https://github.com/cutver/release-pr/commit/25a5b4f5a8530384772b648901bdbfcc715014f3)) by @Row0902

### 👥 Contributors
@Row0902

[Compare v1.0.1...v1.0.2](https://github.com/cutver/release-pr/compare/v1.0.1...v1.0.2)
## v1.0.1 — 2026-12-17

### 🐛 Fixes
- **phase-b**: configure git identity before annotated tag creation ([55ab717](https://github.com/cutver/release-pr/commit/55ab717e2131cc576271801a1796698aa8af5cb3)) by @Row0902

### 👥 Contributors
@Row0902

[Compare v1.0.0...v1.0.1](https://github.com/cutver/release-pr/compare/v1.0.0...v1.0.1)
## v1.0.0 — 2026-12-17

### ✨ Features
- implement zero-dependency Release PR action over Cutver two-phase contract ([085a46b](https://github.com/cutver/release-pr/commit/085a46bfb1a431aaca35041304f207c731e87ec3)) by @Row0902

### 🐛 Fixes
- **release**: skip --check-changelog before first CHANGELOG.md exists ([de71220](https://github.com/cutver/release-pr/commit/de71220b34d33a88c4cbfa3f70a0150f89762745)) by @Row0902

### 📚 Documentation
- add Cutver-grade README facade, docs pages, and contract tests ([df5ca2c](https://github.com/cutver/release-pr/commit/df5ca2c3ddfd498a9cfda883549f7a79e41f6112)) by @Row0902

### 🛠️ Maintenance
- **release**: configure Cutver manual dispatch release workflow ([c09e35f](https://github.com/cutver/release-pr/commit/c09e35f2abf8d49b701a4773862b5d3025a393c9)) by @Row0902

### 🌱 First-time contributors
@Row0902

### 👥 Contributors
@Row0902
