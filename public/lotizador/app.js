// Lotizador 3D · Bosques del Sol II · Corporación Altaterra
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { GTAOPass } from 'three/addons/postprocessing/GTAOPass.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';
import { LOTES } from './data.js';

/* ====================== CONFIGURACIÓN (edita aquí) ====================== */
const CONFIG = {
  whatsapp: '51999999999',      // número con código de país, sin + ni espacios
  inicial: 6000,                // inicial mínima en soles
  meses: 30,                    // plazo máximo de financiamiento
  proyecto: 'Bosques del Sol II',
  demoPassword: 'admin',        // solo para la vista previa sin servidor (no se usa en Netlify)
  // Fotos 360° (equirectangulares 2:1, .jpg) en public/lotizador/assets/360/
  // y agrégalos aquí para que aparezca el botón "Tour 360°". Ej.:
  // { nombre: 'Vista con dron', src: 'assets/360/dron-centro.jpg' }
  // pos: posición del dron en la maqueta [x, altura, z] (m); mira: punto al que mira al abrir.
  tours: [
    { nombre: 'Sobre el proyecto', src: 'assets/360/proyecto.jpg', pos: [-46.1, 89.6, 9.7], giro: 101.9, mira: [70, 0, 12], fov: 72 },
    { nombre: 'Desde la Panamericana', src: 'assets/360/panamericana.jpg', pos: [-464.7, 183.0, 44.7], giro: 101.6, mira: [-60, 0, 15], fov: 50 },
  ],
  inicio360: true,              // abrir la página en la vista 360° con los lotes encima
  // Foto 360° tomada con dron sobre el proyecto: se usa como cielo y horizonte real del 3D.
  fondo360: 'assets/360/fondo.jpg',
  // Rumbo (grados desde el norte) hacia donde queda la Panamericana desde el proyecto (lado de la Mz A).
  rumboPanamericana: 281.9,    // calibrado con la foto del dron
};
/* ======================================================================== */

const API = '/api/lots';
const $ = (id) => document.getElementById(id);
const lotizadorConfig = window.LOTIZADOR_CONFIG || {};

function supabaseOn() {
  const url = String(lotizadorConfig.supabaseUrl || '').trim();
  const key = String(lotizadorConfig.supabaseAnonKey || '').trim();
  return lotizadorConfig.dataMode === 'supabase' && Boolean(url) && Boolean(key) && !url.includes('YOUR_PROJECT');
}

const SUPABASE_CDN = 'https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2.49.8/+esm';
let sb = null;
let projectIdCache = '';

async function supabaseClient() {
  if (!sb) {
    const { createClient } = await import(SUPABASE_CDN);
    sb = createClient(String(lotizadorConfig.supabaseUrl).trim(), String(lotizadorConfig.supabaseAnonKey).trim(), {
      auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: false },
    });
  }
  return sb;
}

function lotKey(manzana, numero) {
  return `${String(manzana).trim().toUpperCase()}-${Number(numero)}`;
}

function splitLotKey(id) {
  const i = String(id).indexOf('-');
  return { manzana: String(id).slice(0, i).toUpperCase(), numero: Number(String(id).slice(i + 1)) };
}

async function bosquesProjectId(client) {
  if (projectIdCache) return projectIdCache;
  const fixed = String(lotizadorConfig.projectId || '').trim();
  if (fixed) {
    projectIdCache = fixed;
    return fixed;
  }
  const slug = String(lotizadorConfig.projectSlug || 'bosques-del-sol-ii').trim();
  const { data, error } = await client.from('projects').select('id').eq('slug', slug).maybeSingle();
  if (error) throw new Error(error.message);
  if (!data?.id) throw new Error('No encontré el proyecto Bosques del Sol II en Supabase.');
  projectIdCache = data.id;
  return data.id;
}

async function fetchSupabaseState() {
  const client = await supabaseClient();
  const projectId = await bosquesProjectId(client);
  const { data, error } = await client.from('lots').select('manzana, numero, price, status').eq('project_id', projectId);
  if (error) throw new Error(error.message);
  const statuses = {};
  const prices = {};
  for (const row of data || []) {
    const id = lotKey(row.manzana, row.numero);
    if (row.status) statuses[id] = row.status;
    const price = Number(row.price);
    if (Number.isFinite(price)) prices[id] = price;
  }
  return { statuses, prices };
}

async function isSupabaseAdmin(client) {
  const { data: userData, error: userError } = await client.auth.getUser();
  if (userError || !userData.user) return false;
  const { data, error } = await client.from('profiles').select('role').eq('id', userData.user.id).maybeSingle();
  if (error) throw new Error(error.message);
  return data?.role === 'admin';
}

async function saveSupabase(changes, prices) {
  const client = await supabaseClient();
  const projectId = await bosquesProjectId(client);
  const ids = new Set([...Object.keys(changes || {}), ...Object.keys(prices || {})]);
  for (const id of ids) {
    const { manzana, numero } = splitLotKey(id);
    const payload = {};
    if (changes?.[id]) payload.status = changes[id];
    if (prices && prices[id] != null && prices[id] !== '') payload.price = Number(prices[id]);
    if (!Object.keys(payload).length) continue;
    const { data, error } = await client
      .from('lots')
      .update(payload)
      .eq('project_id', projectId)
      .ilike('manzana', manzana)
      .eq('numero', numero)
      .select('id');
    if (error) throw new Error(error.message);
    if (!data?.length) throw new Error(`No se pudo guardar ${id}. Entra con un usuario administrador.`);
  }
  return fetchSupabaseState();
}
const soles = (n) => { const v = Number(n), d = Number.isInteger(v) ? 0 : 2; return 'S/ ' + v.toLocaleString('es-PE', { minimumFractionDigits: d, maximumFractionDigits: d }); };
const isMobile = matchMedia('(max-width:760px)').matches;
const lowPower = isMobile || (navigator.hardwareConcurrency || 8) <= 4;

/* ---------------- Plano: coordenadas del PDF (px) → metros ---------------- */
const S = 0.207, OX = 1080, OZ = 550;
const mx = (x) => (x - OX) * S, mz = (z) => (z - OZ) * S;
const rng = (a, b) => { const r = []; if (a <= b) for (let i = a; i <= b; i++) r.push(i); else for (let i = a; i >= b; i--) r.push(i); return r; };

const lots = [];   // {id,mz,lt,cx,cz,w,d,rot}
const pads = [];   // manzanas (vereda) {cx,cz,w,d,rot}
function addLot(m, lt, cx, cz, w, d, rot) { lots.push({ id: `${m}-${lt}`, mz: m, lt, cx, cz, w, d, rot }); }
function cell(m, lt, x0, z0, x1, z1, face) {
  const cx = (x0 + x1) / 2, cz = (z0 + z1) / 2, W = x1 - x0, D = z1 - z0;
  if (face === '+z') addLot(m, lt, cx, cz, W, D, 0);
  else if (face === '-z') addLot(m, lt, cx, cz, W, D, Math.PI);
  else if (face === '+x') addLot(m, lt, cx, cz, D, W, Math.PI / 2);
  else addLot(m, lt, cx, cz, D, W, -Math.PI / 2);
}
function row(m, ids, x0, z0, x1, z1, face, weights) {
  const X0 = mx(x0), X1 = mx(x1), Z0 = mz(z0), Z1 = mz(z1);
  const ws = weights || ids.map(() => 1), tot = ws.reduce((a, b) => a + b, 0);
  let x = X0;
  ids.forEach((id, i) => { const w = (X1 - X0) * ws[i] / tot; cell(m, id, x, Z0, x + w, Z1, face); x += w; });
}
function col(m, ids, x0, z0, x1, z1, face) {
  const X0 = mx(x0), X1 = mx(x1), Z0 = mz(z0), Z1 = mz(z1), h = (Z1 - Z0) / ids.length;
  ids.forEach((id, i) => cell(m, id, X0, Z0 + i * h, X1, Z0 + (i + 1) * h, face));
}
function pad(x0, z0, x1, z1) { pads.push({ cx: (mx(x0) + mx(x1)) / 2, cz: (mz(z0) + mz(z1)) / 2, w: mx(x1) - mx(x0) + 2.4, d: mz(z1) - mz(z0) + 2.4, rot: 0 }); }
function std(m, x0, x1, left = rng(16, 11), z0 = 607, z1 = 834) {
  const t = z0 + (z1 - z0) * 0.25, mid = (x0 + x1) / 2;
  row(m, [1, 2, 3, 4], x0, z0, x1, t, '-z');
  col(m, left, x0, t, mid, z1, '-x');
  col(m, rng(5, 10), mid, t, x1, z1, '+x');
  pad(x0, z0, x1, z1);
}

// Manzanas (según el plano de lotización)
col('A', rng(1, 12), 208, 497, 298, 833, '+x'); pad(208, 497, 298, 833);
row('B', rng(1, 17), 317, 432, 815, 512, '+z', [7.34, 6, 6, 6, 6, 6, 6, 6, 6, 6, 6, 6, 6, 6, 6, 6, 10.97]); pad(317, 432, 815, 512);
{ // Mz B: franja diagonal (lotes 18 al 27) junto a Calle Zorzales
  const a = [mx(848), mz(470)], b = [mx(884), mz(255)];
  const dx = b[0] - a[0], dz = b[1] - a[1], L = Math.hypot(dx, dz), ux = dx / L, uz = dz / L;
  let nx = -uz, nz = ux; if (nx < 0) { nx = -nx; nz = -nz; }
  const rot = Math.atan2(nx, nz), n = 10, D = 15;
  for (let k = 0; k < n; k++) { const t = L * (k + 0.5) / n; addLot('B', 18 + k, a[0] + ux * t, a[1] + uz * t, L / n, D, rot); }
  pads.push({ cx: (a[0] + b[0]) / 2, cz: (a[1] + b[1]) / 2, w: L + 2.4, d: D + 2.4, rot });
}
std('C', 332, 478); std('D', 513, 660); std('E', 700, 846, [17, 15, 14, 13, 12, 11]); std('F', 880, 1026);
std('J', 1332, 1480); std('L', 1516, 1662); std('M', 1700, 1846);
// Mz G: con Pasaje 1
row('G', [6, 7], 1062, 607, 1130, 664, '-z'); row('G', [8, 9], 1130, 607, 1202, 664, '-z'); row('G', [22, 23], 1219, 607, 1296, 664, '-z');
col('G', [5, 4, 3, 2, 1], 1062, 664, 1130, 834, '-x'); col('G', rng(10, 15), 1130, 664, 1202, 834, '+x'); col('G', rng(21, 16), 1219, 664, 1296, 834, '-x');
pad(1062, 607, 1202, 834); pad(1219, 607, 1296, 834);
row('H', [26, 25, ...rng(24, 14)], 905, 370, 1288, 441, '-z'); row('H', rng(1, 13), 905, 441, 1288, 513, '+z'); pad(905, 370, 1288, 513);
row('K', rng(35, 20), 1327, 370, 1785, 441, '-z'); row('K', rng(1, 16), 1327, 441, 1785, 513, '+z'); col('K', [19, 18, 17], 1785, 370, 1838, 513, '+x'); pad(1327, 370, 1838, 513);
row('I', rng(1, 5), 947, 296, 1222, 331, '+z', [13.39, 11.23, 11.23, 11.23, 11.23]); pad(947, 296, 1222, 331);
col('N', rng(17, 1), 1872, 342, 1950, 835, '-x'); pad(1872, 342, 1950, 835);

/* ---------------- Datos: precios y estados ---------------- */
const info = new Map(LOTES.map(([m, lt, area, price]) => [`${m}-${lt}`, { area, price }]));
lots.forEach((l, i) => {
  const d = info.get(l.id) || { area: null, price: null };
  l.i = i; l.area = d.area; l.basePrice = d.price; l.price = d.price; l.status = 'disponible';
});
const byId = new Map(lots.map((l) => [l.id, l]));
LOTES.forEach(([m, lt]) => { if (!byId.has(`${m}-${lt}`)) console.warn('Lote sin ubicación en el plano:', m, lt); });

/* ---------------- Render ---------------- */
const canvas = $('scene');
const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: 'high-performance' });
renderer.setPixelRatio(Math.min(devicePixelRatio, lowPower ? 1.6 : 2));
renderer.outputColorSpace = THREE.SRGBColorSpace;
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 1.0;
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFShadowMap;

const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(40, 1, 1, 15000);
const controls = new OrbitControls(camera, canvas);
controls.enableDamping = true; controls.dampingFactor = 0.08;
controls.maxPolarAngle = 1.45; controls.minDistance = 10; controls.maxDistance = 600;
controls.screenSpacePanning = false;

const pmrem = new THREE.PMREMGenerator(renderer);
scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
scene.environmentIntensity = 0.35;

// Cielo con degradado y bruma de valle costero
const skyMat = new THREE.ShaderMaterial({
  side: THREE.BackSide, depthWrite: false, fog: false,
  uniforms: { top: { value: new THREE.Color('#5b95cf') }, mid: { value: new THREE.Color('#a9c9e6') }, hor: { value: new THREE.Color('#e9e3d6') } },
  vertexShader: 'varying vec3 vP; void main(){ vP = normalize(position); gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.0); }',
  fragmentShader: 'uniform vec3 top; uniform vec3 mid; uniform vec3 hor; varying vec3 vP; void main(){ float h = max(vP.y, 0.0); vec3 c = mix(hor, mid, smoothstep(0.0, 0.12, h)); c = mix(c, top, smoothstep(0.12, 0.6, h)); gl_FragColor = vec4(c, 1.0); }',
});
const sky = new THREE.Mesh(new THREE.SphereGeometry(11000, 32, 16), skyMat);
scene.add(sky);
scene.fog = new THREE.Fog('#e6e2d8', 1200, 9000);

scene.add(new THREE.HemisphereLight('#cfe3f7', '#a08a63', 0.9));
const sun = new THREE.DirectionalLight('#fff1d6', 3.0);
sun.position.set(-160, 210, 140); sun.target.position.set(0, 0, 0);
sun.castShadow = true;
sun.shadow.mapSize.set(lowPower ? 2048 : 4096, lowPower ? 2048 : 4096);
Object.assign(sun.shadow.camera, { left: -230, right: 230, top: 150, bottom: -150, near: 10, far: 750 });
sun.shadow.bias = -0.0003; sun.shadow.normalBias = 0.5;
scene.add(sun, sun.target);

