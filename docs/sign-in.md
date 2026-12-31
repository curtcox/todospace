# Signing a machine in as a worker

```bash
pnpm todospace sign-in --url https://tasks.example.com
```

asks the instance who issues its credentials and for which site, installs the `dba` command if there is none
(`npm install --global @devicebasedauth/cli`), and prints a link. Open it signed in to your devicebasedauth.org account, check what is asked for, and
approve it. The command waits for that, tries the credential, and prints the variables that the other
commands read.

It asks for what a worker's calls need: to ask for work and report it, report new tasks, and read tasks. It never asks for an owner's rights. The key stays on the machine, in the operating system's
secret store where there is one, in the dba profile `todospace` or the one `--dba` names.

It can be run at any time:

- With a credential that works it changes nothing, and says who is signed in.
- After a run that was cut short, it goes on waiting for the same link, which is good for 15 minutes, or as long as `--wait-s` says.
- With one that has run out, it asks again. One that was revoked, or a link that was denied, it replaces only with `--again`.
- A profile that is signed in to another site, or for less than a worker does, is left alone: name another with `--dba`.

An instance in local mode needs none of this: `--as <name>` will do.

## In a cloud session

A cloud session, such as Claude Code on the web, starts on a new machine with neither the sign-in nor, often, the
hosts it needs.

**Hosts.** Let its environment reach the instance's own host, `devicebasedauth.org`, and npm's registry
(`registry.npmjs.org`) to install `dba`. In Claude Code on the web, edit the environment: under **Network access** choose **Limited**, put the
first two in **Allowed domains**, a line each, and leave **Allow package managers** on for the third. The command names
the hosts that did not answer, all at once.

**The sign-in.** The key is made in the session and goes when its machine does, so there are two ways:

- **Approve each session.** Have the session run the command, and open the link that it prints. If the
  session cuts long commands short, that does no harm: it runs the command again, and the link stays the same.
- **An enrollment token**, which signs in up to a number of machines, for some days, without asking you. Make one on
  a machine of yours that may (`dba --help`, under `enrollment-tokens`), for a worker's actions and nothing else. (An instance may have another name than `todospace` before the colons: its
  `/v1/sign-in` says which, as `namespace`.)

  ```bash
  dba enrollment-tokens create --aud tasks.example.com --action todospace:work:ask --action todospace:work:report --action todospace:tasks:report --action todospace:tasks:read --max-uses 20 --days 7 --out token.txt
  ```

  Then give it to the session as the variable `DBA_ENROLLMENT_TOKEN`. **Whoever can read it can sign in as a worker of yours**
  until it runs out, and everyone who uses an environment can read its variables: put it only in one that is yours alone. `dba enrollment-tokens revoke`
  stops it; the machines that it signed in keep their credentials until those are revoked too.

A credential for each session is also a worker for each, so two sessions can each hold a task. Sessions that share a
machine share its sign-in, and hold one between them.

## What checks it

- `cli/test/sign-in.test.ts`, with stand-ins for `dba`, npm, the issuer and the instance.
