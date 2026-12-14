import multer from 'multer'
import path from 'node:path'
import fs from 'node:fs'
import crypto from 'node:crypto'

// Photos are saved to ./uploads and served at /uploads/<file>.
// To move to cloud storage (S3, Cloudinary, Supabase Storage), only replace saveFile().
export const UPLOAD_DIR = path.resolve('uploads')
fs.mkdirSync(UPLOAD_DIR, { recursive: true })

export const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 8 * 1024 * 1024 },
  fileFilter: (_req, file, cb) => cb(null, /^image\//.test(file.mimetype)),
})

export async function saveFile(file) {
  const name = `${crypto.randomUUID()}${path.extname(file.originalname) || '.jpg'}`
  await fs.promises.writeFile(path.join(UPLOAD_DIR, name), file.buffer)
  return `/uploads/${name}`
}
