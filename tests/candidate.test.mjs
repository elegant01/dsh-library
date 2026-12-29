import test from 'node:test'
import assert from 'node:assert/strict'
import { buildCandidate } from '../.test-build/candidate.js'

test('全文写入保留完整候选内容', () => {
  assert.equal(buildCandidate('write', { content: '完整新文' }, '旧文').content, '完整新文')
})

test('单处编辑基于原文重建全文', () => {
  assert.equal(buildCandidate('edit', { old_string: '世界', new_string: '资料库' }, '你好 世界\n尾行').content, '你好 资料库\n尾行')
})

test('多处编辑按顺序重建全文', () => {
  assert.equal(buildCandidate('multi_edit', {
    edits: [
      { old_string: '甲', new_string: 'A' },
      { old_string: '乙', new_string: 'B' },
    ],
  }, '甲 乙').content, 'A B')
})

test('替换原文不存在或不唯一时拒绝生成候选', () => {
  assert.throws(() => buildCandidate('edit', { old_string: '没有', new_string: 'x' }, '原文'), /不存在/)
  assert.throws(() => buildCandidate('edit', { old_string: '重复', new_string: 'x' }, '重复 重复'), /不唯一/)
})

test('缺失全文或空编辑不会生成残缺候选', () => {
  assert.throws(() => buildCandidate('write', {}, '原文'), /完整 content/)
  assert.throws(() => buildCandidate('multi_edit', { edits: [] }, '原文'), /为空/)
  assert.throws(() => buildCandidate('write', { content: '原文' }, '原文'), /一致/)
})
