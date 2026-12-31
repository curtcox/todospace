# GitHub Actions

`actions/` holds two actions for a repository's workflows (PLAN §8.7), in the style of dba-actions:

- **`todospace-report`** reports something that needs doing, such as a job that failed, as a task.
- **`todospace-done`** finishes the tasks a pull request says it closes, once it has merged.

Neither takes a stored secret. `setup-dba` gives the job a short-lived devicebasedauth.org credential,
and the actions sign each call with it.

## Set up

1. An owner invites the account that CI acts for into the organization, as a worker, limited to the queues it may use.
2. That account makes a trust policy at devicebasedauth.org for the repository and its main branch, for the instance's host. For
   `todospace-report` it grants `todospace:tasks:report`, for `todospace-done` `todospace:work:report`, each on `org:<org_…>`, or
   on `queue:<org_…>/<name>` for one queue. (An instance may have another name before the colon: its `/v1/sign-in` says which,
   as `namespace`.)
3. A step runs `setup-dba` with the policy's id. The job needs `permissions: id-token: write`.

In these examples, replace `<owner>/<repo>` with where this repository is, and each `<commit>` with a commit you have read.

## A failure as a task

```yaml
jobs:
  test:
    runs-on: ubuntu-latest
    permissions:
      contents: read
      id-token: write
    steps:
      # … the job's own steps …
      - if: failure() && github.ref == 'refs/heads/main'
        uses: curtcox/dba-actions/setup-dba@<commit>
        with:
          policy: wtp_…
      - if: failure() && github.ref == 'refs/heads/main'
        uses: <owner>/<repo>/actions/todospace-report@<commit>
        with:
          url: https://tasks.example.com
          organization: org_…
          queue: ci
```

The first failure makes a task, with a note that has the run and the commit as evidence. While that task is
unfinished, each later failure adds a note to it. Once it is done, the next failure makes a new task, related to the
last. If someone cancelled it, nothing more is reported.

What counts as the same problem is the `id` input: by default the workflow and the job, so the jobs of a matrix share a task.
Give a test's name for a task for each test. The other inputs, `title`, `details`, `needs`, `importance` and
`tags`, say what the task is: [action.yml](../actions/todospace-report/action.yml) has them all.

## A merged pull request finishes its tasks

```yaml
on:
  pull_request:
    types: [closed]
jobs:
  done:
    if: github.event.pull_request.merged
    runs-on: ubuntu-latest
    permissions:
      id-token: write
    steps:
      - uses: curtcox/dba-actions/setup-dba@<commit>
        with:
          policy: wtp_…
      - uses: <owner>/<repo>/actions/todospace-done@<commit>
        with:
          url: https://tasks.example.com
          organization: org_…
```

In the pull request's description, a line for each task, or several on one line:

```
Closes-Task: tsk_…
```

Each is finished by `finish_task`, with the pull request and the merge as evidence. If a worker on the same account
still holds the task, such as the agent that opened the pull request, that worker's attempt is what is
finished. A task done already is passed over, so the job can be run again. The step fails, after finishing
the rest, if a task waits for something, was cancelled or split, or is held by a worker on another account.

GitHub gives no OIDC token to a pull request from a fork, so those finish nothing. Whoever can edit a description
chooses the tasks: read it before merging, and limit the trust policy to a queue if that matters.

## A file the job made

Both actions take `artifacts`: files to go with the evidence, such as the report a merge built, or the screenshot of a test that
failed. They don't publish them. [hashbin-publish](https://github.com/curtcox/dba-actions#hashbin-publish) does, with the
same credential, and has devicebasedauth.org sign a statement of the repository, commit, workflow and run that made it, which
it takes from GitHub's own token and not from the job. Give the action here what that step put out:

```yaml
    permissions:
      contents: read
      id-token: write
    steps:
      - uses: actions/checkout@<commit>
        with:
          ref: ${{ github.event.pull_request.merge_commit_sha }}
      - run: ./build-report.sh   # makes dist/report.html
      - uses: curtcox/dba-actions/setup-dba@<commit>
        with:
          policy: wtp_…
      - id: publish
        uses: curtcox/dba-actions/hashbin-publish@<commit>
        with:
          path: dist/report.html
          content-type: text/html
      - uses: <owner>/<repo>/actions/todospace-done@<commit>
        with:
          url: https://tasks.example.com
          organization: org_…
          artifacts: ${{ steps.publish.outputs.cid }}
```

Each file adds two links to the evidence:

- **`t256:…`**, its exact content: the ID is made from the bytes, so whoever fetches it can check it.
- **Its page at HashBin**, which shows who built it, such as "Built by GitHub Actions in acme/site at a94a8fe". Its signed statement can be
  checked without trusting todospace or HashBin: `https://hashbin.org/api/content/<cid>/provenance`.

For several files, give their outputs separated by spaces or lines, up to 24. For another HashBin than hashbin.org, give the `url` output.

- The trust policy also needs `hashbin.org` among its sites, with `hashbin:content:write`, and its owner's HashBin account pays.
  This is not the key an owner gives todospace ([results.md](results.md)).
- **Anyone with the link can read the file, and it can't be taken back.** It is not looked through for credentials.
- The page shows no statement for a file published with `provenance: false`, and one of 64 bytes or less has no page: its link holds it.
  The action does not check that there is one.

## What checks it

- `actions/test/`: what each `action.yml` passes on, and what is read from a description and written for GitHub.
- `e2e/tests/actions.spec.ts`: both, run as a job runs them, against a local-mode instance.
- Tried on GitHub's runners on 2026-12-24, from a branch since deleted: both `action.yml`s in a job with a local-mode
  instance and a stand-in for the dba CLI; and `todospace-report` used from another place by a commit's id, which here is a 64-digit SHA-256.

Not tried yet: signing in with a real trust policy, and `hashbin-publish` before either action, in a real workflow.
