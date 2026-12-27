import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register } from 'claude-code'

import type { Branch, GitEvent, Snapshot } from '../types'
import {
  GRAPH_FORMAT, REFLOG_DATE, REFLOG_FORMAT, REF_FORMAT,
  folderOf, newest, parseEvents, parseRefs, parseStatus, parseWorktrees, renamedFrom,
} from './git'
import { layout, mainline, parseCommits } from './graph'

const PANE = 'worktrees'
const TITLE = 'Worktrees'
const MAX_BRANCHES = 12
const MAX_EVENTS = 30
// The base's lane is green, as its name is; the others take turns.
const LANES = ['warning', 'suggestion', 'claude'] as const
const laneColor = (lane: number) => (lane === 0 ? 'success' : (LANES[(lane - 1) % LANES.length] ?? 'suggestion'))

const snapshot = atom({ plugin: 'worktree-pane', key: 'snapshot' } as const, null, { shape: 'snapshot-1' })
const gone = atom({ plugin: 'worktree-pane', key: 'gone' } as const, [], { shape: 'gone-1' })
const touched = atom({ plugin: 'worktree-pane', key: 'touched' } as const, '', { shape: 'touched-1' })
const pinned = atom({ plugin: 'worktree-pane', key: 'pinned' } as const, '', { shape: 'pinned-1' })
const isDismissed = atom({ plugin: 'worktree-pane', key: 'isDismissed' } as const, false, { shape: 'dismissed-1' })

type Engine = EngineInterface

async function git($: Engine, cwd: string, args: readonly string[]): Promise<string | null> {
  try {
    const ran = await $.process.run(['git', '--no-optional-locks', ...args], { cwd, timeoutMs: 10_000 })
    return ran.exitCode === 0 ? ran.stdout : null
  } catch {
    return null
  }
}

// base sha + branch sha -> whether the base already holds the branch's content.
const mergedCache = new Map<string, boolean>()

async function isContained($: Engine, root: string, base: string, baseSha: string, branch: string, sha: string) {
  const key = `${baseSha}:${sha}`
  const known = mergedCache.get(key)
  if (known !== undefined) return known
  // A squash merge leaves no ancestry, but merging the branch again changes nothing.
  const tree = await git($, root, ['rev-parse', `${base}^{tree}`])
  const merged = await git($, root, ['merge-tree', '--write-tree', base, `refs/heads/${branch}`])
  const isMerged = tree !== null && merged !== null && merged.trim() === tree.trim()
  mergedCache.set(key, isMerged)
  return isMerged
}

async function repoAt($: Engine, folder: string): Promise<{ top: string; common: string } | null> {
  if (folder === '') return null
  const out = await git($, folder, ['rev-parse', '--path-format=absolute', '--show-toplevel', '--git-common-dir'])
  const [top = '', common = ''] = (out ?? '').split('\n')
  return top === '' ? null : { top, common }
}

