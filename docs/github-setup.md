# GitHub repository setup

Not done yet: the repository is created and pushed only with the owner's go-ahead.

## 1. Create the repository and push

```sh
gh repo create <owner>/peepo --private --source . --remote origin
git push -u origin main
```

Keep it **private**: CASA readiness and the product are not public yet.

## 2. Repository settings

- *Settings → General → Pull Requests*: allow **squash merging** only; enable
  "Automatically delete head branches".
- *Settings → Code security*: enable **Dependabot alerts**, **Dependabot security updates**,
  **secret scanning** and **push protection**. Push protection rejects a push that contains a
  recognised secret before it reaches GitHub; the gitleaks CI job is the second line.
- *Settings → Actions → General*: "Allow actions created by GitHub, and select non-GitHub
  actions" with these patterns: `pnpm/action-setup@*`, `docker/setup-buildx-action@*`,
  `docker/build-push-action@*`. Workflow permissions: **read repository contents**.

## 3. Branch protection (ruleset)

[.github/rulesets/main.json](../.github/rulesets/main.json) protects the default branch:

| Rule | Why |
|---|---|
| No deletion, no force-push | History on `main` is permanent |
| Changes only through pull requests, squash-merged, linear history | One reviewed commit per change |
| All four CI jobs must pass, on a branch up to date with `main` | Nothing merges untested |
| Review threads must be resolved | Comments are not silently dropped |
| Required approvals: **0** | Single maintainer: GitHub does not let authors approve their own PRs. Raise to 1 when a second person joins |

Apply it after the first push (the status checks must have run once to be selectable):

```sh
gh api repos/<owner>/peepo/rulesets --method POST --input .github/rulesets/main.json
```

The required check names must match the `name:` of the jobs in
[.github/workflows/ci.yml](../.github/workflows/ci.yml). Renaming a job means updating the ruleset.

## 4. Secrets

Phase 1 CI needs **no secrets**. Later phases add deploy credentials as GitHub *environment*
secrets (Settings → Environments), never as plain repository variables and never in the repo.
