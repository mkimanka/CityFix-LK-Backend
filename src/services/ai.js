import { config } from '../config.js'

// Map raw YOLOv8 class names to exact database category names
const CATEGORY_MAP = {
  pothole: 'Pothole',
  'road damage': 'Pothole',
  streetlight: 'Streetlight',
  'damaged lights': 'Streetlight',
  'damaged street light': 'Streetlight',
  'damaged streetlight': 'Streetlight',
  'broken streetlight': 'Streetlight',
  'fallen tree': 'Fallen tree',
  'water leak': 'Water leak',
  'pipe burst': 'Water leak',
  garbage: 'Garbage',
}

function normalizeCategory(raw) {
  if (!raw) return null
  return CATEGORY_MAP[raw.toLowerCase().trim()] ?? raw
}

// Calls the FastAPI service (YOLOv8) when AI_URL is set.
// Otherwise uses a simple fallback so the rest of the system works without the model.
// Expected AI response: { category, confidence (0-100), severity (1-10), detections?: [...] }
export async function classifyImage(file, hintCategory) {
  if (config.aiUrl && file) {
    try {
      const fd = new FormData()
      fd.append('file', new Blob([file.buffer], { type: file.mimetype }), file.originalname)
      const res = await fetch(`${config.aiUrl}/classify`, { method: 'POST', body: fd })
      if (res.ok) {
        const data = await res.json()
        return {
          ...data,
          category: normalizeCategory(data.category) ?? hintCategory ?? null,
          detections: Array.isArray(data.detections)
            ? data.detections.map((d) => ({
              ...d,
              class_name: normalizeCategory(d.class_name ?? d.category),
            }))
            : [],
        }
      }
    } catch (e) {
      console.warn('AI service unreachable, using fallback:', e.message)
    }
  }
  return { category: hintCategory ?? null, confidence: null, severity: 5, detections: [], fallback: true }
}

export function priorityFromScore(score, upvotes = 0) {
  const s = score + Math.min(upvotes, 20) / 10
  if (s >= 8) return 'Critical'
  if (s >= 6) return 'High'
  if (s >= 4) return 'Medium'
  return 'Low'
}