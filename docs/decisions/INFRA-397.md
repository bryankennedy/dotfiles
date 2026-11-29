### INFRA-397 — The author session rebases when the review gate says the base moved

**Decision.** `scripts/argus-review.mjs` gets a `--gate` mode, and the `argus-review` skill gets a step 5 that uses it. After the last review, the session reads what the review gate says about the head of its pull request. When the gate says that the base moved, and each review of that head is clean, the session rebases on `origin/main`, runs the checks and pushes to the same topic with `-o force-push=true`. It then reads the new review. The skill allows 3 rebases for one pull request.

**What prompted it.** The gate merges only what the reviewers read (infrastructure, owner decision C18). When `main` moves, a pull request with two clean reviews waits, and the status says "waiting: base moved, rebase and push". The gate cannot rebase: Forgejo cannot update the head of an AGit pull request, and a push rule blocks the gate account. On 2026-11-29, progress #301 waited this way one minute after #300 merged. With two sessions in one repository, each merge makes every other open pull request stale. The owner chose a rebase by the author session (2026-11-29).

**Why the skill, and not `AGENTS.md` in each repository.** A session had no command that reads the gate's status, so a rule alone could not work. Fleet policy is also not restated in each repository. Each session runs this skill after it opens a pull request, so one change covers every repository.

**Why a status, and not "the branch is behind".** Most repositories have no gate. There, a branch that is behind `main` merges without a problem, and a rebase would only cost a new review. Only the gate's status says that a rebase is needed.

**What the reader trusts.**
- Only a commit status in the context `review-gate` whose creator is `minos`, by the forge's own field. An agent account has read access and cannot post a status.
- Only two texts mean a moved base: `waiting: base moved, rebase and push`, and a `waiting:` text that starts with the gate's reviewer list and holds `review base-moved: <engine>`. Both come from `gate.mjs`. A text that the reader does not know gives the answer "owner", never a push.
- The status text is printed as one line in a code span: printable ASCII, no backtick, 200 characters at most. The gate puts a rule detail from the diff into some texts, so the line can hold text that the author of the pull request chose. The sentence that tells the agent what to do is fixed text of the script.
- The script still sends GET requests only.

**No rebase for a head that a review holds.** When the base moves, the gate drops each verdict and writes `review base-moved`, also for a head that a reviewer blocked. Without a moved base, that head is in the human lane. A rebase would give both reviewers a second look at the same change, and each blocked round counts for the retry limits. A rebase can also change the patch id of a change when `main` changed a line next to it, and the gate binds a failed review to the patch id. So before the reader answers "base moved", it reads the reviews of the head by `argus` and `argus-codex`, with the kit's own `parseMarker()`. The answer is `no-rebase`, with exit 6, when a review of the head has a verdict other than `clean`, or no marker, or when `argus` did not review the head. A review is of the head when the forge says so or when its marker names the head. A clean marker counts only when it names the head and the engine of its account. A head that Codex did not review yet can get the rebase. The reader prints no text of these reviews.

**The other cases with no rebase.**
- A closed pull request that is not merged. The gate skips it, so an old status can still ask for a rebase.
- A conflict. The gate's text names two reasons at most, so with a moved base it does not name the conflict. The reader also takes the `mergeable` field of the pull request: when the gate says that the base moved and the field is false on two reads in a row, the answer is `conflict`. One read is not enough, because Forgejo also says false for a moment after each push to the base, while it checks. A rebase then needs a decision on the conflict, and the skill also stops on a conflict in the rebase.
- A pull request on which `argus` reviewed 6 heads or more. The limit of 3 rebases in the skill is prose, and a new session does not know the count. This limit is in the code.

**The exit codes of `--gate`.** 0: the gate passed the head, or the pull request is merged. 5: the base moved, and the session can rebase. 6: the pull request waits for the owner. 7: no final answer in time.

**Seven details of the wait.**
- A success is final only after it holds for 60 seconds, also past the end of the wait. The gate posts success and then merges. If Forgejo refuses the merge because the base moved, the gate posts the failure a moment later.
- `merge failed: HTTP <n>` is not final. The gate tries the merge again, 3 times, and then writes a human lane text.
- With no status from the gate after 2 minutes, the wait ends. The gate looks at each repository every 15 seconds, so that repository has no gate, or the pull request is a draft.
- The 60 seconds count from the first read of one status on one head. A new head or a new status starts the count again.
- After the reviews, the reader reads the pull request again. If the head changed, or the pull request closed, the answer for the first head is not used.
- The reader takes the statuses and the reviews as whole lists. It reads to an empty page, and it stops with an error when a page is not a list, when a page repeats, or after 40 pages. The review reader keeps its own list code: one of its endpoints does not page.
- The gate can merge a clean pull request before the session asks. A merged pull request is not open, so `--gate` also looks at the 50 pull requests closed last for one with this head commit.

**Why a forced push is correct here.** A rebase changes each commit id, so the push is not a fast-forward, and AGit needs `-o force-push=true` for that. The Progress work order says never to force-push "to get a new verdict". This push does not do that: it is only for a head with clean reviews, and both reviewers read the new head. All sessions push as one account, so a forced push to a wrong topic would replace the head of another pull request. Before the rebase, the skill makes the session compare `HEAD` with the head that `--gate` printed, and stop when it does not know the topic name. The first check proves the checkout. Nothing proves the topic name: the reader prints no text of the pull request, and the topic is such text. The option is from the Forgejo documentation. The first moved base after this change is its live test on this forge.

**Not done here.**
- The session does not read the text of the Codex review. When Codex blocks a head, the gate's answer is "owner", with or without a moved base.
- No rebase when the base moves after the session left, for example while a human-lane pull request waits for approval. The owner asks a session for it.
- No count of these waits. The two-week read of the two-reviewer trial (INFRA-392) takes that.
- The gate itself still drops a blocked verdict when the base moves, and a rebase by hand over a change next to the diff can change the patch id. That is a finding for the gate, in infrastructure.
