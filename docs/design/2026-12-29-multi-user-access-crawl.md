# Multi-user access crawl (proof)

Status: proof done, 2026-12-29; it failed its gate, and the operator chose not to go on for now. **The proof code is not in this repository**: it stayed on a branch that was dropped, so the functions and tests named below (`accessCrawl`, `OpenAccessBrowser`, `signInWindow`, `proofs/access-crawl` and the `TestAccess…` and `TestCrawlGuardAccess…` tests) are a record, not something to look up. Nothing here ships. Tier if built: Pro, `whole_site`. It is the access half of phase 4 of the [app coverage map](2026-12-16-app-coverage-map.md) (`anon-access`, `anon-served`), widened to users with different roles.

## Question

Can agnt open a whole app as each test user, signed out too, and report what the wrong one was served, without being told the app's permissions, and be right?

**Gate:** across two open-source apps with user roles, at least five findings worth fixing, and at least 90% of the confirmed findings true. Every finding is checked by hand.

## Result

**The proof fails its gate.** It found real problems, but most of what it called confirmed was wrong.

| | Gate | Result |
|---|---|---|
| Findings worth fixing | at least 5 | 7 addresses, from 3 causes |
| Confirmed findings that are true | at least 90% | **41%** (7 of 17) |

| App | Asked as another user | Confirmed | True | False | Candidates | True |
|---|---|---|---|---|---|---|
| A: single page, JSON API | 182 | 4 | 1 | 3 | 1 | 0 |
| B: rendered on the server | 1,777 | 13 | 6 | 7 | 17 | 0 |

Both apps are maintained open-source projects, run in containers on 127.0.0.1 with made-up data and no route out. They were chosen before any result was seen: one per architecture, with user roles. They are not named here, because one finding is a real security hole. Its details went to the user only.

Every finding was checked by repeating the request as that user and reading the app's permission code. Five of the seven true findings are one missing check. The crawl also asked for four more addresses with that same missing check, was served them, and reported none of them: their answers held too few values.

### Why ten were false

| Cause | Count |
|---|---|
| The user may have it, but no page of theirs leads to it: data shared with them, a manager's right, or an answer already filtered for them | 6 |
| Public on purpose | 2 |
| A page frame with nothing private in it; one even said "no permission" | 2 |

The first cause is the idea itself failing. "Your pages never showed it" is not "you may not have it".

### What to know about the runs

- The rules and thresholds stayed as fixed before the first run. Between the apps' counted runs only the time limits changed, and writes were locked for app B.
- Runs not counted: app A's first sign-in failed; its second read pages before their data came and gave ten confirmed findings, all false; its third was stopped because of the machine's load; its fourth never got a slot. App B's first ran out of time.
- **App B's first run changed its data.** The app saved the last open tab, default settings and a cached summary, about 240 rows, on plain GETs. For the counted run its database refused writes to every table but the sessions once the users were signed in: 213 attempts were refused, and only sign-in rows changed. App A's database did not change.
- App B's strongest user stopped at the 120-page limit with 18 pages left, one user had a manager's rights the setup did not intend, and three sets of demo data did not load.
- On the planted-defect app all three defects were found, with nothing false in its fixed version. That did not predict real apps.

## What main had, and what the proof adds

| Piece | On main | Added by the proof |
|---|---|---|
| Link crawl | `crawl.Run`, used by the design library, signed out, under `guardedCrawl` | nothing |
| Sign-in per persona | `crawlBrowser.SignIn` (dev-oidc), called only by the crawl that may write (`breakableCrawl`) | works under the read-only guard too; a declared form sign-in for apps without dev-oidc |
| Read-only guard | GET, HEAD, OPTIONS; state-changing words in a path refused for pages and data requests | `accessCrawl`: one sign-in window, and the stricter rules below |
| Comparing users | nothing | `proofs/access-crawl/judge` |

## How it decides

No permission list is needed. The app itself says what a user should see: a page their own links lead to, or a response their own pages load.

1. Each user crawls the app in their own browser, from the start page, following only links they are shown.
2. Every address that only an equal or stronger user was led to is then asked for as each other user, with that user's own session. A page is opened; a data request is repeated as a GET.
3. The answer is a **confirmed** finding when the user got at least three values that their own pages never showed, and at least 80% of the owner's such values, and their own crawl was complete. Otherwise it is a candidate, or nothing.

