// Reconciles the least-privilege runtime role `deckhand_app` on every deploy
// (Story 1.2 review). Runs in the one-shot `migrate` job as the OWNER role,
// right after `prisma migrate deploy`. Making this the single authority for the
// runtime password means:
//   - rotating APP_DB_PASSWORD takes effect on the next `up` (no stale-volume
//     no-op), and
//   - the role can never be left password-less (the migration's CREATE ROLE is
//     only a backstop).
// The password is bound via pg's escapeLiteral — never string-interpolated into
// SQL by a shell — so quotes/special characters are safe.
import { Client } from 'pg';

const url = process.env.DATABASE_URL;
const password = process.env.APP_DB_PASSWORD;

if (!url) {
  console.error('DATABASE_URL is required to reconcile the deckhand_app role.');
  process.exit(1);
}
if (!password) {
  console.error('APP_DB_PASSWORD is required to reconcile the deckhand_app role.');
  process.exit(1);
}

const client = new Client({ connectionString: url });
try {
  await client.connect();
  const literal = client.escapeLiteral(password);
  const exists =
    (await client.query("SELECT 1 FROM pg_roles WHERE rolname = 'deckhand_app'")).rowCount > 0;
  if (exists) {
    await client.query(`ALTER ROLE deckhand_app WITH LOGIN PASSWORD ${literal}`);
  } else {
    await client.query(`CREATE ROLE deckhand_app LOGIN PASSWORD ${literal}`);
  }
  console.log('Reconciled deckhand_app runtime role password.');
} catch (error) {
  console.error(`Failed to reconcile deckhand_app role: ${error.message}`);
  process.exit(1);
} finally {
  await client.end();
}
