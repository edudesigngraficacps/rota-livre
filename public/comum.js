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
  // Camada superior: aparece também sobre as janelas abertas
  if (a.showPopover) { a.popover = "manual"; a.hidePopover(); a.showPopover(); }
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
    if (m.t === "sair") m.token = memoria.ler(chave);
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
      else if (m.t === "esquecido") { memoria.gravar(chave, null); location.href = papel === "admin" ? "/admin" : "/"; }
      else { if (m.t === "estado") document.body.classList.remove("entrada"); tratar(m); }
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

// ---------- distância e chegada ----------

export function distancia(a, b) {
  const x = (b.lng - a.lng) * Math.cos((a.lat * Math.PI) / 180), y = b.lat - a.lat;
  return Math.hypot(x, y) * 111.2;
}
/** Minutos que faltam, pela parte da linha que o carro ainda não percorreu. */
export function falta(rota, pos) {
  if (!rota?.linha?.length || !pos) return null;
  const pontos = rota.linha.map(([lng, lat]) => ({ lng, lat }));
  let total = 0, melhor = Infinity, feito = 0;
  for (let i = 1; i < pontos.length; i++) {
    const a = pontos[i - 1], b = pontos[i], d = distancia(a, b);
    const k = Math.cos((a.lat * Math.PI) / 180), dx = (b.lng - a.lng) * k, dy = b.lat - a.lat;
    const t = Math.max(0, Math.min(1, (((pos.lng - a.lng) * k * dx + (pos.lat - a.lat) * dy) / (dx * dx + dy * dy || 1))));
    const longe = distancia(pos, { lng: a.lng + (b.lng - a.lng) * t, lat: a.lat + (b.lat - a.lat) * t });
    if (longe < melhor) { melhor = longe; feito = total + d * t; }
    total += d;
  }
  return total ? rota.min * (1 - feito / total) : 0;
}
/** Linha e tempo da etapa atual: até o passageiro ou até o destino. */
export const etapa = (c) => (c.situacao === "aceita" ? c.busca : c);
export function chegada(c, pos) {
  const m = c.situacao === "chegou" ? null : falta(etapa(c), pos);
  return m == null ? "" : m < 0.7 ? "Chegando" : `Cerca de ${minutos(m)}`;
}

// ---------- conta ----------

export const NOMES = { economico: "Econômico", conforto: "Conforto", moto: "Moto" };
export const estrelas = (n) => (n ? `Nota ${n.toFixed(1).replace(".", ",")}` : "Ainda sem avaliações");

const campo = (rotulo, props) => { const i = el("input", props); return { i, rotulo: el("label", {}, rotulo, i) }; };
const seletor = (valor) => {
  const s = el("select", {}, Object.entries(NOMES).map(([v, n]) => el("option", { value: v }, n)));
  s.value = valor ?? "economico";
  return s;
};
const camposDoCarro = (eu = {}) => ({
  carro: campo("Veículo e cor", { required: true, maxLength: 40, placeholder: "Onix prata", value: eu.carro ?? "" }),
  placa: campo("Placa", { required: true, maxLength: 8, placeholder: "ABC1D23", autocapitalize: "characters", value: eu.placa ?? "" }),
  pix: campo("Chave Pix", { maxLength: 80, placeholder: "Opcional", value: eu.pix ?? "" }),
});
const valores = (c) => Object.fromEntries(Object.entries(c).map(([k, x]) => [k, x.i.value]));

