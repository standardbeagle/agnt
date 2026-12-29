# agnt ci run

`agnt ci run` plays a project's failure playbooks and recorded replays in a build
job. It fails the build when the app gets one wrong, and leaves a report. It is
Pro (`advanced_testing`).

- A **playbook** checks the back end: it buys something through the running app
  while a mocked provider misbehaves, and looks at what the app did.
- A **replay** checks the front end: it plays a recorded run in headless Chrome,
  with the recorded answers instead of the back end.

## Set it up

1. **Get the tests to pass on your machine**, with the `mocks` tool (`run`) and
   the `replaytest` tool ([replaytest.md](replaytest.md)). Playbooks need
   `.agnt/mocks/app.json`, which tells them how to buy something in your app.
2. **Name them in `.agnt.kdl`:**

   ```kdl
   ci {
       scripts "app"                    // scripts to start, in this order
       ready "/healthz"                 // answers below 500 once the app is up
       playbooks {
           webhook-late seed=1
           webhook-duplicate seed=2
       }
       replays "checkout"
   }
   ```

   All keys are in [configuration.md](configuration.md#build-checks-ci-in-agntkdl).
3. **Commit what the job needs.** `.agnt/` is usually ignored by git, so add the
   two files by name:

   ```bash
   git add -f .agnt/mocks/app.json .agnt/replaytests/checkout.json
   ```

   Read the replay's file first: it holds the answers your app gave while it was
   recorded.
4. **Store the team CI key** as a secret of the CI service.
5. **Add the job.** On GitHub:

   ```yaml
   - run: npm ci && npm run build
   - run: agnt allow .
   - run: agnt ci run
     env:
       AGNT_CI_LICENSE: ${{ secrets.AGNT_CI_LICENSE }}
   - uses: actions/upload-artifact@v4
     if: always()
     with:
       name: agnt-ci
       path: .agnt/ci/runs
       include-hidden-files: true
   ```

`agnt allow .` approves the `.agnt.kdl` of the commit being built. The scripts in
it then run in the job, as any other build step does.

Replays need Chrome. agnt uses the one on `PATH`, or the one `AGNT_CHROME` names.
On Ubuntu 24.04 Chrome's sandbox does not start until this has run:
`sudo sysctl -w kernel.apparmor_restrict_unprivileged_userns=0`. In a container
where that is not possible, set `AGNT_CHROME_NO_SANDBOX=1`.

## Exit codes

| Exit | Meaning |
|---|---|
| 0 | Every test that `ci` names ran to its end, and every check that applies was made and passed |
| 1 | A check failed |
| 2 | Could not run: the config, the license, the mocks, the app, the browser, or a test that could not start |
| 3 | Incomplete: nothing is selected, a check could not be made, a replay has nothing to compare with, or the run was stopped |

When several apply, 2 comes before 1, and 1 before 3. A test that fails or cannot
run does not stop the others.

## The report

Each run writes `.agnt/ci/runs/<id>/`, also when it could not start:

| File | Holds |
|---|---|
| `junit.xml` | a suite for each playbook and replay, a case for each check |
| `report.json` | the same, with the seeds and what each playbook did. `--json` prints it |
| `<replay>.replay.json` | the replay's own report |
| `<script>.log` | what the script printed |
| `agnt.log` | what agnt itself logged |

A check that was not made is an error in the JUnit, not a skipped test, because
most viewers show skipped tests as green. Old runs are kept until you delete them.

The logs hold whatever your app prints, so whoever can download the artifact can
read it. The report shows neither the key nor who it belongs to.

## When it fails

| It says | Do this |
|---|---|
| `this .agnt.kdl is not approved here` | Run `agnt allow .` in the job, before `agnt ci run` |
| `something already answers on …` | Another server has the app's address. Stop it, or let `ci` start the app |
| `the app did not come up` | Read `<script>.log`. A slow start needs a higher `ready-timeout` |
| `the mocks did not all start` | The message names each problem. One missing mock ends the run, because the app would call the real service |
| `the app serves the page's scripts and styles` failed | The build lacks a file the recorded page asks for. Build the front end before `agnt ci run`, or record again |
| a playbook is `incomplete` | It could not make a check, and says why. `webhook-duplicate`, for one, counts receipts, so it needs an email mock and an app that sends one. Set up what is missing, or leave the playbook out |
| `every step has a page baseline` | Replay the scenario once with the `replaytest` tool and commit its file |
| `AGNT_CI_LICENSE is empty` | The job was not given the secret. Pull requests from forks get none |

To see a failure on your machine, run `agnt ci run` in the project with your own
license. A playbook with the same seed plays the same story.

## How it runs

The command starts a daemon of its own, on a private socket, and stops it at the
end with everything it started. It neither uses nor disturbs the daemon you work
with, and it never stops a program that holds a port, also when `.agnt.kdl` says
`port-conflict "auto-kill"`. Playbooks run first, in the order you wrote them, then the replays, one at
a time. A replay loads scripts and styles from the app that was just started, and
its pages and data from the recording. It never changes the scenario.

## The team CI key

A build machine is thrown away after the job, so it cannot hold a seat. The team
CI key has no seat and is never installed: the job passes it in
`AGNT_CI_LICENSE`. It works for `agnt ci run` and nothing else.

- **When the variable is set, only it counts.** An expired or damaged key ends
  the run with exit code 2, even where a license is installed. Without the
  variable an installed license with `advanced_testing` is used.
- **Keep it a secret.** It is checked without a network, so a copied key works
  until it expires. agnt takes the variable out of its environment before it
  starts your app, but other programs of the job can still read it.
- **Never give it to code from a fork.** Run the command on pushes, or skip the
  job for forks so that the skip shows.

More: [licensing.md](licensing.md#team-ci-key).