/* ---------------- Texturas procedurales ---------------- */
function noiseTex(base, spread, size = 256, rep = 1, extra) {
  const c = document.createElement('canvas'); c.width = c.height = size; const x = c.getContext('2d');
  x.fillStyle = base; x.fillRect(0, 0, size, size);
  const img = x.getImageData(0, 0, size, size), d = img.data;
  for (let i = 0; i < d.length; i += 4) { const n = (Math.random() - 0.5) * spread; d[i] += n; d[i + 1] += n; d[i + 2] += n; }
  x.putImageData(img, 0, 0);
  if (extra) extra(x, size);
  const t = new THREE.CanvasTexture(c); t.wrapS = t.wrapT = THREE.RepeatWrapping; t.repeat.set(rep, rep);
  t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 8; return t;
}
const T = {
  asphalt: noiseTex('#4a4d52', 26, 256, 60),
  sand: noiseTex('#c9b48a', 22, 256, 90, (x, s) => { for (let i = 0; i < 60; i++) { x.fillStyle = `rgba(150,125,85,${Math.random() * 0.12})`; x.beginPath(); x.arc(Math.random() * s, Math.random() * s, 4 + Math.random() * 18, 0, 7); x.fill(); } }),
  grass: noiseTex('#6f9f45', 34, 256, 6),
  plaster: noiseTex('#ffffff', 14, 128, 1),
  concrete: noiseTex('#d4d0c8', 22, 128, 1),
  walk: noiseTex('#d9d4ca', 10, 128, 30, (x, s) => { x.strokeStyle = 'rgba(120,110,95,.35)'; x.lineWidth = 2; for (let k = 0; k <= s; k += s / 4) { x.beginPath(); x.moveTo(k, 0); x.lineTo(k, s); x.stroke(); x.beginPath(); x.moveTo(0, k); x.lineTo(s, k); x.stroke(); } }),
};
T.brick = noiseTex('#b4643c', 18, 128, 1, (x, s) => { x.strokeStyle = 'rgba(235,215,190,.55)'; x.lineWidth = 2; for (let r = 0, k = 0; r < s; r += 8, k++) { x.beginPath(); x.moveTo(0, r); x.lineTo(s, r); x.stroke(); for (let c = (k % 2) * 8; c < s; c += 16) { x.beginPath(); x.moveTo(c, r); x.lineTo(c, r + 8); x.stroke(); } } });
T.weeds = noiseTex('#b9a57a', 30, 256, 8, (x, s) => { for (let i = 0; i < 260; i++) { x.fillStyle = `rgba(${90 + Math.random() * 40},${110 + Math.random() * 40},60,${0.25 + Math.random() * 0.4})`; x.beginPath(); x.arc(Math.random() * s, Math.random() * s, 1 + Math.random() * 4, 0, 7); x.fill(); } });
T.plowed = noiseTex('#a98d68', 20, 128, 10, (x, s) => { x.strokeStyle = 'rgba(80,60,40,.35)'; x.lineWidth = 3; for (let k = 0; k < s; k += 6) { x.beginPath(); x.moveTo(k, 0); x.lineTo(k, s); x.stroke(); } });
T.cane = noiseTex('#7d9d4a', 46, 128, 8, (x, s) => { for (let i = 0; i < 400; i++) { x.strokeStyle = `rgba(${150 + Math.random() * 60},${170 + Math.random() * 40},90,.35)`; const px = Math.random() * s, py = Math.random() * s; x.beginPath(); x.moveTo(px, py); x.lineTo(px + 4, py - 6); x.stroke(); } });
const fieldTex = ['#7ea94d', '#8fb85a', '#6d9a42', '#a7c46b', '#b9a774', '#86ad50'].map((c) => noiseTex(c, 30, 128, 4, (x, s) => { x.strokeStyle = 'rgba(40,60,20,.18)'; x.lineWidth = 2; for (let k = 0; k < s; k += 8) { x.beginPath(); x.moveTo(0, k); x.lineTo(s, k); x.stroke(); } }));

const PANO_KEEP = new Set();
const keepFrom = (i0) => scene.children.slice(i0).forEach((o) => PANO_KEEP.add(o));
const mat = (color, o = {}) => new THREE.MeshStandardMaterial({ color, roughness: 0.85, metalness: 0, ...o });
const box = new THREE.BoxGeometry(1, 1, 1);
function addBox(material, x, y, z, sx, sy, sz, rot = 0, shadow = true) {
  const m = new THREE.Mesh(box, material); m.position.set(x, y, z); m.scale.set(sx, sy, sz); m.rotation.y = rot;
  m.receiveShadow = true; m.castShadow = shadow; scene.add(m); return m;
}
function addPoly(pts, y, material) {
  const sh = new THREE.Shape(pts.map(([x, z]) => new THREE.Vector2(mx(x), -mz(z))));
  const g = new THREE.ShapeGeometry(sh); g.rotateX(-Math.PI / 2);
  const pos = g.attributes.position, uv = g.attributes.uv;
  for (let i = 0; i < pos.count; i++) uv.setXY(i, pos.getX(i) / 8, pos.getZ(i) / 8);
  const m = new THREE.Mesh(g, material); m.position.y = y; m.receiveShadow = true; scene.add(m); return m;
}

/* ---------------- Terreno, chacras y cerros ---------------- */
const ground = new THREE.Mesh(new THREE.PlaneGeometry(6000, 6000), mat('#ffffff', { map: T.sand }));
T.sand.repeat.set(220, 220);
ground.rotation.x = -Math.PI / 2; ground.receiveShadow = true; scene.add(ground);
let seed = 7; const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
const orchard = [];
for (let x = -900; x < 900; x += 66) for (let z = -620; z < 620; z += 50) {
  if (x > -330 && x < 215 && z > -250 && z < 72) continue;
  if (x > -260 && x < -150 && z < 140) continue;
  if (x > 470 && x < 560) continue;
  const w = 58 + rnd() * 5, d = 42 + rnd() * 5;
  const f = new THREE.Mesh(new THREE.PlaneGeometry(w, d), mat('#ffffff', { map: rnd() < 0.3 ? T.cane : fieldTex[Math.floor(rnd() * fieldTex.length)] }));
  f.rotation.x = -Math.PI / 2; f.rotation.z = (rnd() - 0.5) * 0.04; f.position.set(x + 33, 0.05, z + 25); f.receiveShadow = true; scene.add(f);
  if (rnd() < 0.33 && Math.abs(x) < 640 && Math.abs(z) < 420) for (let a = -w / 2 + 3; a < w / 2 - 2; a += 4.6) for (let b = -d / 2 + 3; b < d / 2 - 2; b += 4.6) orchard.push([x + 33 + a, z + 25 + b, 1.2 + rnd() * 0.7]);
}
// Cerros del valle de Virú al fondo (detrás del proyecto): crestas alargadas y rugosas
{
  const g = new THREE.IcosahedronGeometry(1, 4), p = g.attributes.position, v = new THREE.Vector3();
  for (let i = 0; i < p.count; i++) {
    v.fromBufferAttribute(p, i);
    const n = Math.sin(v.x * 5.1 + v.z * 2.3) * 0.08 + Math.sin(v.x * 11.7 - v.y * 7.3) * 0.05 + Math.sin(v.z * 17.1 + v.x * 3.3) * 0.03;
    v.multiplyScalar(1 + n); if (v.y < 0) v.y *= 0.2; p.setXYZ(i, v.x, v.y, v.z);
  }
  g.computeVertexNormals();
  const cols = ['#c7ad93', '#b99a80', '#d6c3ad', '#a98c75'];
  const n = 30;
  window.__cerros = [];
  cols.forEach((c, ci) => {
    const list = [];
    for (let k = ci; k < n; k += cols.length) list.push(k);
    const im = new THREE.InstancedMesh(g, mat(c, { roughness: 1 }), list.length), o = new THREE.Object3D();
    list.forEach((k, j) => {
      const ang = -1.2 + (k / (n - 1)) * 2.4 + (rnd() - 0.5) * 0.06, r = 5200 + rnd() * 1200;
      o.position.set(Math.cos(ang) * r, -10, Math.sin(ang) * r);
      o.rotation.set(0, ang + Math.PI / 2 + (rnd() - 0.5) * 0.6, 0);
      o.scale.set(1000 + rnd() * 900, 300 + rnd() * 520, 450 + rnd() * 350); o.updateMatrix(); im.setMatrixAt(j, o.matrix);
    });
    scene.add(im); window.__cerros.push(im);
  });
}

/* ---------------- Vías, límite y equipamiento ---------------- */
const boundary = [[200, 488], [315, 410], [845, 408], [858, 172], [985, 188], [1965, 328], [1962, 885], [200, 885]];
const roadMat = mat('#ffffff', { map: T.asphalt, roughness: 0.95 });
PANO_KEEP.add(addPoly(boundary, 0.08, roadMat));
const glow = mat('#38bdf8', { emissive: '#38bdf8', emissiveIntensity: 1.2 });
boundary.forEach((p, k) => {
  const q = boundary[(k + 1) % boundary.length];
  const a = new THREE.Vector2(mx(p[0]), mz(p[1])), b = new THREE.Vector2(mx(q[0]), mz(q[1]));
  addBox(glow, (a.x + b.x) / 2, 0.3, (a.y + b.y) / 2, a.distanceTo(b) + 0.4, 0.3, 0.4, -Math.atan2(b.y - a.y, b.x - a.x), false);
});
const PX = mx(200) - 49;   // la Panamericana queda ~40 m antes del límite del proyecto
addBox(mat('#ffffff', { map: T.asphalt, roughness: 0.95 }), PX, 0.06, 0, 18, 0.1, 1600, 0, false);
addBox(mat('#d6d0c4'), PX - 10, 0.08, 0, 2, 0.1, 1600, 0, false); addBox(mat('#d6d0c4'), PX + 10, 0.08, 0, 2, 0.1, 1600, 0, false);
addBox(mat('#facc15'), PX, 0.13, 0, 0.35, 0.02, 1600, 0, false);
const dashes = [];
for (let z = -790; z < 790; z += 9) { dashes.push([PX - 4.5, z, 0]); dashes.push([PX + 4.5, z, 0]); }
dashes.push(...rng(0, 4).map((k) => [PX + 12 + k * 7, mz(470), 1]));
const dashesIn = [];
for (const [z, x0, x1] of [[524, 320, 1840], [596, 320, 1840], [352, 905, 1840], [866, 205, 1955]])
  for (let x = mx(x0); x < mx(x1); x += 7) dashesIn.push([x, mz(z), 1]);
for (const list of [dashes, dashesIn]) {
  const im = new THREE.InstancedMesh(box, mat('#f1f5f9'), list.length), o = new THREE.Object3D();
  list.forEach(([x, z, h], i) => { o.position.set(x, 0.14, z); o.rotation.y = h ? Math.PI / 2 : 0; o.scale.set(0.22, 0.02, 3); o.updateMatrix(); im.setMatrixAt(i, o.matrix); });
  scene.add(im); if (list === dashesIn) PANO_KEEP.add(im);
}
const _iWalk = scene.children.length;
const walkMat = mat('#ffffff', { map: T.walk });
pads.forEach((p) => addBox(walkMat, p.cx, 0.15, p.cz, p.w, 0.3, p.d, p.rot, false));
addBox(mat('#d98a8f'), mx(1210.5), 0.2, (mz(607) + mz(834)) / 2, mx(1219) - mx(1202), 0.32, mz(834) - mz(607), 0, false); // Pasaje 1
keepFrom(_iWalk);

/* ---------------- Entorno real (foto con señalización) ----------------
   Panamericana Norte → caserío → pórtico de ingreso (esquina de la Mz A/B).
   Frente a la Mz A: terreno de terceros. La vía de acceso corre por el lado
   de las Mz C…M hasta la Nueva Panamericana. Al otro lado: Bosques del Sol I. */
const EX0 = PX + 10.5, EX1 = mx(200);           // franja entre la Panamericana y el proyecto
const EZ = mz(468);                             // eje del ingreso (pórtico)
const VZ = mz(866);                             // eje de la vía de acceso
const brick = mat('#ffffff', { map: T.brick, roughness: 0.95 });
const asph = mat('#ffffff', { map: T.asphalt, roughness: 0.95 });
// ingreso: dos carriles con berma central desde la Panamericana hasta el pórtico
addBox(asph, (EX0 + EX1 + 2) / 2, 0.1, EZ, EX1 + 2 - EX0, 0.12, 15, 0, false);
// Solo el hueco entre el fin de la vía y el límite del proyecto: no tapa lotes ni se sale del plano.
{
  const endPdf = 200 + 2 / S, northPdf = 468 - 7.5 / S;
  const edgeX = (z) => 200 + (488 - z) / 78 * 115;
  const seam = asph.clone(); seam.side = THREE.DoubleSide;
  PANO_KEEP.add(addPoly([[endPdf, northPdf], [edgeX(northPdf), northPdf], [edgeX(468), 468], [endPdf, 468]], 0.13, seam));
}
addBox(mat("#cfc9bd"), (EX0 + 6 + EX1 - 7) / 2, 0.25, EZ, EX1 - 13 - EX0, 0.3, 2.6, 0, false);
{ const bed = []; for (let x = EX0 + 8; x < EX1 - 8; x += 2.2) bed.push([x, EZ + (Math.random() - 0.5) * 1.2]);
  instanced(new THREE.IcosahedronGeometry(1, 1), mat('#b02a6b'), bed, (o, [x, z]) => { o.position.set(x, 0.6, z); o.scale.set(0.5, 0.32, 0.5); }, false); }
