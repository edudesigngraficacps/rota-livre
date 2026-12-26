import * as maplibregl from "/vendor/maplibre-gl.mjs";

// No aplicativo (APK), aponte para o endereço publicado: "https://rota-livre.SEU-USUARIO.workers.dev"
export const SERVIDOR = location.origin;
const PADRAO = { lat: -23.5614, lng: -46.6559 }; // usado só sem permissão de localização

// ---------- tela ----------

/** Cria um elemento. Textos entram sempre como texto, nunca como HTML. */
export function el(tag, props = {}, ...filhos) {
  const [nome, ...classes] = tag.split(".");
  const e = document.createElement(nome);
  if (classes.length) e.className = classes.join(" ");
  for (const [k, v] of Object.entries(props)) {
    if (k.startsWith("on")) e.addEventListener(k.slice(2), v);
    else if (k in e && k !== "list") e[k] = v;
    else e.setAttribute(k, v);
  }
  e.append(...filhos.flat().filter((f) => f != null && f !== false));
  return e;
}

const painel = document.getElementById("painel");
export const mostrar = (...f) => painel.replaceChildren(...f.flat().filter(Boolean));

let relogioAviso;
export function avisar(texto) {
  const a = document.getElementById("aviso");
  a.textContent = texto;
  a.classList.add("ver");
  clearTimeout(relogioAviso);
  relogioAviso = setTimeout(() => a.classList.remove("ver"), 5000);
}

export const reais = (c) => (c / 100).toLocaleString("pt-BR", { style: "currency", currency: "BRL" });
export const km = (n) => (n < 1 ? `${Math.max(10, Math.round(n * 100) * 10)} m` : `${n.toFixed(1).replace(".", ",")} km`);
export const minutos = (n) => `${Math.max(1, Math.round(n))} min`;

export const placaDeRua = (rotulo, lugar) => el("div.placa", {}, el("small", {}, rotulo), lugar.nome);
export const trajeto = (c) => el("div.trajeto", {}, placaDeRua("Partida", c.de), placaDeRua("Destino", c.para));

export function historico(lista, rotulo) {
  if (!lista.length) return null;
  return el("details", {}, el("summary", {}, rotulo),
    el("ul.historico", {}, lista.map((c) => el("li", {},
      el("span", {}, `${new Date(c.criado).toLocaleDateString("pt-BR")}: ${c.para.nome}`), el("b", {}, reais(c.preco))))));
}

// ---------- guardado no navegador ----------

export const memoria = {
  ler(k) { try { return localStorage.getItem(k); } catch { return null; } },
  gravar(k, v) { try { v == null ? localStorage.removeItem(k) : localStorage.setItem(k, v); } catch { /* sem armazenamento */ } },
};

// ---------- conexão ----------

export function conectar(papel, tratar) {
  const praca = new URLSearchParams(location.search).get("praca") || "principal";
  const chave = `rota-livre:${praca}:${papel}`;
  let ws, espera = 500, pulso, caiu = false;

  const enviar = (m) => {
    if (ws?.readyState === 1) ws.send(JSON.stringify(m));
    else if (m.t !== "pos") avisar("Sem conexão. Tentando de novo.");
  };
  const abrir = () => {
    ws = new WebSocket(`${SERVIDOR.replace(/^http/, "ws")}/ws?praca=${encodeURIComponent(praca)}`);
    ws.onopen = () => {
      espera = 500;
      if (caiu) avisar("Conexão restabelecida.");
      caiu = false;
      enviar({ t: "entrar", papel, token: memoria.ler(chave) });
      pulso = setInterval(() => ws.readyState === 1 && ws.send("ping"), 30000);
    };
    ws.onmessage = ({ data }) => {
      if (data === "pong") return;
      const m = JSON.parse(data);
      if (m.t === "token") memoria.gravar(chave, m.token);
      else if (m.t === "erro" || m.t === "aviso") { avisar(m.texto); tratar(m); }
      else if (m.t === "esquecido") { memoria.gravar(chave, null); location.href = "/"; }
      else tratar(m);
    };
    ws.onclose = () => {
      clearInterval(pulso);
      if (!caiu) avisar("Conexão perdida. Tentando de novo.");
      caiu = true;
      setTimeout(abrir, espera);
      espera = Math.min(espera * 2, 15000);
    };
  };
  abrir();
  return enviar;
}

export const apagarDados = (enviar) =>
  el("button.texto", { type: "button", onclick: () => confirm("Apagar seu cadastro e suas corridas?") && enviar({ t: "esquecer" }) }, "Apagar meus dados");