/** Entrar ou criar conta, com celular e senha. */
export function telaEntrada(papel, enviar, extra = {}, criando = false) {
  const recuperando = criando === "recuperar";
  const comuns = {
    telefone: campo("Celular com DDD", { required: true, type: "tel", autocomplete: "tel-national", placeholder: "11 91234-5678" }),
    senha: campo(recuperando ? "Senha nova" : "Senha", { required: true, type: "password", minLength: criando ? 8 : 1, autocomplete: criando ? "new-password" : "current-password" }),
  };
  const nome = campo("Nome", { required: true, maxLength: 40, autocomplete: "given-name" });
  const codigo = campo("Código de ativação", { required: true, autocomplete: "off" });
  const carro = papel === "motorista" ? camposDoCarro() : {};
  const categoria = seletor();
  const campos = recuperando ? { ...comuns, codigo } : criando ? { nome, ...comuns, ...carro, ...(papel === "admin" && { codigo }) } : comuns;
  document.body.classList.add("entrada");
  const trocar = (c) => telaEntrada(papel, enviar, extra, c);
  const titulo = { passageiro: "Peça sua corrida", motorista: "Dirija com a Rota Livre", admin: recuperando ? "Recuperar o painel" : "Painel do administrador" }[papel];
  mostrar(
    el("h2", {}, titulo),
    (papel !== "admin" || extra.semAdmin) && el("div.escolha", {},
      el("button", { type: "button", "aria-pressed": String(!criando), onclick: () => trocar(false) }, "Entrar"),
      el("button", { type: "button", "aria-pressed": String(criando), onclick: () => trocar(true) }, "Criar conta")),
    el("form", { onsubmit: (e) => { e.preventDefault(); enviar({ t: recuperando ? "recuperar" : criando ? "criar" : "login", papel, categoria: categoria.value, ...valores(campos) }); } },
      Object.values(campos).map((c) => c.rotulo),
      criando && papel === "motorista" && el("label", {}, "Categoria", categoria),
      criando && el("p.nota", {}, papel === "motorista"
        ? "A senha precisa de 8 caracteres. O passageiro vê seu nome, veículo e placa quando você aceita a corrida."
        : "A senha precisa de 8 caracteres."),
      el("button", {}, recuperando ? "Salvar e entrar" : criando ? "Criar conta" : "Entrar")),
    papel === "admin" && !extra.semAdmin && el("button.texto", { type: "button", onclick: () => trocar(recuperando ? false : "recuperar") }, recuperando ? "Voltar" : "Esqueci a senha"),
    !criando && papel !== "admin" && el("p.nota", {}, "Esqueceu a senha? Peça uma nova ao administrador."),
  );
}

/** Janela sobre a tela. Fecha com Esc ou pelo botão. */
export function janela(titulo, ...conteudo) {
  const d = el("dialog", { onclose: () => d.remove() },
    el("div.lado", {}, el("h2", {}, titulo), el("button.fechar", { type: "button", "aria-label": "Fechar", onclick: () => d.close() }, "×")),
    ...conteudo.flat().filter(Boolean));
  document.body.append(d);
  d.showModal();
  return d;
}

let conta = null;
export function abrirConta(eu, papel, enviar) {
  const campos = { nome: campo("Nome", { required: true, maxLength: 40, value: eu.nome }), ...(papel === "motorista" && camposDoCarro(eu)) };
  const categoria = seletor(eu.categoria);
  const senha = eu.temSenha
    ? { senhaAtual: campo("Senha atual", { required: true, type: "password", autocomplete: "current-password" }) }
    : { telefone: campo("Celular com DDD", { required: true, type: "tel" }) };
  senha.senha = campo("Senha nova", { required: true, type: "password", minLength: 8, autocomplete: "new-password" });
  conta = janela("Sua conta",
    eu.telefone && el("p.nota", {}, `Celular ${eu.telefone}`),
    el("form", { onsubmit: (e) => { e.preventDefault(); enviar({ t: "perfil", ...valores(campos), ...(papel === "motorista" && { categoria: categoria.value }) }); } },
      Object.values(campos).map((c) => c.rotulo),
      papel === "motorista" && el("label", {}, "Categoria", categoria),
      papel === "motorista" && el("p.nota", {}, "Trocar veículo, placa ou categoria pode exigir nova aprovação."),
      el("button", {}, "Salvar")),
    el("details", { open: !eu.temSenha }, el("summary", {}, eu.temSenha ? "Trocar a senha" : "Crie uma senha para não perder sua conta"),
      el("form", { onsubmit: (e) => { e.preventDefault(); enviar({ t: "perfil", ...valores(senha) }); } },
        Object.values(senha).map((c) => c.rotulo), el("button.claro", {}, "Salvar senha"))),
    el("button.claro", { type: "button", onclick: () => enviar({ t: "sair" }) }, "Sair"),
    papel !== "admin" && el("button.perigo", { type: "button", onclick: () => confirm("Apagar seu cadastro e suas corridas? Não dá para desfazer.") && enviar({ t: "esquecer" }) }, "Apagar minha conta"));
}
export function contaSalva() {
  conta?.close();
  avisar("Alterações salvas.");
}

