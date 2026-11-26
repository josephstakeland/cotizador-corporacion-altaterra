// API del lotizador: guarda el estado de los lotes en Netlify Blobs.
// GET  /api/lots            -> público, devuelve { statuses, prices, updatedAt }
// POST /api/lots            -> solo admin (Authorization: Bearer <ADMIN_PASSWORD>)
//      { action: "login" }                       valida la contraseña
//      { changes: { "A-1": "vendido" }, prices: { "A-1": 58150 } }
import { getStore } from "@netlify/blobs";
import { timingSafeEqual } from "node:crypto";

const KEY = "estado";
const VALID = ["disponible", "separado", "vendido"];
const ID_RE = /^[A-N]-\d{1,2}$/;

const json = (data, status = 200) =>
  new Response(JSON.stringify(data), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" },
  });

function passwordOk(req) {
  const expected = process.env.ADMIN_PASSWORD || "";
  const given = (req.headers.get("authorization") || "").replace(/^Bearer\s+/i, "");
  const a = Buffer.from(given);
  const b = Buffer.from(expected);
  return expected.length > 0 && a.length === b.length && timingSafeEqual(a, b);
}

export default async (req) => {
  const store = getStore({ name: "lotizador-bosques-del-sol-ii", consistency: "strong" });
  const read = async () => (await store.get(KEY, { type: "json" })) || { statuses: {}, prices: {}, updatedAt: null };

  if (req.method === "GET") return json(await read());

  if (req.method === "POST") {
    if (!process.env.ADMIN_PASSWORD) return json({ error: "Falta configurar ADMIN_PASSWORD en Netlify." }, 500);
    if (!passwordOk(req)) return json({ error: "Contraseña incorrecta." }, 401);

    let body = {};
    try { body = await req.json(); } catch { return json({ error: "Solicitud inválida." }, 400); }
    if (body.action === "login") return json({ ok: true });

    const data = await read();
    data.statuses ||= {};
    data.prices ||= {};
    for (const [id, st] of Object.entries(body.changes || {})) {
      if (!ID_RE.test(id) || !VALID.includes(st)) return json({ error: `Dato inválido: ${id}` }, 400);
      data.statuses[id] = st;
    }
    for (const [id, p] of Object.entries(body.prices || {})) {
      const n = Number(p);
      if (!ID_RE.test(id) || !Number.isFinite(n) || n < 1000 || n > 10000000) return json({ error: `Precio inválido: ${id}` }, 400);
      data.prices[id] = Math.round(n * 100) / 100;
    }
    data.updatedAt = new Date().toISOString();
    await store.setJSON(KEY, data);
    return json(data);
  }

  return json({ error: "Método no permitido." }, 405);
};

export const config = { path: "/api/lots" };
