import initSqlJs, { type Database as SqlJsDatabase } from 'sql.js';
import { readFileSync, writeFileSync, existsSync } from 'node:fs';

// Shared database wrapper. Reads run with `PRAGMA query_only` on, so a read
// can never change the database, in memory or on disk.
export class DatabaseWrapper {
  private db: SqlJsDatabase;
  private filePath: string | null;

  private constructor(db: SqlJsDatabase, filePath: string | null) {
    this.db = db;
    this.filePath = filePath;
    this.db.run('PRAGMA foreign_keys = ON');
  }

  static async create(path: string): Promise<DatabaseWrapper> {
    const SQL = await initSqlJs();
    let db: SqlJsDatabase;
    const filePath = path === ':memory:' ? null : path;

    if (filePath && existsSync(filePath)) {
      const buffer = readFileSync(filePath);
      db = new SQL.Database(buffer);
    } else {
      db = new SQL.Database();
    }

    return new DatabaseWrapper(db, filePath);
  }

  all(sql: string): Record<string, unknown>[] {
    this.db.run('PRAGMA query_only = ON');
    try {
      const stmt = this.db.prepare(sql);
      try {
        const rows: Record<string, unknown>[] = [];
        while (stmt.step()) {
          rows.push(stmt.getAsObject() as Record<string, unknown>);
        }
        return rows;
      } finally {
        stmt.free();
      }
    } finally {
      this.db.run('PRAGMA query_only = OFF');
    }
  }

  run(sql: string): { changes: number } {
    this.db.run(sql);
    const changes = this.db.getRowsModified();
    this.persist();
    return { changes };
  }

  private persist(): void {
    if (this.filePath) {
      const data = this.db.export();
      writeFileSync(this.filePath, Buffer.from(data));
    }
  }

  close(): void {
    this.persist();
    this.db.close();
  }
}
