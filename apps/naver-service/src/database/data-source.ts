import { fileURLToPath } from 'node:url';
import { DataSource, type DataSourceOptions } from 'typeorm';

type EnvReader = (key: string) => string | undefined;

/**
 * Database options shared by the running app and the TypeORM CLI.
 *
 * Entities and migrations are picked up by file name, so each team adds its own
 * `*.entity.ts` and migration files without touching this one.
 * Tables are namespaced per team: `google_*`, `naver_*`; `payments` is shared.
 */
export function dataSourceOptions(env: EnvReader = (key) => process.env[key]): DataSourceOptions {
  const url = env('DATABASE_URL');
  return {
    type: 'postgres',
    // DATABASE_URL (e.g. a hosted Postgres connection string) wins over the DB_* parts.
    ...(url ? { url } : {}),
    host: env('DB_HOST') ?? 'localhost',
    port: Number(env('DB_PORT') ?? 5433),
    username: env('DB_USER') ?? 'payments',
    password: env('DB_PASSWORD') ?? 'payments',
    database: env('DB_NAME') ?? 'naver_pay',
    entities: [fileURLToPath(new URL('../**/*.entity.js', import.meta.url))],
    // Demo app: TypeORM creates the tables from the entities on start (DB_SYNCHRONIZE=false to turn off).
    // The payments monorepo uses migrations instead.
    synchronize: env('DB_SYNCHRONIZE') !== 'false',
    // gen_random_uuid() is built into Postgres 13+, no extension needed.
    uuidExtension: 'pgcrypto',
    installExtensions: false,
  };
}

// Used by the TypeORM CLI: `pnpm migration:run` etc. (runs against dist/).
try {
  process.loadEnvFile();
} catch {
  // No .env file: rely on the real environment.
}
export default new DataSource(dataSourceOptions());
