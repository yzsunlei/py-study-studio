import test from 'node:test'
import assert from 'node:assert/strict'
import {
  createSourceParser,
  extractJsSymbols,
  extractPythonSymbols,
} from '../electron/index/parser.js'

const TS_SOURCE = [
  'export interface User {',
  '  id: number',
  '}',
  '',
  'export type Handler = (req: unknown) => void',
  '',
  'export class UserService {',
  '  constructor(private repo: unknown) {}',
  '',
  '  async findUser(id: number) {',
  '    return this.repo.find(id)',
  '  }',
  '',
  '  static create() {',
  '    return new UserService(null)',
  '  }',
  '}',
  '',
  'export function getUser(id: number) {',
  '  return id',
  '}',
  '',
  'export const listUsers = async () => {',
  '  return []',
  '}',
  '',
  'export const MAX_RETRY = 3',
  '',
  'export { getUser as fetchUser }',
].join('\n')

const PY_SOURCE = [
  'import os',
  'from flask import Flask',
  '',
  'app = Flask(__name__)',
  '',
  '@app.get("/users")',
  'def list_users():',
  '    return []',
  '',
  'class Repo:',
  '    def find(self, user_id):',
  '        return user_id',
].join('\n')

function lineOf(source, text) {
  const index = source.split('\n').findIndex((line) => line.includes(text))
  return index + 1
}

function findSymbol(symbols, name, kind) {
  return symbols.find((symbol) => symbol.name === name && (!kind || symbol.kind === kind)) ?? null
}

test('TS/TSX 抽出接口、类型别名、类、方法、函数、箭头函数、变量与导出', () => {
  const symbols = extractJsSymbols(TS_SOURCE)

  assert.ok(findSymbol(symbols, 'User', 'interface'))
  assert.ok(findSymbol(symbols, 'Handler', 'type'))
  assert.ok(findSymbol(symbols, 'UserService', 'class'))
  assert.ok(findSymbol(symbols, 'constructor', 'method'))
  assert.ok(findSymbol(symbols, 'findUser', 'method'))
  assert.ok(findSymbol(symbols, 'create', 'method'))
  assert.ok(findSymbol(symbols, 'getUser', 'function'))
  assert.ok(findSymbol(symbols, 'listUsers', 'function'))
  assert.ok(findSymbol(symbols, 'MAX_RETRY', 'variable'))
  assert.ok(findSymbol(symbols, 'fetchUser', 'export'))
})

test('TS 符号行号与源码一致（从 1 开始）', () => {
  const symbols = extractJsSymbols(TS_SOURCE)

  const userInterface = findSymbol(symbols, 'User', 'interface')
  assert.equal(userInterface.startLine, lineOf(TS_SOURCE, 'export interface User'))
  assert.equal(userInterface.endLine, lineOf(TS_SOURCE, '  id: number') + 1)

  const service = findSymbol(symbols, 'UserService', 'class')
  assert.equal(service.startLine, lineOf(TS_SOURCE, 'export class UserService'))
  assert.equal(service.endLine, lineOf(TS_SOURCE, 'export function getUser') - 2)

  const getUser = findSymbol(symbols, 'getUser', 'function')
  assert.equal(getUser.startLine, lineOf(TS_SOURCE, 'export function getUser'))
  assert.equal(getUser.endLine, lineOf(TS_SOURCE, 'export const listUsers') - 2)

  const findUser = findSymbol(symbols, 'findUser', 'method')
  assert.equal(findUser.startLine, lineOf(TS_SOURCE, 'async findUser'))
  assert.ok(findUser.endLine > findUser.startLine)
})

test('Python 抽出 def、class、装饰器路由与顶层赋值', () => {
  const symbols = extractPythonSymbols(PY_SOURCE)

  const route = findSymbol(symbols, 'list_users', 'route')
  assert.ok(route, '装饰器应标记为路由')
  assert.equal(route.startLine, lineOf(PY_SOURCE, '@app.get'))

  const func = findSymbol(symbols, 'list_users', 'function')
  assert.equal(func.startLine, lineOf(PY_SOURCE, 'def list_users'))

  assert.equal(findSymbol(symbols, 'Repo', 'class').startLine, lineOf(PY_SOURCE, 'class Repo'))
  assert.equal(findSymbol(symbols, 'find', 'method').startLine, lineOf(PY_SOURCE, 'def find'))
  assert.equal(findSymbol(symbols, 'app', 'variable').startLine, lineOf(PY_SOURCE, 'app = '))

  const repo = findSymbol(symbols, 'Repo', 'class')
  assert.equal(repo.endLine, PY_SOURCE.split('\n').length)
})

test('语法错误或 grammar 异常时降级为正则并标记 degraded', () => {
  const parser = createSourceParser({
    treeSitter: {
      extractSymbols() {
        throw new Error('grammar missing')
      },
    },
  })

  const result = parser.extractSymbols({ lang: 'ts', text: 'export function broken( {' })
  assert.equal(result.engine, 'tree-sitter')
  assert.equal(result.degraded, true)
  assert.ok(result.symbols.some((symbol) => symbol.name === 'broken'))
})

test('默认引擎为正则，降级标记为全局可见', () => {
  const parser = createSourceParser()
  const result = parser.extractSymbols({ lang: 'py', text: 'def main():\n    pass' })
  assert.equal(parser.engine, 'regex')
  assert.equal(result.engine, 'regex')
  assert.equal(result.degraded, false)
  assert.equal(result.symbols[0].name, 'main')
})

test('未知语言返回空符号，不抛异常', () => {
  const parser = createSourceParser()
  assert.deepEqual(parser.extractSymbols({ lang: 'md', text: '# 标题' }).symbols, [])
})
