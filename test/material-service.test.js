import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { MIGRATIONS } from '../electron/db/database.js'
import { createMaterialService } from '../electron/material/materialService.js'
import { createMaterialRepository } from '../electron/material/repository.js'
import { chunkBlocks, parseMarkdown, parseSubtitle, parseHtml } from '../electron/material/chunker.js'

let DatabaseSync = null
try {
  ;({ DatabaseSync } = await import('node:sqlite'))
} catch {
  DatabaseSync = null
}

const NOW = 1_700_000_000_000

function createDatabase(t) {
  if (!DatabaseSync) {
    t.skip('当前 Node 未提供 node:sqlite，跳过真实 SQLite 校验')
    return null
  }
  const db = new DatabaseSync(':memory:')
  for (const migration of MIGRATIONS) migration.up(db)
  return db
}

function createTempDir(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'py-study-material-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  return dir
}

function fakePdf(pages) {
  return async () => ({
    getDocument: () => ({
      promise: Promise.resolve({
        numPages: pages.length,
        getPage: async (pageNumber) => ({
          getTextContent: async () => ({ items: [{ str: pages[pageNumber - 1] ?? '' }] }),
        }),
        destroy: async () => {},
      }),
    }),
  })
}

test('解析：Markdown 标题层级、字幕时间轴、网页正文', () => {
  const blocks = parseMarkdown('# 安装\n第一段\n## 使用\n第二段')
  assert.equal(blocks.length, 2)
  assert.equal(blocks[0].headingPath, '安装')
  assert.equal(blocks[1].headingPath, '安装 > 使用')

  const subtitle = parseSubtitle(
    '1\n00:00:01,000 --> 00:00:03,000\n第一句\n\n2\n00:00:04,500 --> 00:00:06,000\n第二句\n',
  )
  assert.equal(subtitle.length, 1)
  assert.equal(subtitle[0].startMs, 1000)
  assert.equal(subtitle[0].endMs, 6000)
  assert.match(subtitle[0].text, /第一句 第二句/)

  const web = parseHtml('<html><head><title>标题</title></head><body><h1>章节</h1><p>正文</p></body></html>')
  assert.equal(web.title, '标题')
  assert.ok(web.blocks.length >= 1)
  assert.match(web.blocks[0].text, /正文/)
})

test('切块：按长度窗口切分并保留定位信息', () => {
  const longText = '句子。'.repeat(1200)
  const chunks = chunkBlocks([{ text: longText, page: 2, headingPath: '章节' }], {
    maxChars: 500,
    overlap: 50,
  })
  assert.ok(chunks.length > 3)
  assert.equal(chunks[0].page, 2)
  assert.equal(chunks[0].headingPath, '章节')
  assert.ok(chunks.every((chunk) => chunk.content.length <= 500))
  assert.deepEqual(
    chunks.map((chunk) => chunk.ordinal),
    chunks.map((_chunk, index) => index),
  )
})

test('资料服务：Markdown 导入、去重、检索与删除级联', async (t) => {
  const db = createDatabase(t)
  if (!db) return
  const dir = createTempDir(t)
  const filePath = path.join(dir, 'notes.md')
  fs.writeFileSync(filePath, '# 事件循环\n事件循环负责调度任务。\n## 微任务\nPromise 属于微任务。\n')

  const service = createMaterialService({
    getDatabase: () => db,
    now: () => NOW,
  })
  const repo = createMaterialRepository(db)

  const first = await service.import({ path: filePath, projectId: 'p1' })
  assert.equal(first.duplicated, false)
  assert.ok(first.chunks >= 2)
  assert.equal(first.material.title, 'notes')

  const chunks = service.chunks({ materialId: first.material.id })
  assert.ok(chunks.some((chunk) => chunk.headingPath === '事件循环 > 微任务'))
  assert.ok(repo.searchChunks(['事件循环'], 10).length >= 1)

  const second = await service.import({ path: filePath, projectId: 'p1' })
  assert.equal(second.duplicated, true)
  assert.equal(service.list({}).length, 1)

  service.remove({ materialId: first.material.id })
  assert.equal(service.list({}).length, 0)
  assert.equal(repo.searchChunks(['事件循环'], 10).length, 0)
})

test('资料服务：PDF 页码、扫描件与网页导入', async (t) => {
  const db = createDatabase(t)
  if (!db) return
  const dir = createTempDir(t)
  const pdfPath = path.join(dir, 'book.pdf')
  fs.writeFileSync(pdfPath, 'fake-pdf')

  const service = createMaterialService({
    getDatabase: () => db,
    now: () => NOW,
    loadPdf: fakePdf(['第一页内容', '第二页内容']),
  })
  const pdf = await service.import({ path: pdfPath })
  assert.equal(pdf.chunks, 2)
  const chunks = service.chunks({ materialId: pdf.material.id })
  assert.deepEqual(chunks.map((chunk) => chunk.page), [1, 2])

  const scanned = createMaterialService({
    getDatabase: () => db,
    now: () => NOW,
    loadPdf: fakePdf(['', '']),
  })
  const scannedPath = path.join(dir, 'scan.pdf')
  fs.writeFileSync(scannedPath, 'fake-pdf')
  await assert.rejects(() => scanned.import({ path: scannedPath }), /未提取到文本|文本内容/)

  const web = createMaterialService({
    getDatabase: () => db,
    now: () => NOW,
    fetchImpl: async () => ({
      ok: true,
      status: 200,
      text: async () => '<html><head><title>网页标题</title></head><body><h1>章节</h1><p>网页正文</p></body></html>',
    }),
  })
  const page = await web.import({ url: 'https://example.com/doc' })
  assert.equal(page.material.kind, 'web')
  assert.equal(page.material.title, '网页标题')
  await assert.rejects(() => web.import({ url: 'ftp://example.com' }), /http/)
})
