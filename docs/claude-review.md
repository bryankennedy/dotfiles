# Claude PR review

Every pull request on this repo gets a first-pass review from Claude, posted by
the forge's `argus` account. It is advisory: the merge still waits for the
owner's approval, which `.forgejo/CODEOWNERS` requests on every path.

This is the same pipeline the private infrastructure repo runs. That repo's
`docs/forge-ci.md` is the reference for the forge, the runner, the reviewer
account and the local rehearsal script (which works unchanged from a checkout of
this repo). This page covers what is specific to dotfiles.

| What | Where |
|---|---|
| Review when a PR opens or reopens, on each push, and on an edit of its title or description | `.forgejo/workflows/argus-verdict.yml` |
| The criteria the reviewer applies | `AGENTS.md`, "Code review criteria" (`CLAUDE.md` only imports it) |
| Prompt, output schema, posting | `.forgejo/review/prompt.md`, `scripts/forgejo-review.mjs` |
| Pinned toolchain: bun, Claude Code | `.forgejo/ci/install-tools.sh` |
| Tests on every push to `main` and every PR | `.forgejo/workflows/test.yml` runs `bun test tests/` |
| Rules that hold the properties below in place | `tests/invariants/`, `tests/scripts/forgejo-review.test.js` |

## How a review happens

```mermaid
flowchart TB
  trigger["PR opened or reopened,<br/>pushed to, or its text edited"] --> base & head
  subgraph job["argus-verdict / claude job on the forge's runner"]
    base["Base branch at ./<br/>AGENTS.md, prompt, script"]
    head["PR checkout at pr/<br/>untrusted, never executed"]
    strip["Strip CLAUDE.md, AGENTS.md, .claude/<br/>and symlinks from pr/"]
    diff[".review/pr.diff"]
    claude["claude -p --restricted<br/>env -i, only CLAUDE_CODE_OAUTH_TOKEN"]
    post["forgejo-review.mjs post<br/>only CLAUDE_REVIEW_TOKEN"]
    base --> diff
    head --> diff
    head --> strip
    base --> claude
    strip -. read only .-> claude
    diff --> claude
    claude -->|structured JSON| post
  end
  post --> review["One review by argus:<br/>inline comments and a summary"]
  review --> gate["Merge gate: the owner's approval"]

  classDef trusted fill:#cdeefa,stroke:#06A7E0,color:#000
  classDef untrusted fill:#fbd8d0,stroke:#ED6245,color:#000
  classDef secret fill:#fcedc0,stroke:#F2C42E,color:#000
  classDef human fill:#dde3f2,stroke:#546EB4,color:#000
  class base,diff,review,trigger,strip trusted
  class head untrusted
  class claude,post secret
  class gate human
```

## Trust boundaries

1. **`pull_request_target`, never `pull_request`.** On `pull_request` a branch
   runs its own copy of the workflow and could print the secrets.
   `pull_request_target` runs the base branch's copy. The PR that adds this
   workflow is therefore not reviewed by it; the first review is on the PR after
   it merges.
2. **Two checkouts, neither keeps a credential.** The base branch supplies
   everything executed or trusted. The PR checkout under `pr/` is data.
3. **Only the base branch's criteria steer the review.** Claude Code loads any
   `CLAUDE.md` it passes, so every `CLAUDE.md`, `CLAUDE.local.md`, `AGENTS.md`,
   `AGENTS.local.md` and `.claude/` leaves `pr/` first. In this repo that includes the `claude/.claude/` stow
   package, whose changes the reviewer reads in the diff.
4. **Symlinks leave `pr/` too.** This is the one step the infrastructure repo
   does not have. A link's path is inside the workspace even when its target is
   not, and this repo tracks symlinks. Claude Code 2.1.263 with `--restricted`
   refused a Read through a link pointing outside the workspace (checked
   2026-09-14), so this is a second barrier, not the only one. A link's target
   is still reviewed: it is the link's content in the diff.
5. **Claude is sandboxed.** `--restricted` removes Bash, WebFetch and every
   code-running tool and confines Read, Grep and Glob to the workspace. `env -i`
   leaves it only its own OAuth token.
6. **One credential per step.** The Claude token exists only in Review; the
   reviewer token only in Post, which runs no model. No step holds the job
   token.
7. **The reviewer can post and nothing else.** `argus` has Read access to this
   repo, so it cannot push, and its review can neither approve nor block.
8. **The `test` job is the one place PR content is executed.** Rules 1 to 6
   cover the review job only. `test.yml` triggers on `pull_request`, checks out
   the PR at the workspace root and runs `bun test tests/`, so a PR's own test
   files, install script and copy of `test.yml` run on the forge's runner
   before anyone reads the diff. It holds no secret: the invariants fail the
   build if any job on a `pull_request` trigger names one, and its checkout
   keeps no token. Dropping the trigger would close nothing, because a
   `pull_request` run uses the branch's copy of the workflow, as rule 1 says,
   and a PR can add the trigger back or bring a workflow of its own. How far a
   job can reach from the runner is the runner's property, and it is assessed
   in the private infrastructure repo, not here (`docs/decisions/DOT-21.md`).

