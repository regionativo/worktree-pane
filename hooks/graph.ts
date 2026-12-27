// Lays commits out in lanes. The base branch always has the first lane, so a
// branch shows beside it even while the base has no newer commit of its own.
import type { GraphRow } from '../types'

export type Commit = { id: string; sha: string; parents: string[]; refs: string[]; subject: string }

/** `text` is `git log --topo-order` in GRAPH_FORMAT: children before parents. */
export function parseCommits(text: string): Commit[] {
  return text.split('\n').filter(line => line !== '').map(line => {
    const [id = '', sha = '', parents = '', refs = '', subject = ''] = line.split('\x1f')
    const names = refs
      .split(', ')
      .map(ref => ref.replace('HEAD -> ', ''))
      .filter(ref => ref !== '' && ref !== 'HEAD' && !ref.endsWith('/HEAD'))
    return {
      id, sha, subject,
      parents: parents.split(' ').filter(parent => parent !== ''),
      // origin/x beside x says nothing more; apart, each shows on its own commit.
      refs: names.filter(name => !(name.startsWith('origin/') && names.includes(name.slice('origin/'.length)))),
    }
  })
}

/** The base branch's own commits: first parents, from origin's copy when that is ahead. */
export function mainline(commits: Commit[], baseId: string, remoteId: string): string[] {
  const byId = new Map(commits.map(commit => [commit.id, commit]))
  const walk = (from: string) => {
    const chain: string[] = []
    for (let id: string | undefined = from; id !== undefined && byId.has(id); id = byId.get(id)?.parents[0]) chain.push(id)
    return chain
  }
  const remote = walk(remoteId)
  return remote.includes(baseId) ? remote : walk(baseId)
}

export function layout(commits: Commit[], main: string[]): GraphRow[] {
  const isMain = new Set(main)
  // What each lane is waiting to draw next; null is a free lane.
  const lanes: (string | null)[] = [main[0] ?? null]
  const rows: GraphRow[] = []

  const draw = (marks: Map<number, string>, from = 0, to = 0) => {
    const last = Math.max(lanes.length - 1, ...marks.keys())
    let rail = ''
    for (let lane = 0; lane <= last; lane++) {
      const isCrossed = lane > from && lane < to
      if (lane > 0) rail += lane > from && lane <= to ? '─' : ' '
      rail += marks.get(lane) ?? (lanes[lane] ? (isCrossed ? '┼' : '│') : isCrossed ? '─' : ' ')
    }
    return rail.trimEnd()
  }
  const connect = (marks: Map<number, string>, from: number, to: number) =>
    rows.push({ rail: draw(marks, from, to), sha: '', refs: [], subject: '' })
  const free = () => {
    for (let lane = 1; lane < lanes.length; lane++) if (!lanes[lane]) return lane
    return Math.max(1, lanes.length)
  }

  for (const commit of commits) {
    const waiting = lanes.flatMap((id, lane) => (id === commit.id ? [lane] : []))
    const at = isMain.has(commit.id) ? 0 : (waiting[0] ?? free())
    const joining = waiting.filter(lane => lane !== at)
    if (joining.length > 0) {
      const end = Math.max(...joining)
      connect(new Map([[at, '├'], ...joining.map(lane => [lane, lane === end ? '╯' : '┴'] as [number, string])]), at, end)
      for (const lane of joining) lanes[lane] = null
    }
    lanes[at] = commit.id
    while (lanes.length > 1 && !lanes[lanes.length - 1]) lanes.pop()
    rows.push({ rail: draw(new Map([[at, '●']])), sha: commit.sha, refs: commit.refs, subject: commit.subject })

    const [first, ...others] = commit.parents
    lanes[at] = first ?? null
    for (const parent of others) {
      const known = lanes.findIndex((id, lane) => id === parent && lane !== at)
      const to = known >= 0 ? known : free()
      const [left, right] = [Math.min(at, to), Math.max(at, to)]
      const corner = known >= 0 ? (to > at ? '┤' : '├') : to > at ? '╮' : '╭'
      connect(new Map([[at, to > at ? '├' : '┤'], [to, corner]]), left, right)
      lanes[to] = parent
    }
  }
  return rows
}
