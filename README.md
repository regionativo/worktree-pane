# worktree-pane

A pane beside the Claude Code chat that follows a repository's worktrees and branches while you work: what is checked out where, what is merged, and what just happened, in plain words.

![The pane docked beside a Claude Code chat, listing three worktrees, two other branches, a commit graph and recent events](docs/pane.png)

## Use

| Command | What it does |
| --- | --- |
| `/tree` | open or close the pane |
| `/tree FOLDER` | follow the repository in that folder |
| `/tree auto` | go back to the session's repository, or the last one worked in |

It opens by itself when a worktree is added and the terminal is wide enough. Once you close it, it stays closed until `/tree`.

- **Worktrees**: commits ahead and behind the main branch, uncommitted and conflicting files, and which one you are in.
- **Branches with no worktree**: "already in main" includes squash merges, found by checking that merging the branch again would change nothing.
- **Graph**: recent commits of those branches.
- **Just happened**: read from git's reflog, so work done in another terminal shows too.

It reads again after Claude's commands and at the start and end of a turn. It never polls: press `r` in the pane, or click refresh, after using git elsewhere.

Later, one branch has been merged and its worktree removed, while another has a conflict to resolve:

![The pane after a merge: main has 3 commits to push, checkout-redesign has 1 file in conflict, and the removed worktree and branch are listed under Just happened](docs/after-merge.png)

The screens are mockups: the pane's own output for a made-up repository, drawn in an example window.

## Install

    /plugin install worktree-pane --marketplace regionativo/worktree-pane

From a local checkout, give its folder in place of `regionativo/worktree-pane`; edits then load with `/reload-plugins`.

Needs git 2.41 or newer and a version of Claude Code that supports plugin code modules (tested with 2.1.358). It is tested on macOS and uses `sh` and `date`, so it should also run on Linux; native Windows is untested.

### What it runs

- `git`, to read the repository. It never changes your branches or files. Checking for squash merges can leave a few unused objects in the `.git` folder, which git cleans up by itself.
- `date`, for the time, and `sh`, to look up your home folder.

After Claude runs a shell command or edits a file, the pane looks at the command or the file's path to find the repository being worked in. It doesn't change or approve what Claude does, and it sends nothing anywhere.

## Develop

    claude plugin validate .
    claude plugin test .

`hooks/git.ts` parses git's output, `hooks/register.tsx` runs git and draws the pane, and `types/index.d.ts` declares the stored state.

## License

[MIT](LICENSE)
