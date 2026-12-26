// Reads git's output. Nothing here runs a command, so the tests can call it.
import type { GitEvent, GraphRow } from '../types'

const SEP = '\x1f'

export type Worktree = { path: string; branch: string; sha: string }
export type Ref = {
  name: string
  sha: string
  ahead: number
  behind: number
  toPush: number
  toPull: number
  hasUpstream: boolean
}

export const REF_FORMAT = (base: string) =>
  ['%(refname:lstrip=2)', '%(objectname:short)', `%(ahead-behind:${base})`, '%(upstream:short)', '%(upstream:track,nobracket)'].join('%1f')
export const REFLOG_FORMAT = '%h%x1f%gD%x1f%gs'
export const REFLOG_DATE = 'format-local:%s|%H:%M|%b %d'
export const GRAPH_FORMAT = '%x1f%h%x1f%D%x1f%s'

const lines = (text: string) => text.split('\n').filter(line => line !== '')

export function parseWorktrees(text: string): Worktree[] {
  const out: Worktree[] = []
  for (const block of text.split('\n\n')) {
    const field = (name: string) =>
      block.split('\n').find(line => line.startsWith(`${name} `))?.slice(name.length + 1) ?? ''
    const path = field('worktree')
    if (path === '' || /^bare$/m.test(block) || /^prunable/m.test(block)) continue
    out.push({ path, sha: field('HEAD').slice(0, 7), branch: field('branch').replace('refs/heads/', '') })
  }
  return out
}

export function parseRefs(text: string): Ref[] {
  return lines(text).map(line => {
    const [name = '', sha = '', counts = '', upstream = '', track = ''] = line.split(SEP)
    const [ahead = 0, behind = 0] = counts.split(' ').map(Number)
    return {
      name,
      sha,
      ahead,
      behind,
      hasUpstream: upstream !== '' && track !== 'gone',
      toPush: Number(/ahead (\d+)/.exec(track)?.[1] ?? 0),
      toPull: Number(/behind (\d+)/.exec(track)?.[1] ?? 0),
    }
  })
}

export function parseStatus(text: string): { changes: number; conflicts: number } {
  const rows = lines(text)
  return { changes: rows.length, conflicts: rows.filter(row => /^(U.|.U|AA|DD) /.test(row)).length }
}

const RAIL: Record<string, string> = { '*': '●', '|': '│', '/': '╱', '\\': '╲', _: '─', '-': '─' }

export function parseGraph(text: string): GraphRow[] {
  return lines(text).map(line => {
    const [rail = '', sha = '', refs = '', subject = ''] = line.split(SEP)
    return {
      rail: rail.trimEnd().replace(/[*|/\\_-]/g, mark => RAIL[mark] ?? mark),
      sha,
      refs: refs
        .split(', ')
        .map(ref => ref.replace('HEAD -> ', ''))
        .filter(ref => ref !== '' && ref !== 'HEAD' && !ref.endsWith('/HEAD')),
      subject,
    }
  })
}

type Entry = { ref: string; sha: string; from: string; at: number; time: string; day: string; what: string }

