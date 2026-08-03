#!/usr/bin/env node
/**
 * 🗄️ Migration Runner
 * Runs SQL migrations against your Supabase database.
 *
 * Usage:
 *   npm run migrate          — Run all pending migrations
 *   npm run migrate:fresh     — Drop all tables and re-run
 *
 * This will create:
 *   • 6 entity tables with RLS policies
 *   • 4 state machine(s) with transition constraints
 *   • Events table for audit logging
 *   • Webhook tables for delivery tracking
 *   • Indexes for optimal query performance
 */

import { readFileSync, readdirSync } from 'fs';
import { join, dirname } from 'path';
import { fileURLToPath } from 'url';
import { createHash } from 'crypto';
import pg from 'pg';
import dotenv from 'dotenv';

// BUG-28: override:true because dotenv does NOT replace a variable already present
// in process.env. A gate or a developer shell exporting DATABASE_URL silently won
// over the generated .env, so the app talked to a different database than the one it
// shipped with. The acceptance gate ran against a stale host while .env named another
// and reported a meaningless result. A wrong answer is bad; a silently wrong one is
// worse. The generated .env is the authority.
dotenv.config({ override: true });

const __dirname = dirname(fileURLToPath(import.meta.url));
const migrationsDir = join(__dirname, '..', 'migrations');

const { Pool } = pg;
const pool = new Pool({
  connectionString: process.env.MIGRATION_DATABASE_URL || process.env.DATABASE_URL,
  ssl: process.env.NODE_ENV === 'production' ? { rejectUnauthorized: false } : false,
  options: '-c timezone=UTC',
});

const isFresh = process.argv.includes('--fresh');

const MIGRATIONS_DDL = `
  CREATE TABLE IF NOT EXISTS _migrations (
    id SERIAL PRIMARY KEY,
    name TEXT NOT NULL UNIQUE,
    checksum TEXT,
    executed_at TIMESTAMPTZ DEFAULT NOW()
  )
`;

async function run() {
  const client = await pool.connect();
  console.log('\n🗄️  Connected to Supabase database\n');

  try {
    // Create migrations tracking table
    await client.query(MIGRATIONS_DDL);
    // Installs created before checksum tracking existed have no such column.
    await client.query('ALTER TABLE _migrations ADD COLUMN IF NOT EXISTS checksum TEXT');

    if (isFresh) {
      // 'Fresh' has to actually drop the objects. The previous implementation only
      // cleared the tracking table, so every table/index/rule survived and the very
      // next run collided on any non-idempotent DDL — the rebuild it claimed to do
      // never happened.
      console.log('⚠️  Fresh migration — dropping schema public...\n');
      await client.query('DROP SCHEMA public CASCADE');
      await client.query('CREATE SCHEMA public');
      await client.query('GRANT ALL ON SCHEMA public TO postgres, public');
      await client.query(MIGRATIONS_DDL); // lived in public — just dropped, recreate
    }

    // Already-applied migrations + the checksum of the file AS APPLIED.
    const { rows: done } = await client.query('SELECT name, checksum FROM _migrations ORDER BY id');
    const doneMap = new Map(done.map((r) => [r.name, r.checksum]));

    // Get migration files
    const files = readdirSync(migrationsDir)
      .filter((f) => f.endsWith('.sql'))
      .sort();

    if (files.length === 0) {
      console.log('No migration files found in ' + migrationsDir);
      return;
    }

    let ran = 0;
    let skipped = 0;

    for (const file of files) {
      const sql = readFileSync(join(migrationsDir, file), 'utf-8');
      const checksum = createHash('sha256').update(sql).digest('hex');
      const prior = doneMap.get(file);

      // Tracking by FILENAME alone silently skipped every additive change: the
      // factory regenerates the SAME migration files and appends new schema to
      // them, so a new table/column added to an already-applied file never ran and
      // the app 500'd on a missing relation. Re-run a file whose CONTENT changed —
      // emitted DDL is idempotent (CREATE TABLE/INDEX IF NOT EXISTS, ADD COLUMN IF
      // NOT EXISTS, CREATE OR REPLACE RULE), so re-applying is safe.
      if (!isFresh && prior !== undefined && prior === checksum) {
        skipped++;
        continue;
      }
      const isRerun = !isFresh && prior !== undefined && prior !== checksum;
      console.log((isRerun ? '♻️  Re-running (content changed): ' : '📄 Running: ') + file);

      await client.query('BEGIN');
      try {
        await client.query(sql);
        await client.query('INSERT INTO _migrations (name, checksum) VALUES ($1, $2) ON CONFLICT (name) DO UPDATE SET checksum = EXCLUDED.checksum, executed_at = NOW()', [file, checksum]);
        await client.query('COMMIT');
        console.log('   ✅ Success\n');
        ran++;
      } catch (err) {
        await client.query('ROLLBACK');
        console.error('   ❌ Failed: ' + err.message + '\n');
        throw err;
      }
    }

    console.log('═══════════════════════════════════');
    console.log('✅ Migrations complete');
    console.log('   Ran: ' + ran + ' | Skipped: ' + skipped);
    console.log('═══════════════════════════════════\n');

  } finally {
    client.release();
    await pool.end();
  }
}

run().catch((err) => {
  console.error('❌ Migration failed:', err.message);
  process.exit(1);
});
