import pg from 'pg'
import { config } from './config.js'

// numeric/count values come back as numbers, not strings
pg.types.setTypeParser(20, Number)
pg.types.setTypeParser(1700, Number)

export const pool = new pg.Pool({ connectionString: config.databaseUrl })
export const query = (text, params) => pool.query(text, params)

export async function tx(fn) {
  const client = await pool.connect()
  try {
    await client.query('BEGIN')
    const out = await fn(client)
    await client.query('COMMIT')
    return out
  } catch (e) {
    await client.query('ROLLBACK')
    throw e
  } finally {
    client.release()
  }
}
