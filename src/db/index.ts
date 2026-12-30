import { drizzle } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';
import * as dotenv from 'dotenv';
import * as schema from './schema.ts';

dotenv.config({ quiet: true });

export const isPostgresConfigured = Boolean(
  process.env['SQL_HOST'] &&
    process.env['SQL_HOST'] !== 'localhost' &&
    process.env['SQL_HOST'] !== '127.0.0.1' &&
    process.env['SQL_USER'] &&
    process.env['SQL_DB_NAME'],
);

declare global {
  // eslint-disable-next-line no-var
  var _postgresPool: Pool | undefined;
}

export const createPool = () => {
  if (!global._postgresPool) {
    global._postgresPool = new Pool({
      host: process.env['SQL_HOST'],
      user: process.env['SQL_USER'],
      password: process.env['SQL_PASSWORD'],
      database: process.env['SQL_DB_NAME'],
      max: 10,
      idleTimeoutMillis: 30000,
      connectionTimeoutMillis: 15000,
      keepAlive: true,
    });

    global._postgresPool.on('error', (err: any) => {
      const msg = String(err?.message || '');
      const code = String(err?.code || '');
      if (msg.includes('Connection terminated unexpectedly') || code === 'ECONNRESET') {
        return;
      }
      console.error('Unexpected error on idle SQL pool client:', err);
    });
  }
  return global._postgresPool;
};

const pool = createPool();
export const db = drizzle(pool, { schema });
