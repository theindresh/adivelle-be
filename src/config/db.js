import mysql from 'mysql2/promise';
import dotenv from 'dotenv';

dotenv.config();

const useSsl =
  process.env.DB_SSL === 'true' ||
  (process.env.DB_HOST || '').includes('tidbcloud.com');

export function getDbConfig(includeDatabase = true) {
  const cfg = {
    host: process.env.DB_HOST || 'localhost',
    port: Number(process.env.DB_PORT || 3306),
    user: process.env.DB_USER || 'root',
    password: process.env.DB_PASSWORD || 'root',
    ...(includeDatabase ? { database: process.env.DB_NAME || 'adivelle' } : {}),
    ...(useSsl
      ? {
          ssl: {
            minVersion: 'TLSv1.2',
            rejectUnauthorized: true,
          },
        }
      : {}),
  };
  return cfg;
}

const pool = mysql.createPool({
  ...getDbConfig(true),
  waitForConnections: true,
  connectionLimit: 10,
  queueLimit: 0,
  namedPlaceholders: false,
});

export async function testDbConnection() {
  const conn = await pool.getConnection();
  try {
    await conn.ping();
    return true;
  } finally {
    conn.release();
  }
}

export default pool;
