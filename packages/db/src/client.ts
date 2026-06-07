// Re-export the generated Prisma client (AR-2) and a factory that wires the
// Prisma 7 driver adapter. All persistence flows through this single client; no
// module issues raw SQL except inside packages/db.
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from './generated/client.js';

export * from './generated/client.js';

/** Construct a PrismaClient backed by the node-postgres driver adapter. */
export function createPrismaClient(
  connectionString: string | undefined = process.env.DATABASE_URL,
): PrismaClient {
  if (!connectionString) {
    throw new Error('DATABASE_URL is required to create a Prisma client.');
  }
  const adapter = new PrismaPg({ connectionString });
  return new PrismaClient({ adapter });
}
