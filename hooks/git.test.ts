import { expect, test } from 'claude-code/testing'

import { folderOf, parseEvents, parseRefs, parseStatus, parseWorktrees, renamedFrom } from './git'

const log = (ref: string, sha: string, at: number, what: string) =>
  `${sha}\x1f${ref}@{${at}|16:${at}|Dec 26}\x1f${what}`

test('reflog entries become plain sentences, newest first', async () => {
  const text = [
    log('refs/heads/feat', 'bbb', 20, 'commit: Add a'),
    log('refs/heads/feat', 'aaa', 10, 'branch: Created from HEAD'),
    log('refs/heads/main', 'ccc', 40, 'pull -q --ff-only: Fast-forward'),
    log('refs/heads/main', 'bbb', 30, 'merge feat: Fast-forward'),
    log('refs/heads/main', 'aaa', 5, 'commit (initial): Start: here'),
    log('refs/remotes/origin/main', 'ccc', 39, 'pull -q --ff-only: fast-forward'),
    log('refs/remotes/origin/main', 'aaa', 6, 'update by push'),
    log('HEAD', 'aaa', 11, 'checkout: moving from main to feat'),
    log('HEAD', 'bbb', 20, 'commit: Add a'),
  ].join('\n')
  expect(parseEvents(text, 20).map(event => event.text)).toEqual([
    'pulled main, fast-forward: bbb → ccc',
    'fast-forwarded main to feat: aaa → bbb',
    'committed bbb on feat: Add a',
    'switched from main to feat',
    'created feat from aaa',
    'pushed origin/main: aaa',
    'committed aaa on main: Start: here',
  ])
})

test('interleaved logs keep where each ref moved from', async () => {
  const text = [
    log('refs/heads/main', 'ccc', 30, 'merge x: Fast-forward'),
    log('refs/heads/feat', 'bbb', 20, 'commit: B'),
    log('refs/heads/main', 'aaa', 10, 'commit: A'),
  ].join('\n')
  expect(parseEvents(text, 1)[0]?.text).toBe('fast-forwarded main to x: aaa → ccc')
})

test('worktrees, refs, and status parse', async () => {
  const trees = parseWorktrees(
    'worktree /r\nHEAD 1234567890\nbranch refs/heads/main\n\nworktree /w x\nHEAD 2234567890\nbranch refs/heads/a/b\n\nworktree /d\nHEAD 3234567890\ndetached\n\nworktree /p\nHEAD 4\nbranch refs/heads/p\nprunable gone\n',
  )
  expect(trees.map(tree => [tree.path, tree.branch])).toEqual([['/r', 'main'], ['/w x', 'a/b'], ['/d', '']])
  const [ref, lost] = parseRefs('a/b\x1fabc\x1f2 5\x1forigin/a/b\x1fahead 1, behind 3\nx\x1fdef\x1f0 1\x1forigin/x\x1fgone')
  expect([ref?.ahead, ref?.behind, ref?.toPush, ref?.toPull, ref?.hasUpstream]).toEqual([2, 5, 1, 3, true])
  expect(lost?.hasUpstream).toBe(false)
  expect(parseStatus('UU a\n M b\n?? c\n')).toEqual({ changes: 3, conflicts: 1 })
})

test('the folder of a shell command is found', async () => {
  expect(folderOf('cd ~/code/x && git status', '/', '/h')).toBe('/h/code/x')
  expect(folderOf('git -C "/a b" log', '/', '/h')).toBe('/a b')
  expect(folderOf('cd /a; cd b', '/', '/h')).toBe('/a/b')
  expect(folderOf('cd $X; ls', '/', '/h')).toBe(null)
})

test('a rename is not a deletion, and commit ids are short', async () => {
  const text = [
    log('refs/heads/new', 'aaa', 20, 'Branch: renamed refs/heads/old to refs/heads/new'),
    log('refs/heads/new', 'aaa', 10, 'branch: Created from 58cfafe5a21e823e1674038813d780a290d1b4aa'),
  ].join('\n')
  const events = parseEvents(text, 9)
  expect(events.map(event => event.text)).toEqual(['renamed old to new', 'created new from 58cfafe'])
  expect([...renamedFrom(events)]).toEqual(['old'])
})
