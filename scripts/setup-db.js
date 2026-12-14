// Recreates all tables from db/schema.sql. WARNING: deletes existing data.
import fs from 'node:fs'
import { pool } from '../src/db.js'

await pool.query(fs.readFileSync(new URL('../db/schema.sql', import.meta.url), 'utf8'))
console.log('Schema created.')
await pool.end()
