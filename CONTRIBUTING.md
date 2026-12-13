# Contributing to mshare

Thanks for your interest in contributing to `mshare`! We keep the contribution process lightweight, transparent, and design-first so changes stay small, clean, and easy to review.

---

## 1. Proposal-First Workflow

- **New features, architecture changes, API/CLI changes, or security model updates**:
  1. Open a **[Proposal] Issue** using the Proposal form before writing implementation code.
  2. New proposals start with `proposal` + `proposal:draft`.
  3. Wait for maintainer review and the **`proposal:accepted`** label before opening an implementation PR.
  4. Keep each proposal focused on one minimal, independently testable design increment.
- **Small bug fixes, test additions, and documentation fixes**:
  - Open a Bug Report (or reference an existing issue) and submit a PR directly — no heavy RFC required.

### Proposal Lifecycle & Labels

| Label                                   | Meaning                                                           |
| --------------------------------------- | ----------------------------------------------------------------- |
| `proposal`                              | Marks a design/feature proposal                                   |
| `proposal:draft`                        | Under drafting or discussion; not yet approved for implementation |
| `proposal:accepted`                     | Approved by maintainers and ready for a PR                        |
| `proposal:rejected`                     | Not accepted or superseded by another proposal                    |
| `priority:p0` / `p1` / `p2`             | Critical / High / Normal priority                                 |
| `effort:s` / `m` / `l`                  | Small (< 1d) / Medium (1-3d) / Large (> 3d) estimated effort      |
| `bug` / `enhancement` / `documentation` | Standard change category                                          |

---

## 2. Language Convention

`mshare` is maintained as an English-first open-source project:

- Write all **UI copy** (Admin Portal, password unlock gate, HTTP error messages), **code comments**, **GitHub Issues**, and **Pull Requests** in **English**.
- `README.zh-CN.md` is maintained as a companion Chinese overview.

---

## 3. Local Development & Quality Gate

Prerequisites: Node.js 20+ and `pnpm`.

```bash
git clone https://github.com/minorcell/mshare.git
cd mshare
pnpm install
```

Before opening or updating a PR, run the full local check:

```bash
pnpm check
```

`pnpm check` runs all CI gates in one pass:

1. `pnpm format:check` (`oxfmt --check .` — run `pnpm format` to auto-fix)
2. `pnpm lint` (`oxlint --deny-warnings`)
3. `pnpm typecheck` (`tsc --noEmit`)
4. `pnpm build:cli` + compiled CLI smoke test (`node dist/cli/src/index.js --version`)
5. `pnpm test:coverage` (`vitest run --coverage` — **100% coverage** required across lines, branches, functions, and statements)

> **Important**: Never import Cloudflare Worker-only modules (such as `.html` templates via `worker/src/gate.ts`) from `cli/src/*`, since the compiled CLI runs under native Node.js ESM.

---

## 4. Branch & Pull Request Rules

- Branch from an up-to-date `main` (e.g. `fix/visit-count-error`, `feat/my-proposal`).
- Reference the related issue in the PR description (`Closes #<id>` or `Fixes #<id>`).
- Keep PRs small and scoped to one issue or accepted proposal.
- This repository uses **Squash merge** exclusively and automatically deletes merged branches to keep `main` history clean.

---

## 5. Security Disclosures

If you discover a security vulnerability, please avoid posting exploit details publicly. Reach out privately (or open a minimal issue asking for a private channel) so we can verify and ship a fix promptly.