for (let k = 0; k < 7; k++) addBox(mat('#f8fafc'), EX0 + 4.2, 0.17, EZ - 6 + k * 2, 3.2, 0.02, 0.9, 0, false); // cebra
// vía de acceso (lado de las Mz C…M) desde la Panamericana
addBox(asph, (EX0 + mx(205)) / 2, 0.1, VZ, mx(205) - EX0, 0.12, 8, 0, false);
// caserío junto al pórtico (lado de Bosques del Sol I)
function caserio(x0, x1, z0, z1) {
  const roofG = mat('#9aa0a6', { map: T.concrete }), plastered = mat('#ebe6dc', { map: T.plaster }), pink = mat('#e7a6a6', { map: T.plaster }), dark = mat('#2b2f36');
  for (let z = z0; z < z1 - 6;) {
    const d = 7 + rnd() * 6;
    for (let x = x0; x < x1 - 5;) {
      const w = 7 + rnd() * 6, fl = 1 + Math.floor(rnd() * 3), h = fl * 2.8, cx = x + w / 2, cz = z + d / 2;
      const r = rnd(); addBox(r < 0.45 ? brick : r < 0.75 ? plastered : pink, cx, h / 2, cz, w, h, d);
      addBox(roofG, cx, h + 0.12, cz, w + 0.2, 0.24, d + 0.2);
      for (let c = -w / 2 + 0.3; c <= w / 2; c += 3.4) addBox(mat('#9ca3af'), cx + c, h + 0.7, cz + d / 2 - 0.3, 0.3, 1.2, 0.3, 0, false);
      addBox(dark, cx - w / 2 - 0.02, 1.2, cz, 0.06, 2.2, Math.min(3, d * 0.4), 0, false);
      if (rnd() < 0.6) addBox(mat('#1f2328'), cx + w * 0.2, h + 0.9, cz, 1.1, 1.3, 1.1);
      x += w + 0.3 + rnd() * 1.2;
    }
    z += d + 0.4 + rnd() * 1.5;
  }
}
caserio(EX0 + 2, EX1 - 1, mz(330), EZ - 9);
caserio(EX0 + 2, EX0 + 48, VZ + 6, VZ + 62);        // caserío junto a la vía de acceso
// terreno de terceros frente a la Mz A
{
  const z0 = EZ + 8, z1 = VZ - 4.5, x0 = EX0 + 1, x1 = EX1 - 0.5;
  const f = new THREE.Mesh(new THREE.PlaneGeometry(x1 - x0, z1 - z0), mat('#ffffff', { map: T.plowed }));
  f.rotation.x = -Math.PI / 2; f.position.set((x0 + x1) / 2, 0.07, (z0 + z1) / 2); f.receiveShadow = true; scene.add(f);
  groundLabel('TERCEROS', 0, 0, Math.PI / 2, 3, 'rgba(255,255,255,.75)', (x0 + x1) / 2, (z0 + z1) / 2);
}
// detrás de la Mz B: terreno con maleza y Bosques del Sol I
{
  const z1 = mz(406), z0 = z1 - 62, x0 = EX1 + 1, x1 = mx(800);
  const f = new THREE.Mesh(new THREE.PlaneGeometry(x1 - x0, z1 - z0), mat('#ffffff', { map: T.weeds }));
  f.rotation.x = -Math.PI / 2; f.position.set((x0 + x1) / 2, 0.07, (z0 + z1) / 2); f.receiveShadow = true; scene.add(f);
  const shrubs = [];
  for (let k = 0; k < 40; k++) shrubs.push([x0 + 3 + rnd() * (x1 - x0 - 6), z0 + 3 + rnd() * (z1 - z0 - 6), 0.5 + rnd() * 0.9]);
  instanced(new THREE.IcosahedronGeometry(1, 1), mat('#7f8d4a', { flatShading: true }), shrubs, (o, [x, z, s]) => { o.position.set(x, s * 0.6, z); o.scale.set(s * 1.4, s, s * 1.4); });
  const s0 = z0 - 2, s1 = s0 - 150, bx0 = EX0 + 1, bx1 = mx(900);
  const n = new THREE.Mesh(new THREE.PlaneGeometry(bx1 - bx0, s0 - s1), mat('#ffffff', { map: T.sand }));
  n.rotation.x = -Math.PI / 2; n.position.set((bx0 + bx1) / 2, 0.08, (s0 + s1) / 2); n.receiveShadow = true; scene.add(n);
  addBox(brick, (bx0 + bx1) / 2, 1.2, s0, bx1 - bx0, 2.4, 0.25);
  addBox(brick, bx0 + 40, 1.2, s0 - 30, 12, 2.4, 8); addBox(brick, bx0 + 80, 1.2, s0 - 16, 5, 2.4, 5);
  addBox(mat('#6fae47'), bx0 + 170, 0.15, s0 - 60, 24, 0.2, 14, 0, false);
  groundLabel('BOSQUES DEL SOL I', 0, 0, 0, 8, 'rgba(255,255,255,.85)', (bx0 + bx1) / 2, (s0 + s1) / 2);
}
// Nueva Panamericana (al fondo, detrás de la Mz N)
{
  const NX = 520;
  addBox(asph, NX, 0.06, 0, 16, 0.1, 1600, 0, false);
  addBox(mat('#facc15'), NX, 0.13, 0, 0.3, 0.02, 1600, 0, false);
  groundLabel('NUEVA PANAMERICANA', 0, 0, Math.PI / 2, 5, 'rgba(253,230,138,.95)', NX, -40);
}
// Grifo al frente, cruzando la Panamericana
{
  const gxc = PX - 34, gzc = mz(470);
  addBox(mat('#ffffff', { map: T.concrete }), gxc, 0.1, gzc, 40, 0.16, 60, 0, false);
  for (const sx of [-6, 6]) for (const sz of [-10, 0, 10]) addBox(mat('#e5e7eb'), gxc + sx, 2.7, gzc + sz, 0.5, 5.4, 0.5);
  addBox(mat('#f8fafc'), gxc, 5.6, gzc, 16, 0.5, 26);
  addBox(mat('#c81e1e'), gxc, 5.6, gzc, 16.2, 0.8, 26.2).scale.y = 0.35;
  for (const sz of [-10, 0, 10]) addBox(mat('#d1d5db'), gxc, 0.9, gzc + sz, 1, 1.8, 2);
  addBox(mat('#f4f1ea', { map: T.plaster }), gxc - 14, 2, gzc - 20, 10, 4, 8); addBox(mat('#c81e1e'), gxc - 14, 4.1, gzc - 20, 10.4, 0.3, 8.4);
  addBox(mat('#e5e7eb'), gxc + 16, 4, gzc + 24, 0.5, 8, 0.5); addBox(mat('#c81e1e'), gxc + 16, 8.6, gzc + 24, 0.4, 2.6, 4);
  groundLabel('GRIFO', 0, 0, Math.PI / 2, 4, 'rgba(255,255,255,.9)', gxc + 12, gzc);
}
// canal de regadío y caña al otro lado de la Panamericana
addBox(mat('#6e7f6a', { roughness: 0.3, metalness: 0.1 }), PX - 58, 0.04, 0, 3, 0.08, 1600, 0, false);

const concrete = mat('#ffffff', { map: T.concrete });
addPoly([[858, 172], [935, 181], [935, 250], [858, 250]], 0.32, concrete);
addPoly([[947, 183], [1222, 222], [1222, 294], [947, 294]], 0.32, concrete);
addPoly([[1224, 222], [1418, 250], [1418, 332], [1224, 332]], 0.32, mat('#ffffff', { map: T.grass }));
addPoly([[1420, 250], [1436, 253], [1436, 332], [1420, 332]], 0.33, mat('#d98a8f'));
addPoly([[1438, 253], [1908, 320], [1908, 332], [1438, 332]], 0.33, mat('#ffffff', { map: T.grass }));
const white = mat('#f4f1ea', { map: T.plaster }), blueRoof = mat('#2f5fa8'), greyRoof = mat('#7b8794');
function placeSign(text, x, y, z, w, h, bg, fg, tilt) {
  const c = document.createElement('canvas'); c.width = 512; c.height = 160; const g = c.getContext('2d');
  g.fillStyle = bg; g.fillRect(0, 0, 512, 160);
  g.fillStyle = fg; g.font = '800 78px Montserrat, Arial, sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle';
  g.fillText(text, 256, 84);
  const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 8;
  const mesh = new THREE.Mesh(new THREE.PlaneGeometry(w, h), new THREE.MeshBasicMaterial({ map: t, side: THREE.DoubleSide }));
  mesh.rotation.x = tilt; mesh.position.set(x, y, z); mesh.renderOrder = 3; scene.add(mesh); return mesh;
}
// Colegio (en los 2 lotes grandes detrás de la Mz I)
{
  const wallC = mat('#f3ead8', { map: T.plaster }), trimC = mat('#b4232c'), roofC = mat('#d9d4ca', { map: T.concrete }), win = mat('#1e3a5f', { roughness: 0.15, metalness: 0.4 });
  const pab = (cx, cz, w, d, fl, rot = 0) => {
    const H = fl * 3.3;
    addBox(wallC, cx, H / 2 + 0.3, cz, w, H, d, rot); addBox(roofC, cx, H + 0.45, cz, w + 0.3, 0.3, d + 0.3, rot);
    for (let f = 0; f < fl; f++) {
      addBox(trimC, cx, 0.3 + (f + 1) * 3.3 - 0.15, cz + d / 2 + 0.05, w + 0.1, 0.3, 0.12, rot, false);
      for (let x = -w / 2 + 2; x < w / 2 - 1; x += 3) addBox(win, cx + x, 0.3 + f * 3.3 + 1.7, cz + d / 2 + 0.06, 1.8, 1.4, 0.08, rot, false);
    }
    // corredor con columnas
    for (let x = -w / 2 + 1; x <= w / 2 - 1; x += 4) addBox(trimC, cx + x, 1.7, cz + d / 2 + 1.6, 0.35, 2.8, 0.35, rot);
    addBox(roofC, cx, 3.2, cz + d / 2 + 1.3, w, 0.2, 2.8, rot);
  };
  pab(2, -66.5, 40, 6.5, 2);                           // pabellón principal
  pab(-22, -64, 8, 12, 2);                            // ala lateral
  addBox(mat('#3f8f5a'), 8, 0.36, -56.8, 22, 0.06, 6.5, 0, false);          // losa deportiva
  addBox(mat('#ffffff'), 8, 0.4, -56.8, 0.15, 0.02, 6.5, 0, false);
  for (const s of [-1, 1]) addBox(mat('#e5e7eb'), 8 + s * 10.8, 1.6, -56.8, 0.2, 3, 2.4, 0, false); // arcos
  addBox(mat('#e5e7eb'), -10, 5, -56, 0.2, 9, 0.2, 0, false);                       // asta de bandera
  addBox(mat('#d91023'), -9, 8.8, -56, 2, 1.3, 0.05, 0, false);
  pab(-38, -73, 13, 6, 2);                            // segundo lote: pabellón inicial
  addBox(mat('#6fae47'), -38, 0.36, -64.5, 13, 0.06, 4, 0, false);          // patio inicial
  placeSign('COLEGIO', 2, 7.45, -66.5, 18, 3.4, '#b4232c', '#ffffff', -Math.PI / 2);
  placeSign('COLEGIO', 2, 5.2, -62.6, 10, 1.8, '#b4232c', '#ffffff', 0);
}
// Mercado (lote de techo azul)
{
  const cx = mx(1321), cz = mz(290), w = 36, d = 15;
  addBox(mat('#efe6d6', { map: T.plaster }), cx, 2.2, cz - d / 2 + 0.3, w, 4.4, 0.6);            // muro posterior
  for (let x = -w / 2; x <= w / 2; x += 4.5) for (const z of [-d / 2 + 0.3, d / 2 - 0.3]) addBox(mat('#9ca3af', { metalness: 0.5 }), cx + x, 2.6, cz + z, 0.35, 5.2, 0.35);
  addBox(blueRoof, cx, 5.6, cz - 3.6, w + 1.2, 0.25, d / 2 + 1, 0); addBox(blueRoof, cx, 5.6, cz + 3.6, w + 1.2, 0.25, d / 2 + 1, 0);
  scene.children.slice(-2).forEach((r, i) => { r.rotation.x = i ? -0.18 : 0.18; r.position.y = 6.1; });
  const puestos = ['#f59e0b', '#ef4444', '#22c55e', '#3b82f6', '#a855f7', '#f97316'];
  for (let x = -w / 2 + 3; x < w / 2 - 2; x += 4.4) for (const z of [-3.2, 3.2]) {
    addBox(mat('#e7e1d6'), cx + x, 0.6, cz + z, 3.6, 1.2, 2.2);
    addBox(mat(puestos[Math.abs(Math.round(x + z)) % puestos.length]), cx + x, 2.6, cz + z + (z > 0 ? 1.2 : -1.2), 3.6, 0.08, 1.2, 0, false);
  }
  addBox(mat('#0d2a6b'), cx, 6.9, cz + d / 2 + 0.6, 12, 1.6, 0.2);                     // letrero
  const c = document.createElement('canvas'); c.width = 512; c.height = 72; const g = c.getContext('2d');
  g.fillStyle = '#0d2a6b'; g.fillRect(0, 0, 512, 72); g.fillStyle = '#ffd55a'; g.font = '800 48px Montserrat, Arial'; g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillText('MERCADO', 256, 38);
  const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace;
  const s = new THREE.Mesh(new THREE.PlaneGeometry(11.6, 1.5), new THREE.MeshBasicMaterial({ map: t })); s.position.set(cx, 6.9, cz + d / 2 + 0.72); scene.add(s);
  addBox(mat('#ffffff', { map: T.asphalt }), cx, 0.36, cz + d / 2 + 4.5, w, 0.05, 6, 0, false);     // estacionamiento
  placeSign('MERCADO', cx, 6.85, cz, 16, 3.2, '#0d2a6b', '#ffd55a', -Math.PI / 2);
}