async function look($: Engine): Promise<Snapshot | null> {
  const cwd = await $.session.cwd()
  const pin = await read($, pinned)
  const last = await read($, touched)
  // The session's own repository wins; the last one worked in stands in for none.
  const repo = pin !== '' ? await repoAt($, pin) : ((await repoAt($, cwd)) ?? (await repoAt($, last)))
  if (!repo) return null
  const own = await repoAt($, cwd)
  const recent = await repoAt($, last)
  const here = own?.common === repo.common ? own.top : recent?.common === repo.common ? recent.top : repo.top

  const { top } = repo
  const [listed, head, locals] = await Promise.all([
    git($, top, ['worktree', 'list', '--porcelain']),
    git($, top, ['symbolic-ref', '--short', 'refs/remotes/origin/HEAD']),
    git($, top, ['for-each-ref', '--sort=-committerdate', '--format=%(refname:lstrip=2)', 'refs/heads']),
  ])
  const worktrees = parseWorktrees(listed ?? '')
  const names = (locals ?? '').split('\n').filter(name => name !== '')
  const root = worktrees[0]?.path ?? top
  const wanted = (head ?? '').trim().replace(/^origin\//, '')
  const base = [wanted, 'main', 'master', worktrees[0]?.branch ?? '', names[0] ?? ''].find(name => name !== '' && names.includes(name)) ?? ''

  const refs = base === '' ? [] : parseRefs((await git($, top, ['for-each-ref', '--sort=-committerdate', `--format=${REF_FORMAT(`refs/heads/${base}`)}`, 'refs/heads'])) ?? '')
  const checkedOut = new Set(worktrees.map(tree => tree.branch))
  const rank = (name: string) => (name === base ? 0 : checkedOut.has(name) ? 1 : 2)
  const ordered = [...refs].sort((a, b) => rank(a.name) - rank(b.name))
  const kept = ordered.slice(0, MAX_BRANCHES)
  const baseSha = refs.find(ref => ref.name === base)?.sha ?? ''

  const branches: Branch[] = await Promise.all(
    kept.map(async ref => {
      const tree = worktrees.find(one => one.branch === ref.name)
      const status = tree ? parseStatus((await git($, tree.path, ['status', '--porcelain'])) ?? '') : { changes: 0, conflicts: 0 }
      const isMerged =
        ref.name !== base && (ref.ahead === 0 ? ref.behind > 0 : await isContained($, top, `refs/heads/${base}`, baseSha, ref.name, ref.sha))
      return { ...ref, ...status, isMerged, path: tree?.path ?? '', isHere: tree?.path === here }
    }),
  )
  for (const tree of worktrees.filter(one => one.branch === '')) {
    const status = parseStatus((await git($, tree.path, ['status', '--porcelain'])) ?? '')
    branches.push({
      name: `(no branch) ${tree.sha}`, sha: tree.sha, ahead: 0, behind: 0, toPush: 0, toPull: 0,
      hasUpstream: false, isMerged: false, path: tree.path, isHere: tree.path === here, ...status,
    })
  }

  const remotes = (await git($, top, ['for-each-ref', '--format=%(refname)', ...kept.map(ref => `refs/remotes/origin/${ref.name}`), 'refs/remotes/none'])) ?? ''
  const remoteRefs = remotes.split('\n').filter(ref => ref !== '')
  const heads = kept.map(ref => `refs/heads/${ref.name}`)
  const [log, reflog, clock] = await Promise.all([
    heads.length === 0 ? null : git($, top, ['log', '--topo-order', '-n', '40', '--decorate-refs=refs/heads', '--decorate-refs=refs/remotes/origin', '--decorate-refs=refs/tags', `--format=${GRAPH_FORMAT}`, ...heads, ...remoteRefs, '--']),
    heads.length === 0 ? null : git($, top, ['log', '-g', `--date=${REFLOG_DATE}`, `--format=${REFLOG_FORMAT}`, ...heads, ...remoteRefs, 'HEAD', '--']),
    $.process.run(['date', '+%s|%H:%M|%b %d']).then(ran => ran.stdout.trim(), () => ''),
  ])
  const [at = '0', time = '', day = ''] = clock.split('|')
  const tips = ((await git($, top, ['for-each-ref', '--format=%(refname) %(objectname)', `refs/heads/${base}`, `refs/remotes/origin/${base}`])) ?? '').split('\n')
  const tip = (ref: string) => tips.find(line => line.startsWith(`${ref} `))?.split(' ')[1] ?? ''
  const commits = parseCommits(log ?? '')
  const events = parseEvents(reflog ?? '', MAX_EVENTS)

  // Git deletes a branch's log with the branch, so removals are seen by comparing.
  const before = await read($, snapshot)
  if (before && before.root === root && before.hidden === 0) {
    const paths = new Set(worktrees.map(tree => tree.path))
    const said: string[] = []
    const kept: GitEvent[] = []
    const renamed = renamedFrom(events)
    for (const old of before.branches) {
      if (old.path !== '' && !paths.has(old.path)) said.push(`removed worktree ${old.path.split('/').pop()}`)
      if (!old.name.startsWith('(') && !names.includes(old.name) && !renamed.has(old.name)) {
        said.push(`deleted branch ${old.name} (last seen at ${old.sha})`)
        kept.push(...before.events.filter(event => event.text.split(/[ :]/).includes(old.name)))
      }
    }
    if (said.length > 0) {
      await update($, gone, list => newest([...said.map(text => ({ at: Number(at), time, day, text })), ...kept, ...list], MAX_EVENTS))
    }
  } else if (before && before.root !== root) {
    await update($, gone, () => [])
  }

  return {
    root, name: root.split('/').pop() ?? root, base, branches,
    hidden: Math.max(0, refs.length - kept.length),
    graph: layout(commits, mainline(commits, tip(`refs/heads/${base}`), tip(`refs/remotes/origin/${base}`))),
    events,
    readAt: day === '' ? '' : `${day} ${time}`,
  }
}

let running: Promise<void> | null = null
let isStale = false

/** Reads the repository again; calls that arrive meanwhile share one more read. */
function refresh($: Engine): Promise<void> {
  if (running) {
    isStale = true
    return running
  }
  running = (async () => {
    try {
      do {
        isStale = false
        const before = await read($, snapshot)
        const now = await look($)
        await update($, snapshot, () => now)
        const count = (one: Snapshot | null) => one?.branches.filter(branch => branch.path !== '').length ?? 0
        const isNew = now !== null && before?.root === now.root && count(now) > count(before)
        if (isNew && !(await read($, isDismissed)) && !(await isOpen($))) await $.ui.open({ id: PANE, title: TITLE })
      } while (isStale)
    } catch (error) {
      $.ui.log(`could not read the repository: ${String(error)}`, { to: 'debug' })
    } finally {
      running = null
    }
  })()
  return running
}

const isOpen = async ($: Engine) => (await $.ui.panes()).some(pane => pane.id === PANE)

const EDITS = new Set(['Edit', 'Write', 'NotebookEdit'])
const MOVES = new Set(['EnterWorktree', 'ExitWorktree'])

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    const started = await next(e)
    await $.command.register({
      name: 'tree',
      description: "Show or hide the pane that follows this repository's worktrees and branches",
      argumentHint: '[folder | auto]',
    })
    void refresh($)
    return started
  })

  on('command.run', { command: 'tree' }, async ($, e) => {
    const asked = e.args.trim()
    if (asked === '' && (await isOpen($))) {
      await update($, isDismissed, () => true)
      await $.ui.close({ id: PANE })
      return { text: 'Worktree pane closed.' }
    }
    if (asked !== '') {
      const home = (await $.process.run(['sh', '-c', 'printf %s "$HOME"'])).stdout
      const path = asked === 'auto' ? '' : (folderOf(`cd '${asked}'`, await $.session.cwd(), home) ?? '')
      if (path !== '' && !(await repoAt($, path))) return { text: `${asked} is not in a git repository.` }
      await update($, pinned, () => path)
    }
    await update($, isDismissed, () => false)
    await $.ui.open({ id: PANE, title: TITLE })
    void refresh($)
    return { text: 'Worktree pane opened. /tree again closes it.' }
  })

  on('ui.close', async ($, e, next) => {
    if (e.id === PANE && e.origin.kind === 'person') await update($, isDismissed, () => true)
    return next(e)
  })

  on('tool.call', async ($, e, next) => {
    const ran = await next(e)
    const isShell = e.tool === 'Bash'
    if (!isShell && !EDITS.has(e.tool) && !MOVES.has(e.tool)) return ran
    void (async () => {
      const input = e as unknown as { command?: string; file_path?: string }
      let folder: string | null = null
      if (isShell && input.command) {
        const home = /(~|\$HOME)/.test(input.command) ? (await $.process.run(['sh', '-c', 'printf %s "$HOME"'])).stdout : ''
        folder = folderOf(input.command, await $.session.cwd(), home)
      } else if (input.file_path?.startsWith('/')) {
        folder = input.file_path.replace(/\/[^/]*$/, '') || '/'
      }
      if (folder !== null && (await repoAt($, folder))) await update($, touched, () => folder ?? '')
      // With the pane closed only something that can add a worktree is worth a read.
      const mayMatter = MOVES.has(e.tool) || (isShell && /\b(git|gh|claude|hq)\b/.test(input.command ?? ''))
      if (mayMatter || (await isOpen($))) await refresh($)
    })().catch(error => $.ui.log(`after a tool call: ${String(error)}`, { to: 'debug' }))
    return ran
  })

  on('turn.start', async ($, e, next) => {
    if (await isOpen($)) void refresh($)
    return next(e)
  })

  on('turn.complete', async ($, e, next) => {
    if (await isOpen($)) void refresh($)
    return next(e)
  })

  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => {
    const { Box, Text, Button } = $.ui.resolve(e)
    const view = await read($, snapshot)
    const removed = await read($, gone)
    if (!view) {
      return (
        <Box flexDirection="column">
          <Text dimColor>No git repository here yet. The pane fills in once work starts in one, or run /tree with a folder.</Text>
        </Box>
      )
    }
    const wide = e.props.bodyColumns
    const trees = view.branches.filter(branch => branch.path !== '')
    const loose = view.branches.filter(branch => branch.path === '')
    const events = newest([...removed, ...view.events], 8)
    const today = view.readAt.slice(0, 6)
    const used = 11 + trees.length * 2 + (loose.length > 0 ? loose.length + 2 : 0) + events.length
    const graph = view.graph.slice(0, Math.max(8, (e.viewport?.rows ?? 40) - used))
    const rail = Math.min(14, Math.max(2, ...graph.map(row => row.rail.length)) + 1)

    const standing = (branch: Branch) => {
      if (branch.name === view.base) {
        if (!branch.hasUpstream) return <Text dimColor>not on a remote</Text>
        if (branch.toPush + branch.toPull === 0) return <Text color="success">matches origin</Text>
        return <Text color="warning">{[branch.toPush > 0 ? `${branch.toPush} to push` : '', branch.toPull > 0 ? `${branch.toPull} to pull` : ''].filter(Boolean).join(', ')}</Text>
      }
      if (branch.isMerged) return <Text color="success">{`already in ${view.base}`}</Text>
      if (branch.name.startsWith('(')) return <Text dimColor>detached</Text>
      if (branch.ahead + branch.behind === 0) return <Text dimColor>{`same as ${view.base}`}</Text>
      const pushed = !branch.hasUpstream ? ' · not pushed' : branch.toPush > 0 ? ` · ${branch.toPush} to push` : ''
      return <Text><Text color="warning">{`↑${branch.ahead} ↓${branch.behind}`}</Text><Text dimColor>{pushed}</Text></Text>
    }
    const work = (branch: Branch) =>
      branch.conflicts > 0 ? <Text color="error">{`${branch.conflicts} in conflict`}</Text>
      : branch.changes > 0 ? <Text color="warning">{`${branch.changes} uncommitted`}</Text>
      : <Text dimColor>clean</Text>
    const when = (event: GitEvent) => (event.day === today ? event.time : event.day)

    const graphPart = (
      <Box flexDirection="column">
        <Box marginTop={1}><Text dimColor>GRAPH</Text></Box>
        {graph.map(row => (
          <Text wrap="truncate">
            {Array.from({ length: Math.ceil((rail + 1) / 2) }, (_, lane) => (
              <Text color={laneColor(lane)}>{row.rail.padEnd(rail).slice(Math.max(0, lane * 2 - 1), Math.min(rail, lane * 2 + 1))}</Text>
            ))}
            {row.sha !== '' && <Text dimColor>{row.sha} </Text>}
            {row.refs.length > 0 && <Text bold color={laneColor(Math.max(0, row.rail.indexOf('●')) / 2)}>{row.refs.join(' ')} </Text>}
            {row.subject}
          </Text>
        ))}
      </Box>
    )
    const eventPart = (
      <Box flexDirection="column">
        <Box marginTop={1}><Text dimColor>JUST HAPPENED</Text></Box>
        {events.length === 0 && <Text dimColor>  nothing recorded yet</Text>}
        {events.map((event, index) => (
          <Text wrap="truncate" dimColor={event.day !== today}>
            <Text dimColor>{when(event).padEnd(7)}</Text><Text bold={index === 0}>{event.text}</Text>
          </Text>
        ))}
      </Box>
    )
    // Inline, the pane is short: what just happened matters more than the graph.
    const isDocked = e.props.placement === 'dock'

    return (
      <Box flexDirection="column" width={wide}>
        <Box justifyContent="space-between">
          <Text bold wrap="truncate">{view.name}</Text>
          <Button key="refresh" plain hotkey="r" onPress={() => refresh($)}>refresh</Button>
        </Box>

        <Box marginTop={1}><Text dimColor>WORKTREES</Text></Box>
        {trees.map(branch => (
          <Box flexDirection="column">
            <Text wrap="truncate" bold={branch.isHere}>
              <Text color={branch.isHere ? 'success' : undefined}>{branch.isHere ? '● ' : '○ '}</Text>
              {branch.name}{branch.isHere ? <Text color="success">  ← here</Text> : ''}
            </Text>
            <Text wrap="truncate">{'  '}{standing(branch)}<Text dimColor> · </Text>{work(branch)}</Text>
          </Box>
        ))}

        {loose.length > 0 && (
          <Box flexDirection="column" marginTop={1}>
            <Text dimColor>BRANCHES WITH NO WORKTREE</Text>
            {loose.map(branch => <Text wrap="truncate">{'  '}{branch.name}  {standing(branch)}</Text>)}
            {view.hidden > 0 && <Text dimColor>{`  and ${view.hidden} older`}</Text>}
          </Box>
        )}

        {isDocked ? [graphPart, eventPart] : [eventPart, graphPart]}
      </Box>
    )
  })
}
