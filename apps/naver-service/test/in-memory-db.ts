import { vi } from 'vitest';

type Row = { id?: string } & Record<string, unknown>;

const matches = (row: Row, where: Record<string, unknown>) => Object.entries(where).every(([k, v]) => row[k] === v);

/**
 * In-memory stand-in for a TypeORM repository: just enough for the service tests.
 * Reads return copies, like a real database, so mutations only stick after `save`.
 */
export class InMemoryRepo<T extends Row> {
  readonly rows: T[] = [];
  private nextId = 1;

  constructor(private readonly idPrefix: string) {}

  findOneBy = vi.fn(async (where: Partial<T>) => this.copy(this.rows.find((r) => matches(r, where))));
  findOne = vi.fn(async ({ where }: { where: Partial<T>; lock?: unknown }) => this.copy(this.rows.find((r) => matches(r, where))));
  findOneByOrFail = vi.fn(async (where: Partial<T>) => {
    const row = this.rows.find((r) => matches(r, where));
    if (!row) throw new Error('not found');
    return { ...row };
  });
  exists = vi.fn(async ({ where }: { where: Partial<T> }) => this.rows.some((r) => matches(r, where)));
  create = vi.fn((data: Partial<T>) => ({ ...data }) as T);
  insert = vi.fn(async (data: Partial<T>) => {
    this.rows.push({ ...data, id: `${this.idPrefix}-${this.nextId++}` } as T);
  });
  update = vi.fn(async (where: Partial<T>, patch: Partial<T>) => {
    for (const row of this.rows) if (matches(row, where)) Object.assign(row, patch);
  });
  delete = vi.fn(async (where: Partial<T>) => {
    for (let i = this.rows.length - 1; i >= 0; i--) {
      if (matches(this.rows[i], where)) this.rows.splice(i, 1);
    }
  });
  save = vi.fn(async (entity: T) => {
    if (entity.id) {
      const i = this.rows.findIndex((r) => r.id === entity.id);
      this.rows[i] = { ...entity };
      return { ...entity };
    }
    const saved = { ...entity, id: `${this.idPrefix}-${this.nextId++}` };
    this.rows.push(saved);
    return { ...saved };
  });

  private copy(row: T | undefined): T | null {
    return row ? { ...row } : null;
  }
}

/** Fake `DataSource`: `transaction(cb)` runs `cb` with a manager that hands out the in-memory repos. */
export function fakeDataSource(repos: Map<unknown, InMemoryRepo<Row>>) {
  const getRepository = (entity: unknown) => {
    const repo = repos.get(entity);
    if (!repo) throw new Error('No fake repository registered for entity');
    return repo;
  };
  return {
    getRepository,
    transaction: vi.fn(async <R>(cb: (manager: { getRepository: typeof getRepository }) => Promise<R>) => cb({ getRepository })),
  };
}