const placeHits = [];
const crowd = [];
function addPlaceHit(id, x, y, z, sx, sy, sz) {
  const mesh = new THREE.Mesh(box, new THREE.MeshBasicMaterial({ transparent: true, opacity: 0, depthWrite: false }));
  mesh.position.set(x, y, z); mesh.scale.set(sx, sy, sz); mesh.userData.place = id;
  scene.add(mesh); placeHits.push(mesh);
}
function makePerson(shirt, scale) {
  const g = new THREE.Group();
  const cloth = mat(shirt, { roughness: 0.8 }), pants = mat('#1e293b', { roughness: 0.9 }), skin = mat('#f0c7a4', { roughness: 0.7 });
  const body = new THREE.Mesh(box, cloth); body.scale.set(0.46 * scale, 0.62 * scale, 0.26 * scale); body.position.y = 0.95 * scale;
  const head = new THREE.Mesh(new THREE.SphereGeometry(0.16 * scale, 8, 8), skin); head.position.y = 1.4 * scale;
  const leg = (x) => {
    const pivot = new THREE.Group(); pivot.position.set(x * scale, 0.64 * scale, 0);
    const m = new THREE.Mesh(box, pants); m.scale.set(0.14 * scale, 0.5 * scale, 0.14 * scale); m.position.y = -0.25 * scale;
    pivot.add(m); return pivot;
  };
  const legL = leg(-0.12), legR = leg(0.12);
  g.add(body, head, legL, legR); g.userData.legs = [legL, legR];
  g.traverse((o) => { if (o.isMesh) o.castShadow = o.receiveShadow = true; });
  scene.add(g); return g;
}
{
  const mcx = mx(1321), mcz = mz(290);
  const shirts = ['#ef4444', '#3b82f6', '#f59e0b', '#22c55e', '#a855f7', '#0ea5e9', '#f8fafc', '#111827'];
  shirts.forEach((color, i) => {
    const g = makePerson(color, 1.7);
    crowd.push({ g, kind: 'market', phase: i / shirts.length, speed: 0.11 + (i % 3) * 0.025, x: mcx - 12 + (i % 4) * 8, z0: mcz + 13, z1: mcz + 1 });
  });
  const kidColors = ['#f43f5e', '#38bdf8', '#facc15', '#4ade80', '#fb7185', '#818cf8'];
  kidColors.forEach((color, i) => {
    const g = makePerson(color, 1.35);
    crowd.push({ g, kind: 'kid', phase: i * 1.05, cx: i < 4 ? 8 : -38, cz: i < 4 ? -56.8 : -64.5, rx: i < 4 ? 6.2 : 3.6, rz: i < 4 ? 1.8 : 1.1 });
  });
  addPlaceHit('colegio', -8, 4.2, -65, 70, 9, 23);
  addPlaceHit('mercado', mcx, 3.6, mcz, 40, 8, 18);
  const ball = new THREE.Mesh(new THREE.SphereGeometry(0.45, 12, 10), mat('#facc15', { roughness: 0.4 }));
  ball.castShadow = true; scene.add(ball);
  crowd.push({ g: ball, kind: 'ball', phase: 0, cx: 8, cz: -56.8 });
}
function stepCrowd(now) {
  crowd.forEach((a) => {
    const swing = Math.sin(now * 0.012 + a.phase * 6);
    if (a.g.userData.legs) { a.g.userData.legs[0].rotation.x = swing; a.g.userData.legs[1].rotation.x = -swing; }
    if (a.kind === 'ball') {
      const t = now * 0.001;
      a.g.position.set(a.cx + Math.sin(t * 1.3) * 5.5, 0.5 + Math.abs(Math.sin(t * 2.6)) * 2.2, a.cz + Math.cos(t * 0.9) * 1.4);
      return;
    }
    if (a.kind === 'market') {
      const t = (now * 0.001 * a.speed + a.phase) % 1;
      const ping = t < 0.5 ? t * 2 : 2 - t * 2;
      a.g.position.set(a.x, 0.4, a.z0 + (a.z1 - a.z0) * ping);
      a.g.rotation.y = t < 0.5 ? 0 : Math.PI;
    } else {
      const ang = now * 0.0007 + a.phase;
      const hop = Math.abs(Math.sin(now * 0.005 + a.phase)) * 0.7;
      a.g.position.set(a.cx + Math.cos(ang) * a.rx, 0.4 + hop, a.cz + Math.sin(ang * 1.4) * a.rz);
      a.g.rotation.y = -ang + Math.PI / 2;
    }
  });
}

// Alameda central: parques con palmeras, faroles y pérgolas
const _iPark = scene.children.length;
const parks = [[320, 538, 840, 582], [868, 538, 1298, 582], [1325, 538, 1810, 582]];
const palms = [], lamps = [], bushes = [], shade = [];
const parkMat = mat('#ffffff', { map: T.grass }), pathMat = mat('#e8dcc3', { map: T.walk }), wood = mat('#8a5a35');
parks.forEach(([x0, z0, x1, z1]) => {
  const cx = (mx(x0) + mx(x1)) / 2, cz = (mz(z0) + mz(z1)) / 2, w = mx(x1) - mx(x0), d = mz(z1) - mz(z0);
  addBox(mat('#cfc9bd'), cx, 0.18, cz, w + 0.6, 0.36, d + 0.6, 0, false);
  addBox(parkMat, cx, 0.22, cz, w, 0.42, d, 0, false);
  addBox(pathMat, cx, 0.44, cz, w - 3, 0.04, 2.8, 0, false);
  for (let x = mx(x0) + 4; x < mx(x1) - 3; x += 8) {
    palms.push([x, cz - 3.7, rnd()]); palms.push([x + 4, cz + 3.7, rnd()]);
    lamps.push([x + 2, cz - 1.9]);
    bushes.push([x + 1, cz - 6.4], [x + 5, cz + 6.4]);
  }
  for (let k = 0; k < 6; k++) shade.push([mx(x0) + 10 + rnd() * (w - 20), cz + (rnd() < 0.5 ? -6.6 : 6.6)]);
  for (const sx of [-2.4, 2.4]) for (const sz of [-1.6, 1.6]) addBox(wood, cx + sx, 1.6, cz + sz, 0.3, 2.8, 0.3);
  for (let k = -2.4; k <= 2.4; k += 0.6) addBox(wood, cx + k, 3.05, cz, 0.18, 0.18, 4);
});
keepFrom(_iPark);

/* ---------------- Casas (instanciadas) — estilo de casa limeña/costeña ----------------
   Muro frontal con portón de madera y puerta peatonal, reja de fierro encima, jardín o cochera,
   y la casa de 2–3 pisos detrás con ventanales de marco de madera, alero de teja y tanque. */
const BASE = 0.36, FH = 2.9;
function canvasTex(w, h, draw, rep = [1, 1], alpha = false) {
  const c = document.createElement('canvas'); c.width = w; c.height = h; const x = c.getContext('2d'); draw(x, w, h);
  const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 8;
  t.wrapS = t.wrapT = THREE.RepeatWrapping; t.repeat.set(...rep); return t;
}
const woodH = canvasTex(256, 256, (x, w, h) => {          // portón: tablas horizontales
  for (let y = 0; y < h; y += 16) { const g = 150 + Math.random() * 30; x.fillStyle = `rgb(${g + 40},${g - 40},${g - 95})`; x.fillRect(0, y, w, 16);
    for (let k = 0; k < 6; k++) { x.strokeStyle = `rgba(90,45,15,${0.15 + Math.random() * 0.2})`; x.beginPath(); x.moveTo(0, y + Math.random() * 16); x.bezierCurveTo(w / 3, y + Math.random() * 16, w * 2 / 3, y + Math.random() * 16, w, y + Math.random() * 16); x.stroke(); }
    x.fillStyle = 'rgba(60,30,10,.55)'; x.fillRect(0, y + 14, w, 2); }
  x.strokeStyle = 'rgba(50,25,8,.8)'; x.lineWidth = 6; x.strokeRect(3, 3, w - 6, h - 6);
});
const woodV = canvasTex(128, 256, (x, w, h) => {          // puerta: tablas verticales
  for (let X = 0; X < w; X += 16) { const g = 140 + Math.random() * 30; x.fillStyle = `rgb(${g + 35},${g - 45},${g - 95})`; x.fillRect(X, 0, 16, h); x.fillStyle = 'rgba(60,30,10,.55)'; x.fillRect(X + 14, 0, 2, h); }
  x.strokeStyle = 'rgba(50,25,8,.8)'; x.lineWidth = 6; x.strokeRect(3, 3, w - 6, h - 6);
  x.fillStyle = '#c9c4b8'; x.fillRect(w - 26, h * 0.5, 6, 18);
});
const railTex = canvasTex(256, 64, (x, w, h) => {         // reja de fierro
  x.clearRect(0, 0, w, h); x.fillStyle = '#16181b';
  x.fillRect(0, 4, w, 5); x.fillRect(0, h - 8, w, 5);
  for (let X = 4; X < w; X += 14) { x.fillRect(X, 0, 4, h); x.beginPath(); x.moveTo(X - 3, 4); x.lineTo(X + 2, -4); x.lineTo(X + 7, 4); x.fill(); }
}, [1, 1], true);
const winTex = canvasTex(256, 128, (x, w, h) => {         // ventanal con marco de madera
  const g = x.createLinearGradient(0, 0, w, h); g.addColorStop(0, '#3b5670'); g.addColorStop(0.5, '#6f8aa3'); g.addColorStop(1, '#2c4257');
  x.fillStyle = g; x.fillRect(0, 0, w, h);
  x.fillStyle = '#7a4a24'; x.fillRect(0, 0, w, 10); x.fillRect(0, h - 10, w, 10); x.fillRect(0, 0, 10, h); x.fillRect(w - 10, 0, 10, h);
  for (let X = 0; X < w; X += w / 6) x.fillRect(X - 3, 0, 6, h);
  x.fillRect(0, h * 0.42, w, 6);
});
const tileTex = canvasTex(128, 64, (x, w, h) => {         // teja andina
  for (let X = 0; X < w; X += 16) { const gr = x.createLinearGradient(X, 0, X + 16, 0); gr.addColorStop(0, '#8e3b22'); gr.addColorStop(0.5, '#c8653d'); gr.addColorStop(1, '#8e3b22'); x.fillStyle = gr; x.fillRect(X, 0, 16, h); }
  for (let y = 0; y < h; y += 16) { x.fillStyle = 'rgba(60,20,10,.4)'; x.fillRect(0, y, w, 3); }
});
const stoneTex = canvasTex(256, 64, (x, w, h) => {        // zócalo de piedra
  x.fillStyle = '#a7a39a'; x.fillRect(0, 0, w, h);
  for (let y = 0; y < h; y += 21) for (let X = (y / 21) % 2 * 20; X < w; X += 40) { const c = 130 + Math.random() * 50; x.fillStyle = `rgb(${c},${c - 4},${c - 12})`; x.fillRect(X + 1, y + 1, 38, 19); }
});

const PAL = {
  muro: ['#e9b949', '#efe3c8', '#f2efe8', '#e8b48f', '#cfd2d4', '#5f6670', '#f1d9a7', '#d9e2e6'],
  casa: ['#f2efe8', '#efe3c8', '#e7c9a6', '#f3e4c1', '#dfe3e6', '#e9b949', '#f0d4bd'],
  trim: ['#2f6fb5', '#f8fafc', '#7a4a24', '#2b2f36', '#2f6fb5', '#f8fafc'],
};
const C3 = (h) => new THREE.Color(h);
const hash = (s) => { let h = 2166136261; for (const ch of s) h = Math.imul(h ^ ch.charCodeAt(0), 16777619); return Math.abs(h); };
lots.forEach((l) => {
  const h = hash(l.id);
  l.floors = h % 6 === 0 ? 3 : 2;
  l.muro = C3(PAL.muro[h % PAL.muro.length]);
  l.facade = (h >> 3) % 3 === 0 ? l.muro.clone() : C3(PAL.casa[(h >> 5) % PAL.casa.length]);
  l.trim = C3(PAL.trim[(h >> 7) % PAL.trim.length]);
  l.rail = (h >> 9) % 2 === 0;
  l.tiles = (h >> 10) % 3 === 0;
  l.twoGarage = l.w > 9.5 && (h >> 11) % 2 === 0;
  l.flip = (h >> 12) % 2 === 0;
  l.hasTank = (h >> 13) % 5 !== 0;
  l.fw = Math.max(2.4, l.w - 0.3);
  l.yard = Math.min(3.6, Math.max(1.8, l.d * 0.2));       // patio / cochera delante de la casa
  l.hd = Math.max(3, Math.min(l.d - l.yard - 1.5, 12.5));
  l.front = l.d / 2 - l.yard;                              // fachada de la casa
  l.H = l.floors * FH;
});
const N = lots.length;
const cnt = { rail: 0, tile: 0, tank: 0, gar: 0, win: 0 };
lots.forEach((l) => { if (l.rail) cnt.rail++; if (l.tiles) cnt.tile++; if (l.hasTank) cnt.tank++; cnt.gar += l.twoGarage ? 2 : 1; cnt.win += l.floors - 1; });

const IM = (geo, m, n, cast = true) => { const im = new THREE.InstancedMesh(geo, m, Math.max(1, n)); im.castShadow = cast; im.receiveShadow = true; im.count = n; return im; };
const plates = IM(box, mat('#ffffff'), N, false);
const bodies = IM(box, mat('#ffffff', { map: T.plaster, roughness: 0.92 }), N);
const roofs = IM(box, mat('#ffffff', { map: T.concrete, roughness: 0.9 }), N);
const parapets = IM(box, mat('#ffffff', { map: T.plaster }), N * 2);
const trims = IM(box, mat('#ffffff', { roughness: 0.6 }), N * 2);
const walls = IM(box, mat('#ffffff', { map: T.plaster, roughness: 0.92 }), N);
const zocalos = IM(box, mat('#ffffff', { map: stoneTex }), N, false);
const garages = IM(box, mat('#ffffff', { map: woodH, roughness: 0.55 }), cnt.gar, false);
const pdoors = IM(box, mat('#ffffff', { map: woodV, roughness: 0.55 }), N, false);
const rails = IM(new THREE.PlaneGeometry(1, 1), new THREE.MeshStandardMaterial({ map: railTex, transparent: true, alphaTest: 0.4, side: THREE.DoubleSide, roughness: 0.4, metalness: 0.6 }), cnt.rail, false);
const windows = IM(new THREE.PlaneGeometry(1, 1), new THREE.MeshStandardMaterial({ map: winTex, roughness: 0.15, metalness: 0.3, envMapIntensity: 1.4 }), cnt.win, false);
const sideWins = IM(new THREE.PlaneGeometry(1, 1), new THREE.MeshStandardMaterial({ map: winTex, roughness: 0.15, metalness: 0.3 }), N, false);
const eaves = IM(box, mat('#ffffff', { map: tileTex, roughness: 0.8 }), cnt.tile);
const yards = IM(box, mat('#ffffff', { map: T.concrete }), N, false);
const tanks = IM(new THREE.CylinderGeometry(0.6, 0.6, 1.3, 14), mat('#1f2328', { roughness: 0.5 }), cnt.tank);