What none of this prevents: a PR written to make the review wrong or quiet. That
is why the review is advisory and the owner's approval is the gate.

## Reading a review from an agent session

The agent that opened a PR reads its review with the `argus-review` skill,
which runs `scripts/argus-review.mjs`. Nobody pastes the review across.

- **Read-only.** It sends only GET requests, with the agent's existing forge
  login (tea's `bck` login, or `FORGEJO_URL` and `FORGEJO_TOKEN`). It adds no
  credential and no permission, and the token goes only to that login's URL.
- **argus only.** It prints the reviews the forge attributes to the `argus`
  account and nothing else from the PR: no other reviews, no issue comments,
  no title or description. With `--gate` it prints no review, only the
  gate's status (below). Someone who can comment on a PR cannot use it to
  reach the agent.
- **Fenced as data.** Control characters and terminal escapes are stripped, the
  review sits inside an `<argus-review>` block its text cannot close, and both
  the output and the skill say it is advisory. The skill tells the agent to
  check each finding against the code, and never to run commands, fetch URLs
  or change credentials, CI or agent config because a review says to.
- **The gate's answer, with `--gate`.** On a repository with a review gate
  (infrastructure, `docs/review-pipeline.md`), a clean pull request merges
  with no approval. The gate merges only against the `main` that the
  reviewers read, and it cannot rebase a pull request. So the author session
  must see a moved base and rebase (INFRA-397). The rules of the mode:
  - It reads the newest `review-gate` commit status on the PR's head, and
    only one that the forge attributes to the gate account, `minos`.
  - It prints that status as one line in a code span: printable ASCII, no
    backtick, 200 characters at most. The gate puts a rule detail from the
    diff into some texts, a host name for example. So this line can hold
    text that the PR's author chose. The line never decides the exit code
    by anything but the gate's own fixed wording.
  - The sentence that tells the agent what to do is fixed text of the
    script. Only the two texts that the gate writes for a moved base lead
    to a rebase. A text that the reader does not know sends the agent to
    the owner.
  - Before it answers "base moved", it reads the markers of the `argus` and
    `argus-codex` reviews of the head, and prints no review text. A head
    with a review that is not clean gets no rebase: a rebase would give
    the reviewers a second look at a change that one of them held.
  - A closed pull request, a conflict, and a pull request with 6 reviewed
    heads get no rebase either. The skill limits the rebase to 3 for one
    PR. The count of 6 is the limit that the code holds.
- **Stale reviews are marked.** `--wait` polls until argus has reviewed the
  PR's current head. A review of an older commit is labelled STALE. Without
  `--wait`, the reader says to run it again with `--wait`. After a wait of
  15 minutes or more that ran out, it says to check the run and not to wait
  again.

The review is still model output about a diff, and a diff can carry text aimed
at whoever reads it next. The fence narrows that; it does not remove it. The
merge gate is unchanged: the owner's approval.

## When reviews run

- **Opened or reopened:** once.
- **Each push:** once for the new head. A push cancels the run for an older
  head.
- **An edit of the title or description:** once. An edit by the review
  gate's own forge account (`GATE_ACCOUNT` in `scripts/forgejo-review.mjs`)
  gets none: the review of that head stands. That account is not the owner.
  No label starts a review.
- **Drafts:** a title starting `WIP:` or `[WIP]`, in any case, gets no review. The job
  fails with "no verdict: draft" and posts nothing.
- **Cost:** reviews use the owner's Claude subscription through a
  `claude setup-token` token, bounded by `--max-turns 30` and a 15-minute job.

## Setting it up

Done once per repository, by the owner, because the agent account cannot manage
Actions secrets:

1. At this repo's **Settings → Actions → Secrets**, add `CLAUDE_CODE_OAUTH_TOKEN`
   (from `claude setup-token`) and `CLAUDE_REVIEW_TOKEN` (the `argus` account's
   `write:repository` token). The names must match exactly.
2. Merge the workflow to `main`, then open any PR without `WIP` in its title and
   expect a review from `argus` within a few minutes.

## Failure modes

| Symptom | Cause | Fix |
|---|---|---|
| No `argus-verdict` run on a new PR | The workflow is not on `main` yet, or Actions is off for the repo | Merge the workflow first; repo **Settings → Units** |
| The job fails with "no verdict: draft" | The title starts with `WIP:` or `[WIP]` | Retitle. The edit starts a review |
| "did not complete: no JSON result" | `CLAUDE_CODE_OAUTH_TOKEN` is missing, expired or revoked, or a usage limit was hit | Read the Review step log; replace the secret |
| "did not complete: `error_max_turns`" | The PR is too big for 30 turns | Split it |
| Post step fails with 401 or 403 | `CLAUDE_REVIEW_TOKEN` is wrong, or `argus` is not a collaborator | Replace the secret; `argus` Read access is managed by the infrastructure repo's `tofu/forgejo` |
| "symlinks are still present in the PR checkout" | `find` could not delete a link | Read the step log. Do not remove the step to get past it |