const short = (ref: string) => ref.replace(/^refs\/(heads|remotes)\//, '')

/** One plain sentence for a reflog entry, or null for bookkeeping. */
export function describe(entry: Entry): string | null {
  const { ref, sha, from, what } = entry
  const moved = from === '' ? sha : `${from} → ${sha}`
  const colon = what.indexOf(': ')
  const verb = colon < 0 ? what : what.slice(0, colon)
  const rest = colon < 0 ? '' : what.slice(colon + 2)

  if (/(^|\/)HEAD$/.test(ref)) {
    const to = /^checkout: moving from (\S+) to (\S+)/.exec(what)
    return to && to[1] !== to[2] ? `switched from ${to[1]} to ${to[2]}` : null
  }
  if (ref.startsWith('refs/remotes/')) {
    return what === 'update by push' ? `pushed ${short(ref)}: ${moved}` : /^(fetch|pull)/.test(what) ? `fetched ${short(ref)}: ${moved}` : null
  }
  const name = short(ref)
  if (verb === 'branch' && rest.startsWith('Created from ')) {
    const source = short(rest.slice('Created from '.length))
    return `created ${name} from ${source === 'HEAD' ? sha : source}`
  }
  if (verb === 'commit (amend)') return `amended ${sha} on ${name}: ${rest}`
  if (verb.startsWith('commit')) return `committed ${sha} on ${name}: ${rest}`
  if (verb === 'cherry-pick' || verb === 'revert') return `${verb} ${sha} on ${name}: ${rest}`
  if (verb.startsWith('merge ')) {
    const source = short(verb.slice('merge '.length))
    return rest === 'Fast-forward' ? `fast-forwarded ${name} to ${source}: ${moved}` : `merged ${source} into ${name} as ${sha}`
  }
  if (verb.startsWith('pull')) {
    return rest === 'Fast-forward' ? `pulled ${name}, fast-forward: ${moved}` : `pulled ${name}: ${moved}`
  }
  if (verb.startsWith('rebase')) return `rebased ${name}: ${moved}`
  if (verb === 'reset') return from === sha ? null : `reset ${name}: ${moved}`
  if (verb === 'clone') return `cloned ${name} at ${sha}`
  if (what.startsWith('Branch: renamed ')) return `renamed ${what.slice('Branch: renamed '.length).replace(/refs\/heads\//g, '')}`
  return null
}

/** `text` is `git log -g` over full ref names, newest first within each ref. */
export function parseEvents(text: string, limit: number): GitEvent[] {
  const entries: Entry[] = []
  // Git interleaves the logs of several refs, so each keeps its own last entry.
  const newerOf = new Map<string, Entry>()
  for (const line of lines(text)) {
    const [sha = '', selector = '', what = ''] = line.split(SEP)
    const found = /^(.*)@\{(\d+)\|([^|]*)\|([^|]*)\}$/.exec(selector)
    if (!found) continue
    const [, ref = '', at = '0', time = '', day = ''] = found
    const newer = newerOf.get(ref)
    if (newer) newer.from = sha
    const entry = { ref, sha, from: '', at: Number(at), time, day, what }
    newerOf.set(ref, entry)
    entries.push(entry)
  }
  const pulls = entries.filter(entry => entry.ref.startsWith('refs/heads/') && entry.what.startsWith('pull'))
  const events: GitEvent[] = []
  for (const entry of entries) {
    // A pull also moves origin/…: say it once.
    const isEcho =
      entry.ref.startsWith('refs/remotes/') &&
      pulls.some(pull => pull.sha === entry.sha && Math.abs(pull.at - entry.at) < 10)
    const said = isEcho ? null : describe(entry)
    if (said !== null) events.push({ at: entry.at, time: entry.time, day: entry.day, text: said })
  }
  return newest(events, limit)
}

export const newest = (events: GitEvent[], limit: number) =>
  events
    .map((event, index) => ({ event, index }))
    .sort((a, b) => b.event.at - a.event.at || a.index - b.index)
    .map(({ event }) => event)
    .filter((event, index, all) => all.findIndex(one => one.at === event.at && one.text === event.text) === index)
    .slice(0, limit)

const unquote = (text: string) => text.replace(/^(['"])(.*)\1$/, '$2')

/** The folder a shell command works in, when it says so. */
export function folderOf(command: string, cwd: string, home: string): string | null {
  let found: string | null = null
  const pattern = /(?:^|[;&|(\n]\s*)cd\s+("[^"]+"|'[^']+'|[^\s;&|)]+)|\bgit\s+-C\s+("[^"]+"|'[^']+'|[^\s;&|)]+)/g
  for (const match of command.matchAll(pattern)) {
    const path = unquote(match[1] ?? match[2] ?? '').replace(/^(~|\$HOME)(?=\/|$)/, home)
    if (path === '' || path.startsWith('-') || path.includes('$')) continue
    found = path.startsWith('/') ? path : `${found ?? cwd}/${path}`
  }
  return found
}
