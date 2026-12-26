export type Branch = {
  name: string
  sha: string
  ahead: number
  behind: number
  toPush: number
  toPull: number
  hasUpstream: boolean
  isMerged: boolean
  /** Empty when no worktree has this branch checked out. */
  path: string
  changes: number
  conflicts: number
  isHere: boolean
}

export type GraphRow = { rail: string; sha: string; refs: string[]; subject: string }

export type GitEvent = { at: number; time: string; day: string; text: string }

export type Snapshot = {
  root: string
  name: string
  base: string
  branches: Branch[]
  hidden: number
  graph: GraphRow[]
  events: GitEvent[]
  readAt: string
}

declare module 'claude-code' {
  interface PluginState {
    'worktree-pane': {
      snapshot: Shaped<Snapshot | null>
      /** Branches and worktrees that went away, which git keeps no log of. */
      gone: Shaped<GitEvent[]>
      /** The folder last worked in, for a session that starts outside a repo. */
      touched: Shaped<string>
      pinned: Shaped<string>
      isDismissed: Shaped<boolean>
    }
  }
}