One address is one finding, whatever number of users it reaches. The rules are `anon-served` (signed out), `role-served` (a weaker role) and `user-served` (another user of the same role). `anon-access`, the coverage map's cohort rule, gives candidates only.

The thresholds were fixed before the first run on a real app.

## Security boundary review

Done with the `security-boundary-review` skill: the author's pass, then an independent adversarial review of the code. The boundary: contact only an app on a loopback address; write nothing but the declared sign-in; never use one user's session as another; leak no credential.

| Control | Where | What proves it |
|---|---|---|
| App on a literal loopback address, checked before Chrome starts | `OpenAccessBrowser`, one call site | `TestAccessBrowserRefusesOtherHosts` |
| Declared sign-in writes: exact method and path, app's origin, one use each | `signInWindow.admit`, called only from `crawlGuard.allow` | `TestCrawlGuardSignInWindow`, mutations `once`, `method`, `origin`, `signin-query` |
| The window closes for good; no call opens one again | `signInWindow.close`, before `OpenAccessBrowser` returns | the same test (mutation `close`); in Chrome, a declared write the sign-in never makes is refused later (`TestAccessCrawlFixture`) |
| State-changing words in the path of every request, and in its query | `accessUnsafe` | `TestCrawlGuardAccessPaths`, `TestCrawlGuardAccessQueryWords`, mutations `paths`, `query` |
| No WebSocket, WebTransport or WebRTC | constructors replaced in the page; the guard stops Chrome on any socket | `TestCrawlGuardAccessRefusesSameOriginSocket`, mutation `socket`. The WebRTC replacement has no test |
| One user, one browser, one profile; the session is re-checked | `Identify`, after sign-in, after the crawl and after the probes | `TestAccessCrawlFixture`, `TestAccessBrowserDevOIDC` |

The independent review found these, fixed before any counted run: a failed sign-in could pass for a good one; `<img src="/logout">` passed, because images were not checked; popups allowed same-origin sockets; a refused iframe discarded its whole page; the fixture passed without the window ever closing.

### What it does not stop

- **A GET that writes under an innocent name.** The word list is a heuristic. Create, update and edit are deliberately not on it, because on a GET they are nearly always a form. It happened on app B (see Result). The proof compares the app's whole database before and after each run, and can have the app's own database refuse writes once the users are signed in (`-signed-in`).
- **A socket opened by a dedicated worker.** The page script does not reach workers. The guard stops Chrome when it hears of the socket, which can be after the handshake.
- **An address on this machine that leads elsewhere.** A loopback port can be a forward, or an agnt proxy with a remote target. The proof's apps were containers with no route out. A product must check the proxy's target, as the breakable crawl does.
- **Reports hold what they found.** A report names open addresses, their queries, and a few of the values served. The harness writes it mode 0600 and refuses a folder inside a git repository. A product must mask the values and drop the queries.

## Recommendation

**Change it; do not build it as designed.** agnt can sign in as each user, open a whole app safely and see who is served what. It cannot tell from the app alone what a user *should* be served, and tuning thresholds on these two apps would only fit them.

Ask the developer instead. The crawl shows each address and who was served it, and the developer marks what is meant. From then on agnt reports only what differs: a user newly served an address, or a new address nobody has judged. An unjudged address is a question, never a "confirmed" finding.

This is not proven either. The first task is a cheap proof of it, with a gate, before anything else is built.

### Build tasks, not approved

All Pro (`whole_site`). Each needs the one before it.

1. **Prove the changed idea.** On two other apps: how many questions does a developer have to answer, and does agnt then report access rules removed on purpose, with no false alarms on an unchanged app? Suggested gate: at most 30 questions an app after grouping, at least 9 of 10 removed rules reported, none false.
2. **Say who may see what.** Expected access per user and address pattern, in a file the developer reviews. Group addresses that one page loads, so one missing check is one question.
3. **Sign-in for several users under the read-only guard**, from this proof: one browser per user, the closing window, the identity check at every stage.
4. **Keep the app unchanged.** Only against a database the developer says is disposable or that refuses writes; GET alone does not protect it.
5. **The report**: masked values, no queries, stored outside git, and `anon-access` and `anon-served` in the coverage map.
6. **Boundary review** of 3 to 5, with the proxy's target checked.

Apart from this feature, the proof met a panic in main: `crawlBrowser.run` had no context when Chrome stopped between two steps. It is fixed in the change that added this document (`TestCrawlBrowserStoppedBetweenSteps`).