export const topo = (titulo, eu, papel, enviar) =>
  el("div.lado", {}, el("h2", {}, titulo), el("button.conta", { type: "button", onclick: () => abrirConta(eu, papel, enviar) }, "Conta"));

export const notas = (id, pergunta, enviar) =>
  el("div.grupo", {}, el("p", {}, pergunta),
    el("div.notas", {}, [1, 2, 3, 4, 5].map((n) => el("button", { type: "button", "aria-label": `Nota ${n}`, onclick: () => enviar({ t: "avaliar", id, nota: n }) }, n))));

// ---------- conversa ----------

const RAPIDAS = {
  passageiro: ["Já estou no local", "Me espere 2 minutos, por favor", "Onde você está?"],
  motorista: ["Estou chegando", "Cheguei, estou no local", "Estou no trânsito, já chego"],
};
export function criarChat(eu, enviar) {
  let lista = [], lidas = 0, aberta = null;
  const corpo = el("div.conversa");
  const botao = el("button.claro", { type: "button", onclick: abrir });
  function pintar() {
    corpo.replaceChildren(...(lista.length ? lista.map((m) => el(m.autor === eu ? "p.minha" : "p", {}, m.texto)) : [el("p.nota", {}, "Nenhuma mensagem ainda.")]));
    corpo.scrollTop = corpo.scrollHeight;
    if (aberta?.open) lidas = lista.length;
    const novas = lista.slice(lidas).filter((m) => m.autor !== eu).length;
    botao.textContent = novas ? `Mensagens (${novas} ${novas === 1 ? "nova" : "novas"})` : "Mensagens";
    botao.classList.toggle("novo", novas > 0);
  }
  function abrir() {
    const texto = el("input", { maxLength: 300, required: true, "aria-label": "Mensagem", placeholder: "Escreva uma mensagem", autocomplete: "off" });
    aberta = janela("Mensagens", corpo,
      el("div.rapidas", {}, RAPIDAS[eu].map((t) => el("button.claro", { type: "button", onclick: () => enviar({ t: "msg", texto: t }) }, t))),
      el("form.linha", { onsubmit: (e) => { e.preventDefault(); enviar({ t: "msg", texto: texto.value }); texto.value = ""; } }, texto, el("button", {}, "Enviar")));
    pintar();
  }
  pintar();
  return {
    botao,
    receber(m) { lista.push(m); if (m.autor !== eu && !aberta?.open) { avisar(`Nova mensagem: ${m.texto}`); navigator.vibrate?.(100); } pintar(); },
    definir(l) { if (l.length < lidas) lidas = 0; lista = l; if (!l.length) lidas = 0; pintar(); },
    fechar() { aberta?.close(); },
  };
}

// ---------- segurança ----------

export async function compartilhar(c) {
  const praca = new URLSearchParams(location.search).get("praca");
  const url = `${SERVIDOR}/acompanhar?${new URLSearchParams({ c: c.acompanhar, ...(praca && { praca }) })}`;
  try {
    if (navigator.share) return await navigator.share({ title: "Acompanhe minha viagem", url });
    await navigator.clipboard.writeText(url);
    avisar("Link copiado. Quem abrir vê a viagem até ela terminar.");
  } catch (e) {
    if (e.name !== "AbortError") janela("Link da viagem", el("p.pix", {}, url));
  }
}
export const emergencia = (c) =>
  janela("Emergência",
    el("p", {}, "A ligação sai do seu aparelho. O aplicativo não avisa a polícia por você."),
    el("a.botao.socorro", { href: "tel:190" }, "Ligar para a polícia (190)"),
    el("a.botao.claro", { href: "tel:192" }, "Ligar para o SAMU (192)"),
    c.acompanhar && el("button.claro", { type: "button", onclick: () => compartilhar(c) }, "Enviar minha localização a alguém"));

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
