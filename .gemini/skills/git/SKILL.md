---
name: git
description: Safe Git and GitHub workflow for inspecting account/remote access, initializing repos, maintaining .gitignore, committing, branching, and pushing changes.
---

# Git Workflow Skill

Use this skill for all Git and GitHub operations in this workspace.

## 1. Pre-flight Checks
Before staging, committing, or pushing:
1. Check repo status: `git status -sb`
2. Check configured identity: `git config user.name` and `git config user.email`
3. Check remotes: `git remote -v`
4. Verify remote connectivity / auth (outside sandbox if network is required): `git ls-remote origin` or `gh auth status`

## 2. Repository Hygiene
- Ensure `.gitignore` excludes `node_modules/`, `dist/`, `.env`, `.env.*`, `*.log`, and OS/editor files (`.DS_Store`, `Thumbs.db`).
- Review `git status` and `git diff --stat` before `git add`.

## 3. Safe Commit & Push
- Use conventional commit messages (e.g., `feat: ...`, `fix: ...`, `chore: ...`).
- Never run `git push --force`, `git reset --hard`, or `git clean -fd` unless explicitly requested.
- Push to the explicit branch (`git push -u origin <branch>`).
