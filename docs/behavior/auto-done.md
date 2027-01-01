# Auto-done

[Find the section for a change](README.md#find-the-section-for-a-change) names the rules that hold across features.

A closed issue the user opened, or a dependency bump from a bot, shouldn't take attention when it asks nothing of the user. In Settings, Auto-done, the user builds rules, and the app marks a matching issue or pull request Done on GitHub. A new install has no rules.

A rule is a set of conditions on the author, label, repository, type, status, and activity. A thread matches when it meets every condition, and one matching rule that is On is enough to mark it Done. Values inside one condition are alternatives, so a rule covers "and", and a second value or a second rule covers "or". There is no choice between all and any, because that covers what a user is likely to build. The saved format leaves room for it (`docs/adr/2026-12-25-auto-done-rule-format.md`).

- **It acts on the whole row.** It judges the pull request's own notification while that is in the inbox, else the newest run, and marks every notification of the row Done.
- **It marks Done and doesn't unsubscribe,** so a thread that is reopened comes back unless a rule covers it again (`docs/adr/2026-12-10-auto-done-by-redone.md`).
- **Only new activity counts, and turning a rule On sweeps nothing.** A sweep would spend a burst of requests and take threads out of the list the user didn't expect to lose. The user can clear older threads with the Filter menu and a bulk Done. Changing a rule's conditions starts it afresh for the same reason, and so does an import that adds a rule or turns one On.
- **The user's own Delete branch counts as new activity** on a merged or closed pull request. GitHub doesn't update a pull request when its branch is deleted, and pressing the button shows the user is finished with it. For a branch deleted elsewhere, the app asks GitHub on a timer. It doesn't use `git ls-remote`, because it keeps no clones, a private repository would need the token handed to a git process, and it costs a call per repository.
- **A visit that starts with no rules offers a few that one press adds.** Adding a suggestion removes only that one, so the user can add several in one visit. Pressing Add rule, or saving an edited or duplicated rule, dismisses the rest, because the user has chosen to build rules directly and theirs may already cover a suggestion. While Edit or Duplicate has the form open, the suggestions are hidden, and Cancel brings them back. Leaving the page ends the suggestions. They are for a user new to the feature, so each is simple enough to add without opening the form: finished pull requests from one kind of author. Closed issues aren't suggested, because a user may follow an issue to learn how it ended.
- **The form looks apart from the saved rules.** Add rule and Duplicate open it in its own section under the list. Edit opens it in the rule's place, on a different background, because showing the rule in the list and in the form at once is confusing. Only one form is open at a time, and Add rule is hidden until it closes.
- **Opening the form moves focus to its heading,** so a screen reader says which form opened and reads on through the conditions already filled in. Cancel returns focus to the button that opened it, and Save moves focus to the saved rule's menu button.

## Order of the rules

The app sorts the list, and the user can't reorder it. Order never changes what a rule does, so arranging rules by hand would be work with no effect.

- **Related rules sit together.** Rules that include a repository come first, grouped by repository, then rules that include a label, then the rest by author. Repository comes before label because it says most about where a rule applies. Excluding a repository or label doesn't place a rule in that group, because such a rule covers everything else.
- **Each rule's sentence starts with what groups it,** so the user can see the grouping down the left edge without headings. Excluded repositories and labels come last. Every condition is a plain name followed by its colored values, so a value looks the same in every rule. The form keeps its own order, with the conditions every rule needs first.
- **The list is sorted only when the page opens.** A new rule stays at the bottom and an edited one stays in place until the user leaves, so a rule never moves right after they save it.
- **Turning a rule On or Off doesn't move it.**

## Rules beside each other

Every rule does the same thing, so rules never conflict, and no rule takes priority over another. What a second rule can do is make the first one pointless, or hide threads that the first one was meant to keep.

- **A rule that would do nothing can't be saved.** When a rule that is On already matches everything the new one would, saving names that rule. An Off rule never blocks another one, except an equal one, because it hides nothing.
- **Turning a rule On and importing a backup are never refused,** even when the rule does nothing. Refusing would lose a rule the user already has. Saving a rule without changing its conditions always works for the same reason.
- **The form warns and still saves** when the rule makes another one unnecessary, when the two together keep threads hidden after someone responds, or when one excludes threads that the other can match. One banner lists the existing rules and says the same thing in every case, because the user only needs to know which rules to compare. An exclusion belongs to its own rule, and a user may expect it to protect a thread from every rule.
- **Sharing threads is not a problem in itself,** so rules that overlap get no warning unless one ignores what the other excludes. Most rules with a label overlap most others.
- **Rules for two different labels don't count as overlapping,** although a thread can carry both labels. The warning would show on nearly every rule with a label.
- **Two rules that together cover a third aren't noticed.** The third still saves and does nothing.

## Conditions

- **Every rule names its types and its authors.** The user can always see what a rule covers, and that their own threads are in it only when they chose You. A default that skipped the user's own threads without saying so would surprise them.
- **Something must narrow the rule.** A label, repository, or activity to include does, and so does choosing only some types or statuses. Excluding one doesn't, because such a rule matches nearly everything.
- **Every thread's author is exactly one of You, Other people, or Any bot.** The user can also name a person or a bot, or exclude one. Excluding authors only takes away from the authors a rule includes, because on its own it would match the user's own threads.
- **The user can add a bot GitHub doesn't confirm,** because a private bot owned by an organization can be invisible to the user's token ([Auto-done rules](../error-handling.md#auto-done-rules)).
- **There is no "pull requests I took part in",** because GitHub's `reason` keeps only one reason by priority, so taking part and watching can't be told apart.
- **An open thread is newly opened until a person responds, and then opened with responses.** A response is a comment or a review. Choosing both statuses covers every open thread that isn't a draft, whenever it was opened.
- **Drafts have their own status,** whether or not anyone responded, so a rule hides open drafts only when the user chose Draft or gave no status. A draft can be an issue or a pull request. A closed one counts as closed.
- **Activity is a request to one of the user's teams:** Requested team review or Mentioned your team. It asks whether the thread made the request, not whether the request is new. Otherwise the next push would bring back a pull request the rule had marked Done. The user's own comment naming their team is not a request.
- **Including an activity matches whether or not the user read or cleared the request.** Excluding one keeps an open thread after the user reads the request, until they clear it, as for a personal request (see "What keeps a matching thread"). On a merged or closed thread, only a request the app has stored counts.
- **Status decides when a thread with a team request comes back.** With newly opened alone, a push leaves it Done and a person's comment or review brings it back. With opened with responses too, it stays Done.
- **There is no condition for new commits or other events.** New commits describe what is new, not a lasting fact about the thread. Status covers opening, merging, closing, and responses, the app protects personal requests and mentions, and hiding approval requests or security alerts is too risky. A specific team can't be chosen.
- **Unknown labels match no label condition,** not even one that excludes a label, so the app never hides a thread on missing data.

## Newly opened

A rule for newly opened threads marks one Done as soon as the app checks it, so the user never sees it. It exists for threads that are noise until someone acts. Without opened with responses beside it, it covers only threads opened after the rule was turned on. Otherwise a push to an old pull request with no replies would hide it.

- **It hides only the opening.** Once a person comments or reviews, the thread lists as usual. A rule that also has opened with responses, or that has no status, marks the thread Done again after each update, which is how the user mutes a kind of thread without unsubscribing.
- **Bot comments don't bring a thread back.** A coverage or CI bot often comments on a new Dependabot pull request within a minute, before the app's first check of it.

## What keeps a matching thread

- **A personal mention that Need attention lists keeps any thread.** Team mentions don't, and neither does a bookmark. An Activity condition never overrides these protections.
- **A reminder keeps any thread until it clears,** because the user made an explicit choice about that one thread.
- **A [wait for workflow approval](lists.md#workflows-that-need-approval) keeps an open pull request,** because it still needs the user. A merged or closed one is not held back.
- **On an open thread, a personal mention, review request, or assignment keeps it even when the user has read it,** because it may still wait for them. Clearing it in the app lets the thread go. Team requests don't count: code owners are usually teams, so otherwise every Dependabot pull request in a repository the user's team owns would stay listed.
- **On a merged or closed thread, only a mention that Need attention lists counts.** The work is finished, and the user can see why the thread stays and clear it (`docs/adr/2026-12-25-rules-on-read-threads.md`).
- **The user's own merged pull request waits for its branch.** A merged pull request whose branch still exists is unfinished work, and Your PRs is where Delete branch lives. Other authors' pull requests have no such wait, because the user rarely owns those branches.

## Known gaps

- GitHub's email and mobile notifications still fire for a thread the app marked Done.
- The thread shows on github.com until the app's next poll sends Done.
- A thread that keeps matching costs one Done request per real update, so a rule that covers busy open threads sends many.
- A mention the activity check misses (see [Need attention](lists.md#need-attention)) doesn't keep the thread, and it is marked Done anyway.
- A mention the user reads on github.com doesn't keep the thread once it is merged or closed, so a user who meant to reply later can lose track of it.
- An open thread kept only for a request the user read on github.com has no item in Need attention to clear, so it stays until the user marks it Done.
- On an open, unread thread, the app reads back only to the last read. A request the user read on github.com before that can be missed, and a rule then marks the thread Done.
- A label added after the thread was listed applies when GitHub updates the thread for it. Until then the thread shows and can alert. Removing a label brings a Done thread back only on its next real update.
- A row made only of CI notifications has no labels and no opening time, so a label condition or the newly opened status alone never matches it. Its new activity is the run's own time, so a rule turned On after the last run doesn't match a later close.
- A new CI run on an open pull request that a rule marked Done can bring the row back until the pull request's next full check.
- A listed thread that closes stays in the list until its next check runs, which can wait on the request budget.
- While the window is hidden, a run that finishes after the user's own merge doesn't mark Done a row whose own notification still says open. That happens once the window shows.
- A branch deleted on github.com takes until the next branch check to take its pull request out of Your PRs.
- A user's merged pull request from before the rule was turned On stays in Your PRs after its branch is deleted on github.com, until new activity.