// ---------- endereços ----------

async function api(caminho) {
  const r = await fetch(SERVIDOR + caminho);
  const j = await r.json();
  if (!r.ok) throw new Error(j.erro);
  return j;
}
export const buscarLugar = (q, perto) =>
  api(`/api/buscar?${new URLSearchParams({ q, ...(perto && { lat: perto.lat, lng: perto.lng }) })}`);
export async function nomeDoPonto(p) {
  const achado = await api(`/api/endereco?lat=${p.lat}&lng=${p.lng}`).catch(() => null);
  return { lat: p.lat, lng: p.lng, nome: achado?.nome ?? "Ponto no mapa" };
}

/** Posição atual, ou null quando a pessoa não permite. */
export const ondeEstou = () =>
  new Promise((ok) => {
    if (!navigator.geolocation) return ok(null);
    navigator.geolocation.getCurrentPosition(
      (p) => ok({ lat: p.coords.latitude, lng: p.coords.longitude }),
      () => ok(null),
      { enableHighAccuracy: true, timeout: 8000, maximumAge: 30000 },
    );
  });

// ---------- mapa ----------

export function criarMapa() {
  let mapa;
  try {
    mapa = new maplibregl.Map({
      container: "mapa", style: "https://tiles.openfreemap.org/styles/liberty",
      center: [PADRAO.lng, PADRAO.lat], zoom: 13, attributionControl: { compact: true },
    });
  } catch (e) {
    console.error(e);
    avisar("O mapa não abriu neste navegador. Você ainda pode usar a busca.");
  }
  const marcos = {};
  let linha = null;

  const desenhar = () => {
    const dados = { type: "Feature", properties: {}, geometry: { type: "LineString", coordinates: linha ?? [] } };
    if (mapa?.getSource("rota")) return mapa.getSource("rota").setData(dados);
    if (!mapa?.isStyleLoaded()) return; // o evento "load" ou "idle" chama de novo
    mapa.addSource("rota", { type: "geojson", data: dados });
    const layout = { "line-join": "round", "line-cap": "butt" };
    mapa.addLayer({ id: "rota-via", type: "line", source: "rota", layout, paint: { "line-color": "#12357a", "line-width": 9 } });
    mapa.addLayer({ id: "rota-faixa", type: "line", source: "rota", layout, paint: { "line-color": "#f5b700", "line-width": 2, "line-dasharray": [6, 5] } });
  };
  mapa?.on("load", desenhar);
  mapa?.on("idle", () => { if (!mapa.getSource("rota")) desenhar(); });
  mapa?.addControl(new maplibregl.NavigationControl({ showCompass: false }), "top-right");

  const desenhoCarro = () => {
    const d = el("div.carro");
    d.innerHTML = '<svg viewBox="0 0 34 34" aria-hidden="true"><rect x="8" y="2" width="18" height="30" rx="6" fill="#f5b700" stroke="#22262d" stroke-width="2"/><path d="M11 11h12l-2 5h-8zM12 25h10l1 3H11z" fill="#22262d"/></svg>';
    return d;
  };

  return {
    centro: () => (mapa ? { lat: mapa.getCenter().lat, lng: mapa.getCenter().lng } : { ...PADRAO }),
    ir: (p, zoom = 15) => mapa?.jumpTo({ center: [p.lng, p.lat], zoom }),
    aoTocar: (f) => mapa?.on("click", (e) => f({ lat: e.lngLat.lat, lng: e.lngLat.lng })),
    marcar(nome, p) {
      if (!mapa) return;
      if (!p) { marcos[nome]?.remove(); delete marcos[nome]; return; }
      marcos[nome] ??= new maplibregl.Marker({
        element: nome === "carro" ? desenhoCarro() : el(nome === "para" ? "div.marco.fim" : "div.marco"),
      }).setLngLat([p.lng, p.lat]).addTo(mapa);
      marcos[nome].setLngLat([p.lng, p.lat]);
    },
    rota(coords) { linha = coords; desenhar(); },
    enquadrar(pontos) {
      const v = pontos.filter(Boolean);
      if (!mapa || !v.length) return;
      const b = new maplibregl.LngLatBounds();
      v.forEach((p) => b.extend([p.lng, p.lat]));
      mapa.fitBounds(b, { padding: { top: 40, bottom: 40, left: 40, right: 70 }, maxZoom: 16, duration: 0 });
    },
  };
}