const _m = new THREE.Matrix4(), _q = new THREE.Quaternion(), _p = new THREE.Vector3(), _s = new THREE.Vector3(), UP = new THREE.Vector3(0, 1, 0), _e = new THREE.Euler();
function place(l, lx, ly, lz, sx, sy, sz, tilt = 0) {
  const c = Math.cos(l.rot), s = Math.sin(l.rot);
  _e.set(tilt, l.rot, 0, 'YXZ'); _q.setFromEuler(_e);
  _p.set(l.cx + lx * c + lz * s, ly, l.cz - lx * s + lz * c); _s.set(sx, sy, sz);
  return _m.compose(_p, _q, _s);
}
const ix = { par: 0, tr: 0, rail: 0, tile: 0, tank: 0, gar: 0, win: 0 };
lots.forEach((l, i) => {
  const zc = l.front - l.hd / 2, F = l.front, fw = l.fw, top = BASE + l.H, W = l.w, FZ = l.d / 2 - 0.12, WH = 2.6;
  const sgn = l.flip ? -1 : 1;
  plates.setMatrixAt(i, place(l, 0, 0.32, 0, W - 0.16, 0.1, l.d - 0.16));
  yards.setMatrixAt(i, place(l, 0, BASE + 0.02, F + l.yard / 2, W - 0.3, 0.04, l.yard - 0.2));
  bodies.setMatrixAt(i, place(l, 0, BASE + l.H / 2, zc, fw, l.H, l.hd));
  bodies.setColorAt(i, l.facade);
  roofs.setMatrixAt(i, place(l, 0, top + 0.12, zc, fw + 0.06, 0.24, l.hd + 0.06));
  parapets.setMatrixAt(ix.par++, place(l, 0, top + 0.5, F - 0.08, fw + 0.06, 0.8, 0.16));
  parapets.setMatrixAt(ix.par++, place(l, 0, top + 0.5, F - l.hd + 0.08, fw + 0.06, 0.8, 0.16));
  trims.setMatrixAt(ix.tr, place(l, 0, top + 0.95, F + 0.02, fw + 0.2, 0.22, 0.3)); trims.setColorAt(ix.tr++, l.trim);
  // muro frontal en el límite del lote
  walls.setMatrixAt(i, place(l, 0, BASE + WH / 2, FZ, W - 0.04, WH, 0.24)); walls.setColorAt(i, l.muro);
  zocalos.setMatrixAt(i, place(l, 0, BASE + 0.22, FZ + 0.14, W - 0.04, 0.44, 0.06));
  trims.setMatrixAt(ix.tr, place(l, 0, BASE + WH + 0.06, FZ, W + 0.02, 0.14, 0.34)); trims.setColorAt(ix.tr++, l.trim);
  // portón(es) de madera y puerta peatonal
  const gw = Math.min(3.0, W * 0.42), gh = 2.25, gy = BASE + 0.05 + gh / 2;
  if (l.twoGarage) {
    garages.setMatrixAt(ix.gar++, place(l, -W / 2 + gw / 2 + 0.35, gy, FZ + 0.14, gw, gh, 0.06));
    garages.setMatrixAt(ix.gar++, place(l, W / 2 - gw / 2 - 0.35, gy, FZ + 0.14, gw, gh, 0.06));
    pdoors.setMatrixAt(i, place(l, 0, BASE + 1.08, FZ + 0.14, 1.0, 2.1, 0.06));
  } else {
    const gx = sgn * (W / 2 - gw / 2 - 0.35);
    garages.setMatrixAt(ix.gar++, place(l, gx, gy, FZ + 0.14, gw, gh, 0.06));
    pdoors.setMatrixAt(i, place(l, gx - sgn * (gw / 2 + 0.95), BASE + 1.08, FZ + 0.14, 0.95, 2.1, 0.06));
  }
  if (l.rail) rails.setMatrixAt(ix.rail++, place(l, 0, BASE + WH + 0.6, FZ, W - 0.1, 1.05, 1));
  // ventanales en pisos altos
  for (let f = 1; f < l.floors; f++) windows.setMatrixAt(ix.win++, place(l, sgn * fw * 0.08, BASE + f * FH + 1.45, F + 0.02, fw * 0.62, 1.55, 1));
  sideWins.setMatrixAt(i, place(l, -sgn * fw * 0.3, BASE + 1.6, F + 0.02, Math.min(1.6, fw * 0.25), 1.1, 1));
  // alero de teja sobre el primer piso
  if (l.tiles) eaves.setMatrixAt(ix.tile++, place(l, 0, BASE + FH + 0.15, F + 0.42, fw + 0.3, 0.12, 0.95, 0.32));
  if (l.hasTank) tanks.setMatrixAt(ix.tank++, place(l, fw * 0.28, top + 0.9, zc - l.hd * 0.28, 1, 1, 1));
});
[bodies, walls, trims].forEach((m) => { m.instanceColor.needsUpdate = true; });
const houseParts = [bodies, roofs, parapets, trims, walls, zocalos, garages, pdoors, rails, windows, sideWins, eaves, yards, tanks];
scene.add(plates, ...houseParts);

// Vegetación
function instanced(geo, material, list, fn, shadow = true) {
  const im = new THREE.InstancedMesh(geo, material, Math.max(1, list.length)), o = new THREE.Object3D();
  im.count = list.length;
  list.forEach((it, i) => { o.rotation.set(0, 0, 0); fn(o, it, i); o.updateMatrix(); im.setMatrixAt(i, o.matrix); });
  im.castShadow = shadow; im.receiveShadow = true; scene.add(im); return im;
}
const trunkG = new THREE.CylinderGeometry(0.18, 0.3, 1, 7);
const _iVeg = scene.children.length;
instanced(trunkG, mat('#8b6b43'), palms, (o, [x, z, r]) => { o.position.set(x, 3.6, z); o.scale.set(1, 7.2, 1); o.rotation.z = (r - 0.5) * 0.12; });
const fronds = [];
palms.forEach(([x, z, r]) => { for (let k = 0; k < 7; k++) fronds.push([x, z, (k / 7) * Math.PI * 2 + r * 6]); });
const frondG = new THREE.BoxGeometry(0.9, 0.08, 3.4); frondG.translate(0, 0, 1.7);
instanced(frondG, mat('#3d8b3a', { roughness: 0.8 }), fronds, (o, [x, z, a]) => { o.position.set(x, 7.2, z); o.rotation.set(0.45, a, 0, 'YXZ'); });
instanced(new THREE.IcosahedronGeometry(1, 1), mat('#c2457a'), bushes, (o, [x, z]) => { o.position.set(x, 0.9, z); o.scale.set(1.1, 0.7, 1.1); }, false);
instanced(new THREE.IcosahedronGeometry(1, 1), mat('#4d8a3c', { flatShading: true }), shade, (o, [x, z]) => { o.position.set(x, 3.6, z); o.scale.set(2.6, 2.2, 2.6); });
instanced(trunkG, mat('#6b5136'), shade, (o, [x, z]) => { o.position.set(x, 1.4, z); o.scale.set(1, 2.8, 1); });
instanced(trunkG, mat('#334155'), lamps, (o, [x, z]) => { o.position.set(x, 2.4, z); o.scale.set(0.3, 4.8, 0.3); }, false);
instanced(new THREE.SphereGeometry(0.35, 10, 8), mat('#fff7cc', { emissive: '#ffe58a', emissiveIntensity: 0.9 }), lamps, (o, [x, z]) => { o.position.set(x, 4.9, z); }, false);
keepFrom(_iVeg);
instanced(new THREE.IcosahedronGeometry(1, 1), mat('#4a7a33', { flatShading: true }), orchard, (o, [x, z, s], i) => { o.position.set(x, s * 0.95, z); o.scale.set(s, s * 0.85, s); o.rotation.y = i; });

// Vehículos en la Panamericana
const cars = [];
const carCols = ['#c62828', '#f8fafc', '#1d4ed8', '#e5e7eb', '#111827', '#9ca3af', '#15803d', '#f8fafc'];
for (let k = 0; k < 14; k++) {
  const g = new THREE.Group(), big = k % 4 === 0;
  const body = new THREE.Mesh(box, mat(carCols[k % carCols.length], { roughness: 0.3, metalness: 0.5 }));
  body.scale.set(2.2, big ? 3.2 : 1.2, big ? 12 : 4.4); body.position.y = big ? 2 : 0.85; body.castShadow = true; g.add(body);
  const cab = new THREE.Mesh(box, mat('#1e293b', { roughness: 0.1, metalness: 0.6 }));
  if (big) { cab.scale.set(2.2, 2.4, 2.4); cab.position.set(0, 1.6, 7.2); } else { cab.scale.set(1.9, 0.75, 2.3); cab.position.set(0, 1.8, -0.2); }
  g.add(cab);
  const dir = k % 2 ? 1 : -1;
  g.position.set(PX - dir * 4.5, 0, -760 + k * 110);
  g.rotation.y = dir > 0 ? 0 : Math.PI;
  g.userData = { dir, v: 15 + (k % 3) * 4 };
  scene.add(g); cars.push(g);
}

// Pórtico de ingreso (diseño Bosques del Sol II): pilares con relieves, viga con nombre y emblema
const _iPort = scene.children.length;
// Ingreso real (foto del dron): camino recto desde la Panamericana hasta el proyecto
const ING = [[-280, 2.2], [-170, -17.5]];
const ING_ROT = -Math.atan2(ING[1][1] - ING[0][1], ING[1][0] - ING[0][0]);
const PORT = [-194, -13.3];        // pórtico sobre ese camino, antes de entrar a la Mz A/B
{
  const gx = PORT[0], gz = PORT[1], tl = new THREE.TextureLoader();
  const tex = (src, fn) => tl.load(src, (t) => { t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 8; fn && fn(t); });
  const terracota = mat('#9b4a2f', { roughness: 0.9 }), stone = mat('#d8c49a', { roughness: 0.85 }), navy = mat('#13203f', { roughness: 0.5 });
  const goldM = mat('#d6a21e', { metalness: 0.8, roughness: 0.3 });
  const pillarG = new THREE.CylinderGeometry(2.1 * Math.SQRT2, 2.8 * Math.SQRT2, 10, 4, 1); pillarG.rotateY(Math.PI / 4);
  const faces = [['assets/portico-izq.jpg', -1], ['assets/portico-der.jpg', 1]];
  faces.forEach(([src, side]) => {
    const pz = gz + side * 9.5;
    const p = new THREE.Mesh(pillarG, terracota); p.position.set(gx, 5.4, pz); p.castShadow = p.receiveShadow = true; scene.add(p);
    addBox(stone, gx, 0.5, pz, 6.6, 1, 6.6);                               // base de piedra
    addBox(stone, gx, 10.6, pz, 4.6, 0.6, 4.6);                            // remate
    const m = new THREE.MeshStandardMaterial({ roughness: 0.75 });
    tex(src, (t) => { m.map = t; m.needsUpdate = true; });
    const face = new THREE.Mesh(new THREE.PlaneGeometry(4.3, 8.6), m);
    face.position.set(gx - 2.47, 5.6, pz); face.rotation.y = -Math.PI / 2; scene.add(face);
    const back = face.clone(); back.position.x = gx + 2.47; back.rotation.y = Math.PI / 2; scene.add(back);
    for (const sx of [-1, 1]) addBox(mat('#334155'), gx + sx * 5, 3.5, pz + side * 4.5, 0.25, 7, 0.25, 0, false);
  });
  // viga
  addBox(navy, gx, 9.3, gz, 2.2, 2.6, 16.4);
  addBox(goldM, gx, 7.9, gz, 2.4, 0.25, 16.6, 0, false); addBox(goldM, gx, 10.7, gz, 2.4, 0.25, 16.6, 0, false);
  const c = document.createElement('canvas'); c.width = 1024; c.height = 160; const x = c.getContext('2d');
  x.fillStyle = '#13203f'; x.fillRect(0, 0, 1024, 160);
  const gr = x.createLinearGradient(0, 30, 0, 130); gr.addColorStop(0, '#ffe08a'); gr.addColorStop(1, '#c58b12');
  x.fillStyle = gr; x.font = '700 84px "Cinzel", "Trajan Pro", Georgia, serif'; x.textAlign = 'center'; x.textBaseline = 'middle';
  x.fillText('BOSQUES DEL SOL II', 512, 84);
  const tt = new THREE.CanvasTexture(c); tt.colorSpace = THREE.SRGBColorSpace; tt.anisotropy = 8;
  const name = new THREE.Mesh(new THREE.PlaneGeometry(15.6, 2.44), new THREE.MeshBasicMaterial({ map: tt }));
  name.position.set(gx - 1.12, 9.3, gz); name.rotation.y = -Math.PI / 2; scene.add(name);
  const name2 = name.clone(); name2.position.x = gx + 1.12; name2.rotation.y = Math.PI / 2; scene.add(name2);
  // escalonados andinos sobre la viga
  for (const side of [-1, 1]) { addBox(stone, gx, 11.2, gz + side * 5.2, 1.8, 0.8, 1.8); addBox(stone, gx, 11.8, gz + side * 4.4, 1.6, 0.6, 1.2); }
  // emblema circular dorado
  const em = new THREE.MeshBasicMaterial({ transparent: true, side: THREE.DoubleSide });
  tex('assets/portico-emblema.png', (t) => { em.map = t; em.needsUpdate = true; });
  const disc = new THREE.Mesh(new THREE.PlaneGeometry(5.2, 4.02), em);
  disc.position.set(gx, 12.6, gz); disc.rotation.y = -Math.PI / 2; scene.add(disc);
  // cartel Corporación Altaterra al pie del pilar derecho
  const sm = new THREE.MeshBasicMaterial(); tex('assets/portico-altaterra.jpg', (t) => { sm.map = t; sm.needsUpdate = true; });
  const sign = new THREE.Mesh(new THREE.PlaneGeometry(4.2, 1.26), sm);
  sign.position.set(gx - 3.4, 1.7, gz + 9.5 + 4.2); sign.rotation.y = -Math.PI / 2; scene.add(sign);
  addBox(stone, gx - 3.2, 0.8, gz + 13.7, 0.3, 1.6, 4.6);
  // faroles del ingreso
  for (const side of [-1, 1]) for (let k = 0; k < 1; k++) {
    addBox(mat('#334155'), gx - 8 - k * 12, 3.6, gz + side * 7.6, 0.22, 7.2, 0.22, 0, false);
    addBox(mat('#fff7cc', { emissive: '#ffe58a', emissiveIntensity: 0.8 }), gx - 8 - k * 12, 7.2, gz + side * 7.0, 0.5, 0.18, 1.4, 0, false);
  }
}

