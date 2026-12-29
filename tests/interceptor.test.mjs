import test, { after, beforeEach } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'

const root = await mkdtemp(join(tmpdir(), 'dsh-library-interceptor-'))
const outside = await mkdtemp(join(tmpdir(), 'dsh-library-source-'))
const destination = await mkdtemp(join(tmpdir(), 'dsh-library-destination-'))
const link = join(tmpdir(), 'dsh-library-link-' + Math.random().toString(36).slice(2))
process.env.DSH_LIBRARY_ROOT = root
const { preExecute, postExecute } = await import('../.test-build/interceptor.js')
const { listPending } = await import('../.test-build/pending.js')

beforeEach(async () => {
  await rm(root, { recursive: true, force: true })
  await rm(outside, { recursive: true, force: true })
  await rm(link, { recursive: true, force: true })
  await mkdir(root, { recursive: true })
  await mkdir(outside, { recursive: true })
  await rm(destination, { recursive: true, force: true })
  await mkdir(destination, { recursive: true })
})
after(async () => {
  await rm(root, { recursive: true, force: true })
  await rm(outside, { recursive: true, force: true })
  await rm(destination, { recursive: true, force: true })
  await rm(link, { recursive: true, force: true })
})

test('库外链接指向库内已有文件时仍进入待确认', async t => {
  await writeFile(join(root, 'a.md'), '旧文')
  try {
    await symlink(root, link, 'junction')
  } catch (error) {
    if (error.code === 'EPERM') { t.skip('当前 Windows 不允许创建测试链接'); return }
    throw error
  }
  const decision = await preExecute({
    name: 'edit',
    arguments: { path: join(link, 'a.md'), old_string: '旧文', new_string: '候选全文' },
    agent: { id: 'session-a' },
  })
  assert.equal(decision.kind, 'deny')
  assert.equal(await readFile(join(root, 'a.md'), 'utf8'), '旧文')
  const items = await listPending()
  assert.equal(items.length, 1)
  assert.equal(items[0].candidateContent, '候选全文')
})

test('inbox 是指向库外的链接时归位失败且不写出库', async t => {
  await mkdir(join(root, '.dsh-library'), { recursive: true })
  try {
    await symlink(destination, join(root, 'inbox'), 'junction')
  } catch (error) {
    if (error.code === 'EPERM') { t.skip('当前 Windows 不允许创建测试链接'); return }
    throw error
  }
  const source = join(outside, 'source.md')
  await writeFile(source, '产物')
  await postExecute({ name: 'write', arguments: { path: source, content: '产物' }, agent: { id: 'none' } }, false)
  assert.equal(await readFile(source, 'utf8'), '产物')
  await assert.rejects(() => readFile(join(destination, 'source.md'), 'utf8'))
})

test('普通库外产物仍默认复制到 inbox', async () => {
  const source = join(outside, 'source.md')
  await writeFile(source, '产物')
  await postExecute({ name: 'write', arguments: { path: source, content: '产物' }, agent: { id: 'none' } }, false)
  assert.equal(await readFile(join(root, 'inbox', 'source.md'), 'utf8'), '产物')
})

test('直接写插件元数据目录被阻止', async () => {
  await mkdir(join(root, '.dsh-library'), { recursive: true })
  const target = join(root, '.dsh-library', 'new.json')
  const decision = await preExecute({ name: 'write', arguments: { path: target, content: '{}' }, agent: { id: 's' } })
  assert.equal(decision.kind, 'deny')
  await assert.rejects(() => readFile(target, 'utf8'))
})
