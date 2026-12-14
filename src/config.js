import 'dotenv/config'

export const config = {
  port: Number(process.env.PORT ?? 4000),
  databaseUrl: process.env.DATABASE_URL ?? 'postgresql://postgres:postgres@localhost:5432/cityfix',
  jwtSecret: process.env.JWT_SECRET ?? 'dev-secret-change-me',
  clientOrigin: process.env.CLIENT_ORIGIN ?? 'http://localhost:5173',
  aiUrl: process.env.AI_URL || '',
  duplicateRadiusM: Number(process.env.DUPLICATE_RADIUS_M ?? 20),
  proofRadiusM: Number(process.env.PROOF_RADIUS_M ?? 100),
}
