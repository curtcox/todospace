// What the repository holds, as the checks see it: files git tracks (or would), what .gitignore
// leaves out, and which TASKS.md tasks are still open.
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

export interface Repo {
  root: string;
  /** Repository-relative paths of tracked and untracked-but-not-ignored files. */
  files: string[];
  /** Whether a path lies in a folder .gitignore leaves out (build output, installs). */
  isIgnored: (path: string) => boolean;
  /** Whether a repository-relative path is on disk now. */
  exists: (path: string) => boolean;
  /** Anchors (without ^) of TASKS.md tasks not yet done. */
  openTasks: Set<string>;
}

const git = (root: string, args: string[], input?: string) =>
  execFileSync("git", args, { cwd: root, encoding: "utf8", input, stdio: ["pipe", "pipe", "ignore"] });

/** Anchors of open tasks: a Tasklines task line not closed by [x] (done) or [-] (cancelled) that carries ^anchor. */
export function openTaskAnchors(tasks: string): Set<string> {
  const open = new Set<string>();
  for (const line of tasks.split("\n")) {
    const m = /^\s*- \[([^xX-])\] .*?\^([\w-]+)/.exec(line);
    if (m?.[2] !== undefined) open.add(m[2]);
  }
  return open;
}

export function readRepo(root: string): Repo {
  const files = git(root, ["ls-files", "--cached", "--others", "--exclude-standard"]).split("\n").filter(Boolean);
  const cache = new Map<string, boolean>();
  // A probe under the folder: git matches a directory-only pattern (build/) even before the
  // folder is built.
  const probe = (dir: string) => {
    let hit = cache.get(dir);
    if (hit === undefined) {
      try {
        git(root, ["check-ignore", "-q", "--no-index", "--stdin"], `${dir}/x\n`);
        hit = true;
      } catch {
        hit = false;
      }
      cache.set(dir, hit);
    }
    return hit;
  };
  // Shortest ancestor first: git refuses a path through a symlink, which pnpm's installs are full of.
  const isIgnored = (path: string) => {
    const parts = path.split("/");
    return parts.some((_, i) => probe(parts.slice(0, i + 1).join("/")));
  };
  return { root, files, isIgnored, exists: (path) => existsSync(join(root, path)), openTasks: openTaskAnchors(readFileSync(join(root, "TASKS.md"), "utf8")) };
}
