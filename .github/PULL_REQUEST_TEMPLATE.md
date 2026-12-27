<!-- One pull request, one unit. Tick a box only when you can point at the evidence.
     Keep each section short enough to scan in fifteen seconds. -->

## What changed

<One or two sentences: the behaviour before, the behaviour after, and the command that shows it.>

## The issue

`Closes #<number>`. When there is none, write `none` and note where the request came from.

## Why this way

<The decision and the rejected alternative with its reason. Write `mechanical` when there is no design choice.>

## Where it lives

<The surfaces touched and who consumes each: `action.yml` inputs/outputs, `dist/index.js`, `src/*.ts`, PR body format, marker format, labels, or docs (`docs/reference.md`, `docs/workflows.md`, `docs/architecture.md`, `docs/safety-and-gates.md`).>

## What breaks if this ships wrong

<The concrete failure and how it is undone (revert commit, rebuild `dist/index.js`, pin `@v1.0.2`, or `cutver release publish --resume --tag <TAG> --commit <SHA>`). Write `nothing irreversible` when true.>

## How a reviewer reproduces it

<One command or short sequence runnable in this checkout, e.g. `pnpm run check` or `node --test tests/<file>.test.ts`.>

## The five checks

- [ ] **The gate was run.** `pnpm run check` exited `0` (strict `tsc --noEmit`, `node --test tests/*.test.ts`, and `ncc build src/main.ts -o dist/ --minify`), and `git diff --exit-code dist/` is clean.

- [ ] **The docs moved with the behaviour.** Every input/output change in `action.yml` is mirrored in `docs/reference.md`, every doc stays under 200 lines (`tests/docs_contract.test.ts`), and workflow/safety guides match the shipped behaviour.

- [ ] **The slice boundary is stated.** Either this diff sits inside ~400 authored changed lines (excluding generated `dist/`), or the section below explains why it is one unit and where the review seams sit.

- [ ] **Every claim is verified.** Every command, exit code, coverage figure, and behaviour named above was run in this checkout.

- [ ] **A test failed before the fix.** Name the test that failed on the previous commit and the command that reproduced it, or explain why no behaviour test applies.

## The slice boundary, when the diff is past the target

<Delete this section inside ~400 authored changed lines. Otherwise state why this is one unit and how a reviewer should read it.>

## Required checks

`Typecheck, Test & Build (Node 24 + cutver)` must pass before merge (runs `pnpm run check` and verifies `dist/` matches source). Shared conventions live in [the Cutver contributing guide](https://github.com/cutver/cutver/blob/main/CONTRIBUTING.md).
