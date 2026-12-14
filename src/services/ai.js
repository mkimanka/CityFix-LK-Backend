import { config } from '../config.js'

// Calls the FastAPI service (YOLOv8 / MobileNetV2) when AI_URL is set.
// Otherwise uses a simple fallback so the rest of the system works without the model.
// Expected AI response: { category, confidence (0-100), severity (1-10) }
export async function classifyImage(file, hintCategory) {
  if (config.aiUrl && file) {
    try {
      const fd = new FormData()
      fd.append('file', new Blob([file.buffer], { type: file.mimetype }), file.originalname)
      const res = await fetch(`${config.aiUrl}/classify`, { method: 'POST', body: fd })
      if (res.ok) return await res.json()
    } catch (e) {
      console.warn('AI service unreachable, using fallback:', e.message)
    }
  }
  return { category: hintCategory ?? null, confidence: null, severity: 5, fallback: true }
}

export function priorityFromScore(score, upvotes = 0) {
  const s = score + Math.min(upvotes, 20) / 10
  if (s >= 8) return 'Critical'
  if (s >= 6) return 'High'
  if (s >= 4) return 'Medium'
  return 'Low'
}
