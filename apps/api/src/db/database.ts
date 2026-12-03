import mysql, { type PoolConnection, type ResultSetHeader, type RowDataPacket } from "mysql2/promise";
import { env } from "../config/env.js";

type SqlValue = string | number | bigint | boolean | Date | Buffer | null;
type SqlParams = readonly SqlValue[];

export interface SqlExecutor {
  query<T extends RowDataPacket = RowDataPacket>(sql: string, params?: SqlParams): Promise<T[]>;
  first<T extends RowDataPacket = RowDataPacket>(sql: string, params?: SqlParams): Promise<T | undefined>;
  execute(sql: string, params?: SqlParams): Promise<ResultSetHeader>;
}

const pool = mysql.createPool({
  host: env.DATABASE_HOST,
  port: env.DATABASE_PORT,
  database: env.DATABASE_NAME,
  user: env.DATABASE_USER,
  password: env.DATABASE_PASSWORD,
  charset: "utf8mb4",
  timezone: "Z",
  dateStrings: ["DATE"],
  flags: ["FOUND_ROWS"],
  waitForConnections: true,
  connectionLimit: 10,
});

function executor(connection: Pick<PoolConnection, "execute">): SqlExecutor {
  return {
    async query<T extends RowDataPacket = RowDataPacket>(sql: string, params: SqlParams = []): Promise<T[]> {
      const [rows] = await connection.execute<T[]>(sql, [...params]);
      return rows;
    },
    async first<T extends RowDataPacket = RowDataPacket>(sql: string, params: SqlParams = []): Promise<T | undefined> {
      const [rows] = await connection.execute<T[]>(sql, [...params]);
      return rows[0];
    },
    async execute(sql: string, params: SqlParams = []): Promise<ResultSetHeader> {
      const [result] = await connection.execute<ResultSetHeader>(sql, [...params]);
      return result;
    },
  };
}

const poolExecutor = executor(pool);

export const db: SqlExecutor & {
  ping(): Promise<void>;
  transaction<T>(callback: (transaction: SqlExecutor) => Promise<T>): Promise<T>;
  close(): Promise<void>;
} = {
  ...poolExecutor,
  async ping(): Promise<void> {
    await pool.query("SELECT 1");
  },
  async transaction<T>(callback: (transaction: SqlExecutor) => Promise<T>): Promise<T> {
    const connection = await pool.getConnection();
    try {
      await connection.beginTransaction();
      const result = await callback(executor(connection));
      await connection.commit();
      return result;
    } catch (error) {
      await connection.rollback();
      throw error;
    } finally {
      connection.release();
    }
  },
  close: () => pool.end(),
};
