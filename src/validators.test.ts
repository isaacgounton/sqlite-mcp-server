import { test } from 'node:test';
import assert from 'node:assert/strict';
import { McpError } from '@modelcontextprotocol/sdk/types.js';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseWrapper } from './db.js';
import {
  validateTableName,
  validateReadQuery,
  validateWriteQuery,
  validateCreateTableQuery,
  queryHasMultipleStatements,
} from './validators.js';

const throws = (fn: () => void) => assert.throws(fn, McpError);
const ok = (fn: () => void) => assert.doesNotThrow(fn);

test('validateTableName accepts valid identifiers', () => {
  ok(() => validateTableName('users'));
  ok(() => validateTableName('_tmp1'));
  ok(() => validateTableName('Order_Items'));
});

test('validateTableName rejects injection attempts', () => {
  throws(() => validateTableName('users; DROP TABLE x'));
  throws(() => validateTableName('users"'));
  throws(() => validateTableName('1users'));
  throws(() => validateTableName(''));
});

test('validateReadQuery allows SELECT / WITH / EXPLAIN', () => {
  ok(() => validateReadQuery('SELECT * FROM users'));
  ok(() => validateReadQuery('  with cte as (select 1) select * from cte'));
  ok(() => validateReadQuery('EXPLAIN QUERY PLAN SELECT 1'));
});

test('validateReadQuery rejects writes and other verbs', () => {
  throws(() => validateReadQuery('DELETE FROM users'));
  throws(() => validateReadQuery('DROP TABLE users'));
});

test('validateWriteQuery allows INSERT/UPDATE/DELETE/REPLACE only', () => {
  ok(() => validateWriteQuery('INSERT INTO t VALUES (1)'));
  ok(() => validateWriteQuery('update t set a = 1'));
  throws(() => validateWriteQuery('SELECT * FROM t'));
  throws(() => validateWriteQuery('DROP TABLE t'));
});

test('validateCreateTableQuery requires CREATE TABLE', () => {
  ok(() => validateCreateTableQuery('CREATE TABLE t (id INTEGER PRIMARY KEY)'));
  throws(() => validateCreateTableQuery('DROP TABLE t'));
});

// --- Regression: issue #3 — SQL injection via stacked statements ---
test('issue #3: create_table cannot smuggle a second statement', () => {
  throws(() => validateCreateTableQuery('CREATE TABLE t (id INTEGER); DROP TABLE users;'));
  throws(() => validateCreateTableQuery('CREATE TABLE t (id INTEGER); DELETE FROM secrets'));
});

test('stacked statements are rejected across all validators', () => {
  throws(() => validateReadQuery('SELECT 1; DROP TABLE users'));
  throws(() => validateWriteQuery('INSERT INTO t VALUES (1); DELETE FROM t'));
});

test('comment-based statement splitting is caught', () => {
  throws(() => validateCreateTableQuery('CREATE TABLE t (id INTEGER) -- x\n; DROP TABLE users'));
  throws(() => validateWriteQuery('INSERT INTO t VALUES (1) /* c */; DELETE FROM t'));
});

test('queryHasMultipleStatements ignores semicolons inside strings', () => {
  assert.equal(queryHasMultipleStatements("INSERT INTO t VALUES ('a; b')"), false);
  assert.equal(queryHasMultipleStatements(`INSERT INTO t VALUES ('it''s; ok')`), false);
  assert.equal(queryHasMultipleStatements('SELECT * FROM t;'), false); // trailing semicolon
  assert.equal(queryHasMultipleStatements('SELECT 1; SELECT 2'), true);
});

// --- read_query: a CTE must not lead into a write (cases from the security report) ---
const REPORTED_CTE_WRITES = [
  "WITH x AS (SELECT 1) INSERT INTO canary VALUES (3, 'W94-WITH-INSERT')",
  "WITH x AS (SELECT 1) UPDATE canary SET v='W94-WITH-UPDATE' WHERE id=1",
  'WITH x AS (SELECT 1) DELETE FROM canary WHERE id=2',
];
const CTE_WRITES = [
  ...REPORTED_CTE_WRITES,
  "WITH x AS (SELECT 1) REPLACE INTO canary (id, v) VALUES (1, 'x')",
  'with recursive x(n) as (select 1 union all select n + 1 from x where n < 3) delete from canary',
];

test('validateReadQuery rejects a CTE whose main statement is a write', () => {
  for (const q of CTE_WRITES) throws(() => validateReadQuery(q));
  throws(() => validateReadQuery('WITH "select" AS (SELECT 1) DELETE FROM canary'));
  throws(() => validateReadQuery('WITH [select] AS (SELECT 1) DELETE FROM canary'));
});

test('validateReadQuery still allows CTEs that end in SELECT or VALUES', () => {
  ok(() => validateReadQuery('WITH a AS (SELECT 1), b(n) AS (SELECT 2) SELECT * FROM a, b'));
  ok(() => validateReadQuery("WITH x AS (SELECT 'insert; delete') SELECT * FROM x"));
  ok(() => validateReadQuery('WITH x AS (SELECT 1) VALUES (1)'));
});

test('reads run read-only: CTE writes do not change rows in memory or on disk', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'sqlite-mcp-test-'));
  const file = join(dir, 'test.db');
  try {
    const db = await DatabaseWrapper.create(file);
    db.run('CREATE TABLE canary (id INTEGER PRIMARY KEY, v TEXT)');
    db.run("INSERT INTO canary VALUES (1, 'W94-CANARY-1'), (2, 'W94-CANARY-2')");
    const before = db.all('SELECT * FROM canary ORDER BY id');

    // Bypass the validator: the database layer itself must refuse.
    for (const q of CTE_WRITES) {
      assert.throws(() => db.all(q), /readonly/i, q);
    }
    assert.deepEqual(db.all('SELECT * FROM canary ORDER BY id'), before);

    // query_only is reset after a read (even a failed one), so writes still work...
    assert.equal(db.run("UPDATE canary SET v = 'tmp' WHERE id = 1").changes, 1);
    db.run("UPDATE canary SET v = 'W94-CANARY-1' WHERE id = 1");
    db.close();

    // ...and nothing a read attempted reaches the file.
    const reopened = await DatabaseWrapper.create(file);
    assert.deepEqual(reopened.all('SELECT * FROM canary ORDER BY id'), before);
    reopened.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// --- Behaviour the report confirmed already holds ---
test('file functions are unavailable in sql.js', async () => {
  const db = await DatabaseWrapper.create(':memory:');
  assert.throws(() => db.all("SELECT writefile('/tmp/x', 'y') AS n"), /no such function: writefile/);
  assert.throws(() => db.all("SELECT readfile('/etc/hostname') AS h"), /no such function: readfile/);
  db.close();
});

test('write_query rejects ATTACH; read_query rejects PRAGMA', () => {
  throws(() => validateWriteQuery("ATTACH DATABASE '/tmp/evil.db' AS evil"));
  throws(() => validateReadQuery('PRAGMA database_list'));
  throws(() => validateReadQuery('PRAGMA query_only = OFF'));
});
