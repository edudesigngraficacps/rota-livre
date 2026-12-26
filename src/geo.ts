export interface Env {
  ASSETS: Fetcher;
  PRACA: DurableObjectNamespace<import("./praca").Praca>;
  BUSCA_URL: string;
  ROTAS_URL: string;
  TARIFA_BASE: string;
  TARIFA_KM: string;
  TARIFA_MIN: string;
  TARIFA_MINIMA: string;
  /** Segredo de uso único para criar o administrador. */
  ADMIN_CODIGO?: string;
}

export interface Ponto {
  lat: number;
  lng: number;
}
export interface Lugar extends Ponto {
  nome: string;
}
export interface Trajeto {
  km: number;
  min: number;
  linha: [number, number][]; // [lng, lat]
  estimado: boolean;
}

const cabecalhos = { "User-Agent": "RotaLivre/0.1 (projeto aberto)" };

export function lerPonto(v: any): Ponto | null {
  const lat = Number(v?.lat);
  const lng = Number(v?.lng);
  if (v?.lat == null || v?.lng == null) return null;
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) return null;
  if (Math.abs(lat) > 85 || Math.abs(lng) > 180) return null;
  return { lat, lng };
}

export function distanciaKm(a: Ponto, b: Ponto): number {
  const r = Math.PI / 180;
  const h =
    Math.sin(((b.lat - a.lat) * r) / 2) ** 2 +
    Math.cos(a.lat * r) * Math.cos(b.lat * r) * Math.sin(((b.lng - a.lng) * r) / 2) ** 2;
  return 12742 * Math.asin(Math.sqrt(h));
}

export async function calcularTrajeto(env: Env, a: Ponto, b: Ponto): Promise<Trajeto> {
  const p = (x: Ponto) => `${x.lng.toFixed(5)},${x.lat.toFixed(5)}`;
  try {
    const r = await fetch(
      `${env.ROTAS_URL}/route/v1/driving/${p(a)};${p(b)}?overview=simplified&geometries=geojson`,
      { headers: cabecalhos, signal: AbortSignal.timeout(6000), cf: { cacheTtl: 3600, cacheEverything: true } },
    );
    const rota = ((await r.json()) as any)?.routes?.[0];
    if (rota)
      return {
        km: rota.distance / 1000,
        min: rota.duration / 60,
        linha: rota.geometry.coordinates,
        estimado: false,
      };
  } catch (e) {
    console.error("rota", e);
  }
  // Sem o serviço de rotas, estima pela linha reta para a corrida não travar.
  const km = distanciaKm(a, b) * 1.35;
  return { km, min: (km / 25) * 60, linha: [[a.lng, a.lat], [b.lng, b.lat]], estimado: true };
}

export const CATEGORIAS = { economico: 1, conforto: 1.35, moto: 0.65 } as const;
export type Categoria = keyof typeof CATEGORIAS;
export const lerCategoria = (v: unknown): Categoria => (v === "conforto" || v === "moto" ? v : "economico");

/** Valores em centavos. */
export interface Tarifa {
  base: number;
  km: number;
  min: number;
  minima: number;
}

export function calcularPrecos(t: Tarifa, r: Trajeto): Record<Categoria, number> {
  const total = Math.max(t.minima, t.base + t.km * r.km + t.min * r.min);
  const preco = (c: Categoria) => Math.round((total * CATEGORIAS[c]) / 10) * 10;
  return { economico: preco("economico"), conforto: preco("conforto"), moto: preco("moto") };
}

function paraLugar(f: any): Lugar & { detalhe: string } {
  const p = f.properties ?? {};
  const rua = [p.street, p.housenumber].filter(Boolean).join(", ");
  const nome = p.name || rua || p.city || "Local no mapa";
  const detalhe = [...new Set([rua, p.district, p.city, p.state])].filter((x) => x && x !== nome).join(", ");
  return { nome, detalhe, lat: f.geometry.coordinates[1], lng: f.geometry.coordinates[0] };
}

async function photon(env: Env, caminho: string) {
  const r = await fetch(env.BUSCA_URL + caminho, {
    headers: cabecalhos,
    signal: AbortSignal.timeout(6000),
    cf: { cacheTtl: 86400, cacheEverything: true },
  });
  if (!r.ok) throw new Error(`busca ${r.status}`);
  return (((await r.json()) as any).features ?? []).map(paraLugar);
}

export function buscar(env: Env, q: string, perto: Ponto | null) {
  const s = new URLSearchParams({ q, limit: "6", bbox: "-74,-34,-34.7,5.3" });
  if (perto) {
    // Arredondado: melhora o cache e não envia a posição exata a terceiros
    s.set("lat", perto.lat.toFixed(1));
    s.set("lon", perto.lng.toFixed(1));
  }
  return photon(env, `/api/?${s}`);
}

export async function enderecoDe(env: Env, p: Ponto) {
  return (await photon(env, `/reverse?lat=${p.lat.toFixed(5)}&lon=${p.lng.toFixed(5)}`))[0] ?? null;
}
