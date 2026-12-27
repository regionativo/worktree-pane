import { expect, test } from 'claude-code/testing'

import { layout, mainline, parseCommits } from './graph'

/** `spec` is `id:parent,parent` per commit, newest first. */
const rails = (spec: string, base: string, remote = '') => {
  const commits = parseCommits(
    spec.split(' ').map(one => {
      const [id = '', parents = ''] = one.split(':')
      return [id, id, parents.replace(/,/g, ' '), '', id].join('\x1f')
    }).join('\n'),
  )
  return layout(commits, mainline(commits, base, remote)).map(row => `${row.rail} ${row.sha}`.trimEnd())
}

test('a branch ahead of an unmoved main sits beside it', async () => {
  expect(rails('b2:b1 b1:m2 m2:m1 m1:', 'm2')).toEqual(['│ ● b2', '│ ● b1', '├─╯', '● m2', '● m1'])
})

test('after a fast-forward its commits are in the main lane', async () => {
  expect(rails('b1:m2 m2:m1 m1:', 'b1')).toEqual(['● b1', '● m2', '● m1'])
})

test('a merge commit opens a lane and closes it at the fork', async () => {
  expect(rails('m3:m2,b1 b1:m1 m2:m1 m1:', 'm3')).toEqual(['● m3', '├─╮', '│ ● b1', '● │ m2', '├─╯', '● m1'])
})

test('two branches from one commit join it together', async () => {
  expect(rails('a:m b:m m:', 'm')).toEqual(['│ ● a', '│ │ ● b', '├─┴─╯', '● m'])
})

test('main merged into a branch ties back to the main lane', async () => {
  expect(rails('b2:b1,m2 b1:m1 m2:m1 m1:', 'm2')).toEqual(['│ ● b2', '├─┤', '│ ● b1', '● │ m2', '├─╯', '● m1'])
})

test('a main behind origin stays in the main lane', async () => {
  expect(rails('o2:m1 m1:', 'm1', 'o2')).toEqual(['● o2', '● m1'])
})

test('origin/x is dropped beside x only', async () => {
  expect(parseCommits('i\x1fs\x1f\x1fHEAD -> x, origin/x, origin/y, origin/HEAD\x1fHi')[0]?.refs).toEqual(['x', 'origin/y'])
})
