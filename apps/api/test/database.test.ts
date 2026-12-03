import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => {
  const connection = {
    execute: vi.fn(),
    beginTransaction: vi.fn(),
    commit: vi.fn(),
    rollback: vi.fn(),
    release: vi.fn(),
  };
  const pool = {
    execute: vi.fn(),
    query: vi.fn(),
    getConnection: vi.fn().mockResolvedValue(connection),
    end: vi.fn(),
  };
  return { connection, pool };
});

vi.mock("mysql2/promise", () => ({
  default: {
    createPool: vi.fn(() => mocks.pool),
  },
}));

import { db } from "../src/db/database.js";

describe("MariaDB persistence adapter", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  afterEach(async () => {
    await db.close();
  });

  it("returns a single row from a parameterized query", async () => {
    mocks.pool.execute.mockResolvedValue([[{ id: 42 }], []]);

    await expect(db.first("SELECT id FROM USUARIO WHERE id=?", [42])).resolves.toEqual({ id: 42 });
    expect(mocks.pool.execute).toHaveBeenCalledWith("SELECT id FROM USUARIO WHERE id=?", [42]);
  });

  it("commits successful transactions and releases the connection", async () => {
    mocks.connection.execute.mockResolvedValue([{ insertId: 7 }, []]);

    const result = await db.transaction(async (transaction) => {
      const insert = await transaction.execute("INSERT INTO USUARIO(nome) VALUES(?)", ["Teste"]);
      return insert.insertId;
    });

    expect(result).toBe(7);
    expect(mocks.connection.beginTransaction).toHaveBeenCalledOnce();
    expect(mocks.connection.commit).toHaveBeenCalledOnce();
    expect(mocks.connection.rollback).not.toHaveBeenCalled();
    expect(mocks.connection.release).toHaveBeenCalledOnce();
  });

  it("rolls back failed transactions and rethrows the original error", async () => {
    const failure = new Error("database write failed");

    await expect(db.transaction(async () => {
      throw failure;
    })).rejects.toBe(failure);

    expect(mocks.connection.rollback).toHaveBeenCalledOnce();
    expect(mocks.connection.commit).not.toHaveBeenCalled();
    expect(mocks.connection.release).toHaveBeenCalledOnce();
  });
});
