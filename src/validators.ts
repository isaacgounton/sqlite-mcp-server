import { ErrorCode, McpError } from '@modelcontextprotocol/sdk/types.js';

// --- Validation helpers ---
export const VALID_IDENTIFIER = /^[a-zA-Z_][a-zA-Z0-9_]*$/;

export function validateTableName(name: string): void {
  if (!VALID_IDENTIFIER.test(name)) {
    throw new McpError(ErrorCode.InvalidParams, `Invalid table name: "${name}". Use only letters, numbers, and underscores.`);
  }
}

export function validateReadQuery(query: string): void {
  const normalized = query.trim().toLowerCase();
  if (!normalized.startsWith('select') && !normalized.startsWith('with') && !normalized.startsWith('explain')) {
    throw new McpError(ErrorCode.InvalidParams, 'Only SELECT, WITH (CTE), and EXPLAIN queries are allowed for read_query');
  }
  if (queryHasMultipleStatements(query)) {
    throw new McpError(ErrorCode.InvalidParams, 'Multiple statements are not allowed');
  }
  if (normalized.startsWith('with') && cteMainVerb(query) !== 'select') {
    throw new McpError(ErrorCode.InvalidParams, 'A WITH (CTE) query must end in a SELECT statement');
  }
}

// The verb of the statement a WITH clause leads into: the first SELECT/VALUES/
// INSERT/UPDATE/DELETE/REPLACE keyword outside parentheses. VALUES counts as a
// SELECT. Reads also run with PRAGMA query_only on; this gives a clear error.
function cteMainVerb(query: string): string | null {
  let depth = 0;
  for (const tok of stripLiteralsAndComments(query).toLowerCase().match(/[()]|[a-z_]+/g) ?? []) {
    if (tok === '(') depth++;
    else if (tok === ')') depth--;
    else if (depth === 0 && /^(select|values|insert|update|delete|replace)$/.test(tok)) {
      return tok === 'values' ? 'select' : tok;
    }
  }
  return null;
}

export function validateWriteQuery(query: string): void {
  const normalized = query.trim().toLowerCase();
  const allowed = ['insert', 'update', 'delete', 'replace'];
  if (!allowed.some(prefix => normalized.startsWith(prefix))) {
    throw new McpError(ErrorCode.InvalidParams, 'Only INSERT, UPDATE, DELETE, and REPLACE queries are allowed for write_query');
  }
  if (queryHasMultipleStatements(query)) {
    throw new McpError(ErrorCode.InvalidParams, 'Multiple statements are not allowed');
  }
}

export function validateCreateTableQuery(query: string): void {
  const normalized = query.trim().toLowerCase();
  if (!normalized.startsWith('create table')) {
    throw new McpError(ErrorCode.InvalidParams, 'Query must be a CREATE TABLE statement');
  }
  if (queryHasMultipleStatements(query)) {
    throw new McpError(ErrorCode.InvalidParams, 'Multiple statements are not allowed');
  }
}

function stripLiteralsAndComments(query: string): string {
  return query
    .replace(/'(?:[^']|'')*'/g, '')    // remove single-quoted strings (handles '' escapes)
    .replace(/"(?:[^"]|"")*"/g, '')    // remove double-quoted identifiers (handles "" escapes)
    .replace(/`(?:[^`]|``)*`/g, '')    // remove backtick-quoted identifiers
    .replace(/\[[^\]]*\]/g, '')        // remove [bracketed] identifiers
    .replace(/--[^\n]*/g, '')          // remove line comments
    .replace(/\/\*[\s\S]*?\*\//g, ''); // remove block comments
}

export function queryHasMultipleStatements(query: string): boolean {
  const stripped = stripLiteralsAndComments(query)
    .trim()
    .replace(/;$/, '');                // remove trailing semicolon
  return stripped.includes(';');
}
