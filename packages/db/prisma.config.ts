import 'dotenv/config';
import { join } from 'node:path';
import { defineConfig } from 'prisma/config';

// Prisma 7 no longer auto-loads .env or keeps the connection URL in
// schema.prisma. CLI commands (migrate/introspect) read the URL from here; the
// runtime client connects through the node-postgres driver adapter (see
// src/client.ts). `url` is intentionally optional so `prisma generate` works
// without a database.
export default defineConfig({
  schema: join('prisma', 'schema.prisma'),
  datasource: {
    url: process.env.DATABASE_URL,
  },
  migrations: {
    path: join('prisma', 'migrations'),
  },
});
