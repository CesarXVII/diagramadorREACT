// src/api/ai.js
export async function actOnDiagram(payload) {
  const res = await fetch(`${import.meta.env.VITE_API_URL}/api/ai/diagram/act`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    credentials: "include",
    body: JSON.stringify(payload), // <— payload: { prompt: string, model: {...} }
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || data?.error) throw new Error(data?.error || `HTTP ${res.status}`);
  return data; // { aiRunId, ops:[...], model? }
}

// NUEVO: subir imagen y obtener modelo
export async function analyzeImageToModel(file) {
  const form = new FormData();
  form.append("image", file);

  const res = await fetch(`${import.meta.env.VITE_API_URL}/api/ai/diagram/from-image`, {
    method: "POST",
    body: form,
    credentials: "include",
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || data?.error) throw new Error(data?.error || `HTTP ${res.status}`);
  return data; // { model } o { nodes, edges }
}