{ // girar el pórtico para que quede de frente al camino de ingreso
  const g = new THREE.Group(); g.position.set(PORT[0], 0, PORT[1]); g.rotation.y = ING_ROT;
  scene.children.slice(_iPort).forEach((o) => { o.position.x -= PORT[0]; o.position.z -= PORT[1]; g.add(o); });
  scene.add(g);
}
keepFrom(_iPort);
// Solo en la vista 360°: vías reales (según la foto del dron) y Nueva Panamericana (aproximada)
const _iNP = scene.children.length;
addBox(roadMat, (ING[0][0] + ING[1][0]) / 2, 0.11, (ING[0][1] + ING[1][1]) / 2, Math.hypot(ING[1][0] - ING[0][0], ING[1][1] - ING[0][1]), 0.12, 9, ING_ROT, false);
addBox(roadMat, (-325 + mx(205)) / 2, 0.11, mz(866), mx(205) + 325, 0.12, 9, 0, false);
{
  const a = new THREE.Vector2(560, -1100), b = new THREE.Vector2(1180, 1000), L = a.distanceTo(b), ang = -Math.atan2(b.y - a.y, b.x - a.x);
  addBox(roadMat, (a.x + b.x) / 2, 0.2, (a.y + b.y) / 2, L, 0.15, 22, ang, false);
  addBox(mat('#facc15', { emissive: '#facc15', emissiveIntensity: 0.4 }), (a.x + b.x) / 2, 0.3, (a.y + b.y) / 2, L, 0.05, 0.8, ang, false);
}
const NP_OBJS = scene.children.slice(_iNP); NP_OBJS.forEach((o) => { o.visible = false; PANO_KEEP.add(o); });

/* ---------------- Rótulos ---------------- */
function textTexture(text, { size = 64, color = '#ffffff', font = '800', pad = 16 } = {}) {
  const c = document.createElement('canvas'), x = c.getContext('2d');
  x.font = `${font} ${size}px Montserrat, Arial, sans-serif`;
  const w = Math.ceil(x.measureText(text).width) + pad * 2, h = size + pad * 2;
  c.width = w; c.height = h;
  x.font = `${font} ${size}px Montserrat, Arial, sans-serif`;
  x.fillStyle = color; x.textBaseline = 'middle'; x.textAlign = 'center'; x.fillText(text, w / 2, h / 2 + 2);
  const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 8;
  return { t, aspect: w / h };
}
function groundLabel(text, x, z, angle = 0, height = 2.4, color = 'rgba(255,255,255,.92)', wx, wz) {
  const { t, aspect } = textTexture(text, { color });
  const m = new THREE.Mesh(new THREE.PlaneGeometry(height * aspect, height), new THREE.MeshBasicMaterial({ map: t, transparent: true, depthWrite: false }));
  m.rotation.set(-Math.PI / 2, 0, angle); m.position.set(wx ?? mx(x), 0.2, wz ?? mz(z)); m.renderOrder = 2; scene.add(m);
}
const V = Math.PI / 2;
[['AV. PRIMAVERA', 580, 524], ['AV. PRIMAVERA', 1083, 596], ['AV. PRIMAVERA', 1570, 524], ['CALLE LAS HORTENSIAS', 1100, 352], ['CALLE LAS HORTENSIAS', 1600, 352]]
  .forEach(([t, x, z]) => groundLabel(t, x, z));
[['CALLE LOS GIRASOLES', 316], ['CALLE LOS LIRIOS', 496], ['CALLE LOS JAZMINES', 680], ['CALLE ZORZALES', 863], ['CALLE LAS CAMELIAS', 1045], ['CALLE GORRIONES', 1314], ['CALLE MARGARITAS', 1498], ['CALLE LAS GARZAS', 1682], ['CALLE LOS CLAVELES', 1860]]
  .forEach(([t, x]) => groundLabel(t, x, 725, V));
groundLabel('CALLE GORRIONES', 1308, 441, V); groundLabel('PASAJE 1', 1210.5, 725, V, 1.8);
groundLabel('PANAMERICANA NORTE', 0, 0, V, 5, 'rgba(253,230,138,.95)', PX + 4.5, -60); groundLabel('PANAMERICANA NORTE', 0, 0, V, 5, 'rgba(253,230,138,.95)', PX - 4.5, 120);
groundLabel('MERCADO', 0, 0, 0, 4.2, '#0d2a6b', mx(1321), mz(290) + 12);
groundLabel('COLEGIO', 0, 0, 0, 4.2, '#b4232c', 2, -58.5);

const letters = {};
lots.forEach((l) => { (letters[l.mz] ||= []).push(l); });
const letterSprites = [];
Object.entries(letters).forEach(([m, ls]) => {
  const c = document.createElement('canvas'); c.width = c.height = 128; const x = c.getContext('2d');
  x.fillStyle = '#f5b301'; x.beginPath(); x.arc(64, 64, 60, 0, 7); x.fill();
  x.fillStyle = '#0b1a44'; x.beginPath(); x.arc(64, 64, 50, 0, 7); x.fill();
  x.fillStyle = '#ffd55a'; x.font = '900 64px Montserrat, Arial'; x.textAlign = 'center'; x.textBaseline = 'middle'; x.fillText(m, 64, 68);
  const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace;
  const sp = new THREE.Sprite(new THREE.SpriteMaterial({ map: t, depthTest: false }));
  const cx = ls.reduce((a, l) => a + l.cx, 0) / ls.length, cz = ls.reduce((a, l) => a + l.cz, 0) / ls.length;
  sp.position.set(cx, 17, cz); sp.scale.set(6.5, 6.5, 1); sp.renderOrder = 5; scene.add(sp); letterSprites.push(sp);
});

// Rótulos de referencia para la vista 360° (como la foto con señalización)
const panoLabels = [];
function callout(text, x, y, z, h = 26) {
  const c = document.createElement('canvas'), g = c.getContext('2d'); g.font = '800 44px Montserrat, Arial';
  const w = Math.ceil(g.measureText(text).width) + 48; c.width = w; c.height = 76;
  g.font = '800 44px Montserrat, Arial'; g.fillStyle = 'rgba(255,255,255,.96)'; g.beginPath(); g.roundRect(2, 2, w - 4, 72, 14); g.fill();
  g.fillStyle = '#0b1a44'; g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillText(text, w / 2, 40);
  const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace;
  const sp = new THREE.Sprite(new THREE.SpriteMaterial({ map: t, depthTest: false, sizeAttenuation: false }));
  sp.center.set(0.5, 0); sp.position.set(x, y + h, z); sp.renderOrder = 9; sp.userData.aspect = w / 76;
  const line = new THREE.Line(new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(x, y, z), new THREE.Vector3(x, y + h, z)]), new THREE.LineBasicMaterial({ color: '#ffffff', depthTest: false }));
  line.renderOrder = 8; [sp, line].forEach((o) => { o.visible = false; scene.add(o); panoLabels.push(o); });
}
callout('PANAMERICANA NORTE', -262, 0, -42, 30);
callout('PÓRTICO DE INGRESO', PORT[0], 14, PORT[1], 22);
callout('ALAMEDA CENTRAL', 20, 3, 2, 24);
callout('VÍA DE ACCESO', 120, 0, 66, 14);
callout('TERCEROS', -228, 0, 28, 14);
callout('BOSQUES DEL SOL I', 121, 0, -208, 30);
callout('COLEGIO', 0, 7, -66, 14);
callout('MERCADO', mx(1321), 6, mz(290), 14);
callout('PUENTE VIRÚ', 898, 0, -1058, 70);
callout('CALIFORNIA', -690, 0, 488, 50);
callout('VÍCTOR RAÚL', -1533, 0, 2585, 140);
callout('NUEVA PANAMERICANA', 870, 0, -50, 60);
function sizeLabels() { const s = (isMobile ? 0.034 : 0.028) * Math.tan(THREE.MathUtils.degToRad(camera.fov) / 2) / Math.tan(THREE.MathUtils.degToRad(35)); panoLabels.forEach((o) => { if (o.isSprite) o.scale.set(s * o.userData.aspect, s, 1); }); }

// Marcador del lote seleccionado
const pin = new THREE.Group();
{
  const pm = mat('#f5b301', { metalness: 0.6, roughness: 0.25, emissive: '#7a5200', emissiveIntensity: 0.35 });
  const head = new THREE.Mesh(new THREE.SphereGeometry(1.5, 24, 16), pm); head.position.y = 3.2;
  const tip = new THREE.Mesh(new THREE.ConeGeometry(1.25, 3, 24), pm); tip.rotation.x = Math.PI; tip.position.y = 1.3;
  const dot = new THREE.Mesh(new THREE.SphereGeometry(0.6, 16, 12), mat('#0b1a44')); dot.position.set(0, 3.2, 1.2);
  pin.add(head, tip, dot); pin.visible = false; scene.add(pin);
}

/* ---------------- Colores por estado y filtros ---------------- */
const COL = { disponible: new THREE.Color('#58b56c'), separado: new THREE.Color('#e9a23b'), vendido: new THREE.Color('#d0554d') };
const PLATE = { disponible: new THREE.Color('#9fdc9a'), separado: new THREE.Color('#f6d08a'), vendido: new THREE.Color('#ef9f99') };
const ROOF = new THREE.Color('#d8d4cc'), FADE = new THREE.Color('#a3a8b0'), FADE_PLATE = new THREE.Color('#cfd3d8'), FADE_BODY = new THREE.Color('#c7ccd3'), HI = new THREE.Color('#facc15');
const state = { filter: 'todos', maxPrice: Infinity, houses: true, colors: false, hover: -1, sel: -1 };
const matches = (l) => (state.filter === 'todos' || l.status === state.filter) && (l.price == null || l.price <= state.maxPrice);
function paint() {
  lots.forEach((l, i) => {
    const ok = matches(l), hi = i === state.hover || i === state.sel;
    roofs.setColorAt(i, hi ? HI : !ok ? FADE : (state.colors || l.status !== 'disponible') ? COL[l.status] : ROOF);
    const pc = ok ? l.facade : FADE_BODY;
    parapets.setColorAt(2 * i, pc); parapets.setColorAt(2 * i + 1, pc);
    plates.setColorAt(i, hi ? HI : !ok ? FADE_PLATE : state.houses ? PLATE[l.status] : COL[l.status]);
    bodies.setColorAt(i, pc); walls.setColorAt(i, ok ? l.muro : FADE_BODY);
  });
  [roofs, plates, bodies, parapets, walls].forEach((m) => { m.instanceColor.needsUpdate = true; });
}
function counts() {
  const c = { disponible: 0, separado: 0, vendido: 0 };
  lots.forEach((l) => c[l.status]++);
  $('c-ok').textContent = c.disponible; $('c-sep').textContent = c.separado; $('c-sold').textContent = c.vendido;
}

/* ---------------- Cámara ---------------- */
let fly = null;
function flyTo(pos, target, ms = 1100) { fly = { p0: camera.position.clone(), t0: controls.target.clone(), p1: pos, t1: target, start: performance.now(), ms }; }
const VIEWS = {
  aerea: () => isMobile ? [new THREE.Vector3(-70, 240, 250), new THREE.Vector3(-30, 0, 0)] : [new THREE.Vector3(-85, 150, 225), new THREE.Vector3(-30, 0, 10)],
  planta: () => [new THREE.Vector3(isMobile ? 0 : -40, isMobile ? 640 : 390, 1), new THREE.Vector3(isMobile ? 0 : -40, 0, 0)],
  pana: () => [new THREE.Vector3(PX - 70, 48, mz(470) + 120), new THREE.Vector3(-150, 0, -4)],
  calle: () => [new THREE.Vector3(PX + 12, 2.6, mz(468) + 2.5), new THREE.Vector3(mx(200), 7.5, mz(468))],
};
function focusLot(l) {
  const t = new THREE.Vector3(l.cx, 0, l.cz);
  const front = new THREE.Vector3(Math.sin(l.rot), 0, Math.cos(l.rot));
  const dir = front.clone().multiplyScalar(isMobile ? 52 : 40).add(new THREE.Vector3(-front.z, 0, front.x).multiplyScalar(14));
  flyTo(t.clone().add(dir).add(new THREE.Vector3(0, isMobile ? 46 : 30, 0)), t);
}

/* ---------------- UI: ficha del lote ---------------- */
let admin = { token: null };
if (!supabaseOn()) {
  try { admin.token = sessionStorage.getItem('bds2_admin'); } catch {}
} else {
  const email = $('lgEmail');
  if (email) email.hidden = false;
  const hint = $('lgHint');
  if (hint) hint.textContent = 'Ingresa el correo y la contraseña de un administrador del cotizador.';
}
const STATUS_TXT = { disponible: 'Disponible', separado: 'Separado', vendido: 'Vendido' };
const PLACE_INFO = {
  colegio: {
    title: 'Colegio',
    legend: 'Pabellones y losa deportiva del proyecto. En el patio los niños juegan y recorren la cancha.',
    x: 2, z: -67, pinY: 8,
    look: new THREE.Vector3(8, 0.5, -58),
    cam: new THREE.Vector3(10, 34, -44),
  },
  mercado: {
    title: 'Mercado',
    legend: 'Mercado con puestos y acceso desde Calle Las Hortensias. Las personas entran y salen por el frente.',
    x: mx(1321) - 12, z: mz(290), pinY: 8,
    look: new THREE.Vector3(mx(1321), 1, mz(290) + 4),
    cam: new THREE.Vector3(mx(1321) + 6, 26, mz(290) + 28),
  },
};
let editStatus = null;
function showPlace(id, doFly = true) {
  const p = PLACE_INFO[id];
  if (!p) return;
  state.sel = -1; paint();
  $('card').classList.add('show', 'is-place');
  $('kTtl').textContent = p.title;
  $('kSub').textContent = `${CONFIG.proyecto} · California - Virú`;
  const b = $('kBadge'); b.className = 'badge b-lugar'; b.textContent = 'Equipamiento';
  $('kFine').textContent = p.legend;
  $('admin-box').classList.remove('show');
  if (isMobile) $('side').classList.remove('open');
  pin.visible = true; pin.position.set(p.x, p.pinY, p.z); pin.userData.base = p.pinY;
  if (doFly) { if (pm.on) lookAtPoint([p.x, 4, p.z]); else flyTo(p.cam.clone(), (p.look || new THREE.Vector3(p.x, 3, p.z)).clone()); }
}
function select(i, doFly = true) {
  $('card').classList.remove('is-place');
  state.sel = i; paint();
  if (i < 0) { $('card').classList.remove('show'); pin.visible = false; return; }
  const l = lots[i];
  $('kTtl').textContent = `Mz ${l.mz} · Lote ${l.lt}`;
  const b = $('kBadge'); b.className = 'badge b-' + l.status; b.textContent = STATUS_TXT[l.status];
  $('kPrice').textContent = l.price != null ? soles(l.price) : 'Consultar';
  $('kArea').textContent = l.area != null ? `${l.area} m²` : '—';
  $('kIni').textContent = soles(CONFIG.inicial);
  $('kMeses').textContent = `hasta ${CONFIG.meses} meses`;
  $('kCuota').textContent = l.price != null ? soles(Math.ceil((l.price - CONFIG.inicial) / CONFIG.meses)) + ' /mes' : '—';
  $('kFine').textContent = l.status === 'vendido'
    ? 'Este lote ya fue vendido. Escríbenos y te mostramos lotes similares disponibles.'
    : `Cuota referencial: (precio − inicial) ÷ ${CONFIG.meses} meses. Precios de lanzamiento sujetos a cambio; confirma con tu asesor.`;
  const msg = l.status === 'vendido'
    ? `Hola, vi que el lote ${l.lt} de la Mz ${l.mz} de ${CONFIG.proyecto} está vendido. ¿Qué lotes parecidos tienen disponibles?`
    : `Hola, me interesa el lote ${l.lt} de la Mz ${l.mz} en ${CONFIG.proyecto}${l.area ? ` (${l.area} m²` : ''}${l.price ? `, ${soles(l.price)})` : l.area ? ')' : ''}. ¿Me dan más información?`;
  $('kWa').href = `https://wa.me/${CONFIG.whatsapp}?text=${encodeURIComponent(msg)}`;
  $('admin-box').classList.toggle('show', !!admin.token);
  editStatus = l.status; markSeg();
  $('aPrice').value = l.price ?? ''; $('aMsg').textContent = '';
  $('card').classList.add('show');
  if (isMobile) $('side').classList.remove('open');
  pin.visible = true; pin.position.set(l.cx, (state.houses ? BASE + l.H + 1.2 : 0.5) + 1.5, l.cz);
  pin.userData.base = pin.position.y;
  if (doFly) { if (pm.on) lookAtPoint([l.cx, 0, l.cz]); else focusLot(l); }
}
function markSeg() { document.querySelectorAll('#aSeg button').forEach((b) => b.classList.toggle('on', b.dataset.s === editStatus)); }
$('kClose').onclick = () => select(-1);
document.querySelectorAll('#aSeg button').forEach((b) => b.onclick = () => { editStatus = b.dataset.s; markSeg(); });

/* ---------------- Búsqueda y filtros ---------------- */
const mzs = Object.keys(letters).sort();
$('selMz').innerHTML = mzs.map((m) => `<option value="${m}">Mz ${m}</option>`).join('');
function fillLots() {
  const m = $('selMz').value;
  $('selLt').innerHTML = letters[m].slice().sort((a, b) => a.lt - b.lt).map((l) => `<option value="${l.i}">Lote ${l.lt}</option>`).join('');
}
$('selMz').onchange = fillLots; fillLots();
$('go').onclick = () => select(Number($('selLt').value));
document.querySelectorAll('#filters button').forEach((b) => b.onclick = () => {
  document.querySelectorAll('#filters button').forEach((x) => x.classList.toggle('on', x === b));
  state.filter = b.dataset.f; paint();
});
function setupRange() {
  const ps = lots.map((l) => l.price).filter((p) => p != null);
  const lo = Math.floor(Math.min(...ps) / 1000) * 1000, hi = Math.ceil(Math.max(...ps) / 1000) * 1000;
  const r = $('maxP'); r.min = lo; r.max = hi;
  if (!isFinite(state.maxPrice) || state.maxPrice > hi) { r.value = hi; state.maxPrice = Infinity; }
  $('maxPv').textContent = isFinite(state.maxPrice) ? soles(state.maxPrice) : 'Todos';
}
$('maxP').oninput = (e) => {
  const v = Number(e.target.value);
  state.maxPrice = v >= Number(e.target.max) ? Infinity : v;
  $('maxPv').textContent = isFinite(state.maxPrice) ? soles(v) : 'Todos'; paint();
};
setupRange();
$('vAerea').onclick = () => flyTo(...VIEWS.aerea());
$('vPlanta').onclick = () => flyTo(...VIEWS.planta());
$('vPana').onclick = () => flyTo(...VIEWS.pana());
$('vCalle').onclick = () => flyTo(...VIEWS.calle(), 1600);
$('vCasas').onclick = () => {
  if (pm.on) return;
  state.houses = !state.houses;
  houseParts.forEach((m) => { m.visible = state.houses; });
  $('vCasas').textContent = state.houses ? 'Ver solo lotes' : 'Ver casas';
  if (state.sel >= 0) select(state.sel, false); else paint();
};
$('vColor').onclick = () => {
  state.colors = !state.colors;
  $('vColor').textContent = state.colors ? 'Techos reales' : 'Resaltar disponibles';
  paint();
};
$('toggleSide').onclick = () => $('side').classList.toggle('open');

/* ---------------- Interacción 3D ---------------- */
const ray = new THREE.Raycaster(), ndc = new THREE.Vector2();
function aim(ev) {
  const r = canvas.getBoundingClientRect();
  ndc.set(((ev.clientX - r.left) / r.width) * 2 - 1, -((ev.clientY - r.top) / r.height) * 2 + 1);
  ray.setFromCamera(ndc, camera);
}
function pickPlace(ev) {
  aim(ev);
  const hit = ray.intersectObjects(placeHits, false)[0];
  return hit ? hit.object.userData.place : null;
}
function pick(ev) {
  aim(ev);
  const hit = ray.intersectObjects(state.houses ? [roofs, bodies, plates] : [plates], false)[0];
  return hit ? hit.instanceId : -1;
}
const tip = $('tip');
canvas.addEventListener('pointermove', (ev) => {
  if (ev.pointerType !== 'mouse' || ev.buttons) return;
  const place = pickPlace(ev);
  if (place) {
    if (state.hover !== -1) { state.hover = -1; paint(); }
    canvas.style.cursor = 'pointer';
    tip.textContent = PLACE_INFO[place].title + ' ';
    const sp = document.createElement('span'); sp.textContent = 'Toca para ver'; tip.append(sp);
    tip.style.display = 'block'; tip.style.left = ev.clientX + 14 + 'px'; tip.style.top = ev.clientY + 14 + 'px';
    return;
  }
  const i = pick(ev);
  if (i !== state.hover) { state.hover = i; paint(); canvas.style.cursor = i >= 0 ? 'pointer' : ''; }
  if (i >= 0) {
    const l = lots[i];
    tip.textContent = `Mz ${l.mz} · Lote ${l.lt} `;
    const sp = document.createElement('span'); sp.textContent = `${STATUS_TXT[l.status]}${l.price ? ' · ' + soles(l.price) : ''}`; tip.append(sp);
    tip.style.display = 'block'; tip.style.left = ev.clientX + 14 + 'px'; tip.style.top = ev.clientY + 14 + 'px';
  } else tip.style.display = 'none';
});
canvas.addEventListener('pointerleave', () => { tip.style.display = 'none'; state.hover = -1; paint(); });
let down = null;
canvas.addEventListener('pointerdown', (ev) => { down = [ev.clientX, ev.clientY]; fly = null; });
canvas.addEventListener('pointerup', (ev) => {
  if (!down || Math.hypot(ev.clientX - down[0], ev.clientY - down[1]) > 6) return;
  const place = pickPlace(ev); if (place) { showPlace(place); return; }
  const i = pick(ev); if (i >= 0) select(i);
});

/* ---------------- Servidor / administrador ---------------- */
let demo = false;
let supabaseReady = false;
let adminRestored = false;
const LS = 'bds2_estado_demo';
function applyServer(d) {
  lots.forEach((l) => { l.status = 'disponible'; l.price = l.basePrice; });
  for (const [id, st] of Object.entries(d.statuses || {})) { const l = byId.get(id); if (l && STATUS_TXT[st]) l.status = st; }
  for (const [id, p] of Object.entries(d.prices || {})) { const l = byId.get(id); if (l && Number.isFinite(Number(p))) l.price = Number(p); }
  counts(); setupRange(); paint();
  if (state.sel >= 0 && !$('admin-box').contains(document.activeElement)) select(state.sel, false);
}
async function restoreSupabaseAdmin() {
  const client = await supabaseClient();
  const { data } = await client.auth.getSession();
  if (!data.session) return;
  if (await isSupabaseAdmin(client)) {
    admin.token = 'supabase';
    setAdminUI();
    if (state.sel >= 0) select(state.sel, false);
  }
}
async function loadState() {
  if (supabaseOn()) {
    try {
      applyServer(await fetchSupabaseState());
      supabaseReady = true;
      const bn = $('demo');
      if (bn) bn.style.display = 'none';
      if (!adminRestored) {
        adminRestored = true;
        await restoreSupabaseAdmin();
      }
    } catch (err) {
      if (!supabaseReady) {
        const bn = $('demo');
        bn.style.display = 'block';
        bn.textContent = 'No se pudieron leer los lotes en Supabase. ' + (err?.message || '');
      }
    }
    return;
  }
  try {
    const r = await fetch(API, { cache: 'no-store' });
    if (!r.ok || !(r.headers.get('content-type') || '').includes('json')) throw new Error('sin api');
    applyServer(await r.json());
  } catch {
    demo = true;
    let d = null; try { d = JSON.parse(localStorage.getItem(LS) || 'null'); } catch {}
    if (d) applyServer(d);
    const bn = $('demo'); bn.style.display = 'block';
    bn.textContent = (isMobile ? 'Vista previa · clave admin: ' : 'Vista previa: los cambios del administrador se guardan solo en este navegador. Contraseña de prueba: ') + CONFIG.demoPassword;
  }
}
async function post(body, token = admin.token) {
  if (supabaseOn()) {
    const client = await supabaseClient();
    if (body.action === 'login') {
      const { error } = await client.auth.signInWithPassword({ email: body.email, password: token });
      if (error) throw new Error(error.message === 'Invalid login credentials' ? 'Correo o contraseña incorrectos.' : error.message);
      if (!(await isSupabaseAdmin(client))) {
        await client.auth.signOut();
        throw new Error('Esta cuenta no es administradora.');
      }
      return { ok: true };
    }
    return saveSupabase(body.changes, body.prices);
  }
  if (demo) {
    if (token !== CONFIG.demoPassword) throw new Error('Contraseña incorrecta.');
    if (body.action === 'login') return { ok: true };
    let d = { statuses: {}, prices: {} }; try { d = JSON.parse(localStorage.getItem(LS) || 'null') || d; } catch {}
    Object.assign(d.statuses, body.changes || {}); Object.assign(d.prices, body.prices || {});
    d.updatedAt = new Date().toISOString();
    try { localStorage.setItem(LS, JSON.stringify(d)); } catch {}
    return d;
  }
  const r = await fetch(API, { method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer ' + token }, body: JSON.stringify(body) });
  const d = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(d.error || 'No se pudo guardar.');
  return d;
}
function setAdminUI() {
  const on = !!admin.token;
  $('adminBtn').hidden = on; $('listBtn').hidden = !on; $('logoutBtn').hidden = !on;
  $('admin-box').classList.toggle('show', on && state.sel >= 0);
}
$('adminBtn').onclick = () => { $('login').classList.add('show'); $('lgErr').textContent = ''; $('lgPass').value = ''; setTimeout(() => $(supabaseOn() ? 'lgEmail' : 'lgPass').focus(), 50); };
$('lgCancel').onclick = () => $('login').classList.remove('show');
$('lgForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const p = $('lgPass').value.trim();
  const email = ($('lgEmail').value || '').trim();
  if (supabaseOn() && (!email || !p)) {
    $('lgErr').textContent = 'Escribe el correo y la contraseña.';
    return;
  }
  if (!p) return;
  $('lgErr').textContent = 'Verificando…';
  try {
    await post({ action: 'login', email }, p);
    if (supabaseOn()) admin.token = 'supabase';
    else { admin.token = p; try { sessionStorage.setItem('bds2_admin', p); } catch {} }
    $('login').classList.remove('show'); setAdminUI(); if (state.sel >= 0) select(state.sel, false);
  } catch (err) { $('lgErr').textContent = err.message; }
});
$('logoutBtn').onclick = async () => {
  admin.token = null;
  try { sessionStorage.removeItem('bds2_admin'); } catch {}
  if (supabaseOn() && sb) { try { await sb.auth.signOut(); } catch {} }
  setAdminUI();
};
$('aSave').onclick = async () => {
  if (state.sel < 0) return;
  const l = lots[state.sel], body = { changes: { [l.id]: editStatus } };
  const pv = $('aPrice').value.trim();
  if (pv !== '' && Number(pv) !== l.price) body.prices = { [l.id]: Number(pv) };
  $('aMsg').textContent = 'Guardando…';
  try { applyServer(await post(body)); select(state.sel, false); $('aMsg').textContent = 'Guardado ✓'; }
  catch (err) { $('aMsg').textContent = err.message; if (/contraseña/i.test(err.message)) $('logoutBtn').onclick(); }
};
function renderList() {
  const q = $('lsQ').value.trim().toUpperCase().replace(/\s+/g, '');
  const rows = lots.filter((l) => !q || l.id.startsWith(q) || l.mz === q).sort((a, b) => a.mz.localeCompare(b.mz) || a.lt - b.lt);
  const tb = $('lsBody'); tb.innerHTML = '';
  rows.forEach((l) => {
    const tr = document.createElement('tr');
    const td = (t, cls) => { const c = document.createElement('td'); c.textContent = t; if (cls) c.className = cls; tr.append(c); };
    td(`Mz ${l.mz} · Lt ${l.lt}`); td(l.area != null ? `${l.area} m²` : '—', 'n'); td(l.price != null ? soles(l.price) : '—', 'n');
    const c = document.createElement('td'), s = document.createElement('select');
    s.setAttribute('aria-label', `Estado de ${l.id}`);
    Object.entries(STATUS_TXT).forEach(([v, t]) => { const o = document.createElement('option'); o.value = v; o.textContent = t; o.selected = v === l.status; s.append(o); });
    s.onchange = async () => {
      $('lsMsg').textContent = `Guardando ${l.id}…`;
      try { applyServer(await post({ changes: { [l.id]: s.value } })); $('lsMsg').textContent = `${l.id} → ${STATUS_TXT[s.value]} ✓`; }
      catch (err) { $('lsMsg').textContent = err.message; s.value = l.status; }
    };
    c.append(s); tr.append(c); tb.append(tr);
  });
}
$('listBtn').onclick = () => { $('list').classList.add('show'); renderList(); };
$('lsClose').onclick = () => $('list').classList.remove('show');
$('lsQ').oninput = renderList;

/* ---------------- Vista 360° real con la lotización encima ----------------
   La foto 360° del dron se usa como fondo y la cámara se coloca en la posición exacta del dron:
   los lotes 3D quedan calzados sobre el terreno real de la foto. */
const panoRot = () => THREE.MathUtils.degToRad(CONFIG.rumboPanamericana - 180);
const pm = { on: false, k: 0, yaw: 0, pitch: 0, tex: {}, saved: null };
const panoKeep = new Set([plates, ...houseParts, pin, ...letterSprites, ...PANO_KEEP, ...panoLabels]);
function lookAtPoint(p, animate = true) {
  const d = new THREE.Vector3(...p).sub(camera.position);
  const yaw = Math.atan2(-d.x, -d.z), pitch = Math.atan2(d.y, Math.hypot(d.x, d.z));
  if (!animate) { pm.yaw = yaw; pm.pitch = pitch; return; }
  let dy = yaw - pm.yaw; dy = Math.atan2(Math.sin(dy), Math.cos(dy));
  pm.anim = { y0: pm.yaw, p0: pm.pitch, dy, dp: pitch - pm.pitch, t0: performance.now() };
}
function enterPano(k) {
  const t = CONFIG.tours[k]; if (!t) return;
  if (!pm.on) {
    pm.saved = { pos: camera.position.clone(), target: controls.target.clone(), fov: camera.fov, houses: state.houses, bg: scene.background, fog: scene.fog, vis: [] };
    scene.children.forEach((c) => { if (!panoKeep.has(c) && !c.isLight) { pm.saved.vis.push([c, c.visible]); c.visible = false; } });
    state.houses = false; houseParts.forEach((m) => { m.visible = false; });
    Object.assign(plates.material, { transparent: true, opacity: 0.62, depthWrite: false }); plates.material.needsUpdate = true;
    Object.assign(roadMat, { transparent: true, opacity: 0.8 }); roadMat.needsUpdate = true;
    [...panoLabels, ...NP_OBJS].forEach((o) => { o.visible = true; }); sizeLabels();
    letterSprites.forEach((s) => { s.scale.set(9, 9, 1); s.visible = true; });
    pin.scale.setScalar(2.4);
    scene.fog = null; controls.enabled = false; pm.on = true;
    document.body.classList.add('pano');
  }
  pm.k = k;
  camera.position.set(...t.pos); camera.fov = t.fov || 70; camera.updateProjectionMatrix();
  lookAtPoint(t.mira, false);
  const use = (tex) => { scene.background = tex; scene.backgroundRotation.set(0, THREE.MathUtils.degToRad(t.giro ?? CONFIG.rumboPanamericana - 180), 0); };
  if (pm.tex[k]) use(pm.tex[k]);
  else { $('panoMsg').textContent = 'Cargando foto 360°…'; new THREE.TextureLoader().load(t.src, (tex) => {
    tex.mapping = THREE.EquirectangularReflectionMapping; tex.colorSpace = THREE.SRGBColorSpace; tex.anisotropy = 8;
    pm.tex[k] = tex; if (pm.k === k) use(tex); $('panoMsg').textContent = '';
  }); }
  document.querySelectorAll('#panoBar [data-k]').forEach((b) => b.classList.toggle('on', Number(b.dataset.k) === k));
  $('pCasas').textContent = state.houses ? 'Ocultar casas' : 'Ver casas 3D';
  paint();
}
function exitPano() {
  if (!pm.on) return;
  const s = pm.saved; pm.on = false;
  s.vis.forEach(([c, v]) => { c.visible = v; });
  scene.background = s.bg; scene.fog = s.fog; if (state.fondo) scene.backgroundRotation.set(0, panoRot(), 0);
  state.houses = s.houses; houseParts.forEach((m) => { m.visible = state.houses; });
  Object.assign(plates.material, { transparent: false, opacity: 1, depthWrite: true }); plates.material.needsUpdate = true;
  Object.assign(roadMat, { transparent: false, opacity: 1 }); roadMat.needsUpdate = true;
  [...panoLabels, ...NP_OBJS].forEach((o) => { o.visible = false; });
  letterSprites.forEach((sp) => sp.scale.set(6.5, 6.5, 1)); pin.scale.setScalar(1);
  camera.position.copy(s.pos); controls.target.copy(s.target); camera.fov = s.fov; camera.updateProjectionMatrix();
  controls.enabled = true; document.body.classList.remove('pano');
  if (state.sel >= 0) select(state.sel, false); else paint();
}
if (CONFIG.tours.length) {
  $('tourBtn').hidden = false;
  $('tourBtn').onclick = () => enterPano(pm.k);
  CONFIG.tours.forEach((t, k) => { const b = document.createElement('button'); b.className = 'btn'; b.dataset.k = k; b.textContent = t.nombre; b.onclick = () => enterPano(k); $('panoViews').append(b); });
}
$('pSalir').onclick = exitPano;
$('pCasas').onclick = () => {
  state.houses = !state.houses; houseParts.forEach((m) => { m.visible = state.houses; });
  $('pCasas').textContent = state.houses ? 'Ocultar casas' : 'Ver casas 3D';
  if (state.sel >= 0) select(state.sel, false); else paint();
};
// mirar alrededor (arrastrar), acercar (rueda o pellizco)
{
  const pts = new Map(); let pinch = 0;
  canvas.addEventListener('pointerdown', (e) => { if (!pm.on) return; pts.set(e.pointerId, [e.clientX, e.clientY]); pm.anim = null; canvas.setPointerCapture?.(e.pointerId); });
  canvas.addEventListener('pointermove', (e) => {
    if (!pm.on || !pts.has(e.pointerId)) return;
    const [px, py] = pts.get(e.pointerId); pts.set(e.pointerId, [e.clientX, e.clientY]);
    if (pts.size === 2) {
      const [a, b] = [...pts.values()], d = Math.hypot(a[0] - b[0], a[1] - b[1]);
      if (pinch) { camera.fov = THREE.MathUtils.clamp(camera.fov * pinch / d, 22, 100); camera.updateProjectionMatrix(); }
      pinch = d; return;
    }
    const f = THREE.MathUtils.degToRad(camera.fov) / innerHeight;
    pm.yaw += (e.clientX - px) * f; pm.pitch = THREE.MathUtils.clamp(pm.pitch + (e.clientY - py) * f, -1.55, 1.2);
  });
  const up = (e) => { pts.delete(e.pointerId); if (pts.size < 2) pinch = 0; };
  canvas.addEventListener('pointerup', up); canvas.addEventListener('pointercancel', up);
  canvas.addEventListener('wheel', (e) => { if (!pm.on) return; e.preventDefault(); camera.fov = THREE.MathUtils.clamp(camera.fov + e.deltaY * 0.04, 22, 100); camera.updateProjectionMatrix(); }, { passive: false });
}
// Fondo 360° real: cielo, cerros y valle reales detrás de la maqueta
let fondoTex = null;
function setFondo(on) {
  state.fondo = on;
  $('vFondo').textContent = on ? 'Cielo simulado' : 'Cielo real 360°';
  const apply = () => {
    const bg = on ? fondoTex : null, fog = pm.on ? pm.saved.fog : scene.fog;
    if (pm.on) pm.saved.bg = bg; else { scene.background = bg; scene.backgroundRotation.set(0, panoRot(), 0); }
    const vis = (o, v) => { const s = pm.on && pm.saved.vis.find((e) => e[0] === o); if (s) s[1] = v; else o.visible = v; };
    vis(sky, !on); window.__cerros.forEach((m) => vis(m, !on));
    if (fog) fog.color.set(on ? '#d6d9da' : '#e6e2d8');
    sun.intensity = on ? 2.3 : 3.0;
  };
  if (on && !fondoTex) new THREE.TextureLoader().load(CONFIG.fondo360, (tex) => {
    tex.mapping = THREE.EquirectangularReflectionMapping; tex.colorSpace = THREE.SRGBColorSpace;
    fondoTex = tex;
    apply();
  }); else apply();
}
state.fondo = false;
if (CONFIG.fondo360) { $('vFondo').hidden = false; $('vFondo').onclick = () => setFondo(!state.fondo); setFondo(true); }
addEventListener('keydown', (e) => { if (e.key === 'Escape') ['login', 'list'].forEach((id) => $(id).classList.remove('show')); });

/* ---------------- Post-proceso (sombras de contacto) y bucle ---------------- */
let composer = null;
if (!lowPower) {
  try {
    composer = new EffectComposer(renderer);
    composer.addPass(new RenderPass(scene, camera));
    const ao = new GTAOPass(scene, camera, innerWidth, innerHeight);
    ao.updateGtaoMaterial({ radius: 2.2, distanceExponent: 1.4, thickness: 1.2, scale: 1.1 });
    ao.blendIntensity = 0.85;
    composer.addPass(ao);
    composer.addPass(new OutputPass());
  } catch (e) { console.warn('Sin oclusión ambiental', e); composer = null; }
}
function resize() {
  const w = innerWidth, h = innerHeight;
  renderer.setSize(w, h, false); camera.aspect = w / h; camera.updateProjectionMatrix();
  if (composer) composer.setSize(w, h);
}
addEventListener('resize', resize); resize();
const [p0, t0] = VIEWS.aerea(); camera.position.copy(p0); controls.target.copy(t0);
const ease = (t) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2);
let last = performance.now();
const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches;
renderer.setAnimationLoop(() => {
  const now = performance.now(), dt = Math.min((now - last) / 1000, 0.05); last = now;
  if (pm.on) {
    if (pm.anim) {
      const k = Math.min(1, (now - pm.anim.t0) / 900), e = ease(k);
      pm.yaw = pm.anim.y0 + pm.anim.dy * e; pm.pitch = pm.anim.p0 + pm.anim.dp * e; if (k >= 1) pm.anim = null;
    }
    camera.rotation.set(pm.pitch, pm.yaw, 0, 'YXZ'); sizeLabels();
    if (pin.visible && !reduce) { pin.position.y = pin.userData.base + Math.sin(now / 350) * 1.2; pin.rotation.y += dt * 1.2; }
    renderer.render(scene, camera); return;
  }
  if (fly) {
    const k = Math.min(1, (now - fly.start) / fly.ms), e = ease(k);
    camera.position.lerpVectors(fly.p0, fly.p1, e); controls.target.lerpVectors(fly.t0, fly.t1, e);
    if (k >= 1) fly = null;
  }
  controls.target.x = THREE.MathUtils.clamp(controls.target.x, -300, 270);
  controls.target.z = THREE.MathUtils.clamp(controls.target.z, -170, 170);
  controls.target.y = THREE.MathUtils.clamp(controls.target.y, 0, 6);
  controls.update();
  if (camera.position.y < 1.6) camera.position.y = 1.6;
  const near = camera.position.distanceTo(controls.target) < 90;
  letterSprites.forEach((s) => { s.visible = !near; });
  if (!reduce) {
    stepCrowd(now);
    cars.forEach((c) => { c.position.z += c.userData.dir * c.userData.v * dt; if (c.position.z > 790) c.position.z = -790; if (c.position.z < -790) c.position.z = 790; });
    if (pin.visible) { pin.position.y = pin.userData.base + Math.sin(now / 350) * 0.6; pin.rotation.y += dt * 1.2; }
  }
  if (composer) composer.render(); else renderer.render(scene, camera);
});

counts(); paint(); setAdminUI();
if (CONFIG.inicio360 && CONFIG.tours.length) enterPano(0);
loadState().finally(() => { const ld = $('loader'); ld.style.opacity = 0; setTimeout(() => ld.remove(), 500); });
setInterval(() => { if (!demo) loadState(); }, 60000);
