import {
  avisar, conectar, contaSalva, criarChat, criarMapa, el, emergencia, estrelas, historico, km, minutos, mostrar, NOMES, notas, ondeEstou, placaDeRua, reais,
  telaEntrada, topo, trajeto,
} from "/comum.js";

const mapa = criarMapa();
let estado = null, online = false, pos = null, ultimoEnvio = 0;
let simular = new URLSearchParams(location.search).has("teste");
let semLocal = false; // a pessoa negou a localização
let vigia = null, relogio = null, caminho = [], fase = "";
const ignoradas = new Set();
let recibo = null;

const enviar = conectar("motorista", (m) => {
  if (m.t === "cadastro") telaEntrada("motorista", enviar);
  if (m.t === "salvo") contaSalva();
  if (m.t === "msg") chat.receber(m);
  if (m.t === "estado") {
    // Depois de uma queda, a conexão nova precisa saber que ainda estamos disponíveis
    if (online && !m.online && m.eu.impedimento && !m.corrida) ficar(false);
    else if (online && !m.online) { enviarPos(true); enviar({ t: "online", sim: true, teste: simular }); }
    const mudou = estado?.corrida?.id !== m.corrida?.id || estado?.corrida?.situacao !== m.corrida?.situacao;
    if (estado && m.ofertas.some((o) => !estado.ofertas.some((a) => a.id === o.id))) navigator.vibrate?.(200);
    if (estado?.corrida && !m.corrida) recibo = m.historico.find((c) => c.id === estado.corrida.id) ?? null;
    else if (recibo) recibo = m.historico.find((c) => c.id === recibo.id) ?? null;
    estado = m;
    chat.definir(m.mensagens);
    if (!m.corrida) chat.fechar();
    if (m.corrida && !online) ficar(true);
    if (mudou) planejar();
    desenhar();
  }
});

const chat = criarChat("motorista", enviar);

function enviarPos(ja = false) {
  if (!pos || !estado || (!ja && Date.now() - ultimoEnvio < 2500)) return;
  ultimoEnvio = Date.now();
  enviar({ t: "pos", ...pos });
}
function mover(p, ja) {
  const primeira = !pos;
  pos = p;
  mapa.marcar("carro", p);
  if (primeira) mapa.ir(p);
  enviarPos(ja);
}

// Pede a localização ao abrir, como na página do passageiro
ondeEstou().then((p) => { if (p && !pos) { mover(p, true); if (estado) desenhar(); } });

async function ficar(sim) {
  online = sim;
  if (sim) semLocal = false;
  clearInterval(relogio);
  if (vigia != null) navigator.geolocation.clearWatch(vigia);
  vigia = null;
  enviarPos(true);
  enviar({ t: "online", sim, teste: simular });
  if (sim && simular) {
    relogio = setInterval(passo, 1000);
    if (!pos) {
      const p = await ondeEstou();
      if (!online) return;
      if (!pos) mover(p ?? mapa.centro(), true);
    }
  } else if (sim) {
    if (!navigator.geolocation) avisar("Este navegador não informa a localização. Use o modo de teste.");
    else vigia = navigator.geolocation.watchPosition(
      (p) => { const primeira = !pos; mover({ lat: p.coords.latitude, lng: p.coords.longitude }); if (primeira && estado) desenhar(); },
      (e) => {
        if (e.code !== 1) return avisar("Ainda sem sinal de localização. Tentando de novo.");
        ficar(false);
        semLocal = true;
        desenhar();
      },
      { enableHighAccuracy: true, maximumAge: 3000 },
    );
  }
}

// ---------- simulação, para testar sem sair do lugar ----------

function planejar() {
  const c = estado.corrida;
  const nova = c ? c.id + c.situacao : "";
  if (nova === fase) return;
  fase = nova;
  caminho = [];
  if (!c) return;
  // No teste, um pedido distante traz o carro para perto do passageiro
  if (simular && pos && c.situacao === "aceita" && Math.hypot(pos.lat - c.de.lat, pos.lng - c.de.lng) > 0.03)
    mover({ lat: c.de.lat + 0.006, lng: c.de.lng + 0.006 }, true);
  mapa.enquadrar([c.situacao === "viagem" ? c.para : c.de, pos]);
  if (!simular || !pos) return;
  if (c.situacao === "aceita") caminho = dividir([[pos.lng, pos.lat], [c.de.lng, c.de.lat]], 12);
  if (c.situacao === "viagem") caminho = dividir(c.linha, 20);
}
/** Pontos igualmente espaçados ao longo da linha. */
function dividir(linha, n) {
  const trechos = [0];
  for (let i = 1; i < linha.length; i++) trechos.push(trechos[i - 1] + Math.hypot(linha[i][0] - linha[i - 1][0], linha[i][1] - linha[i - 1][1]));
  const total = trechos.at(-1) || 1;
  return Array.from({ length: n }, (_, k) => {
    const alvo = (total * (k + 1)) / n;
    let i = trechos.findIndex((t) => t >= alvo - 1e-12);
    if (i < 1) i = linha.length - 1;
    const f = (alvo - trechos[i - 1]) / (trechos[i] - trechos[i - 1] || 1);
    return { lng: linha[i - 1][0] + (linha[i][0] - linha[i - 1][0]) * f, lat: linha[i - 1][1] + (linha[i][1] - linha[i - 1][1]) * f };
  });
}
function passo() {
  if (caminho.length) mover(caminho.shift(), true);
}
mapa.aoTocar((p) => {
  if (simular && online && !estado?.corrida) mover(p, true);
});

// ---------- telas ----------

function desenhar() {
  const c = estado.corrida;
  mapa.rota(c?.linha ?? null);
  mapa.marcar("de", c?.de);
  mapa.marcar("para", c?.para);
  if (c) return corrida(c);
  if (recibo) return mostrarRecibo();

  const teste = el("label.linha", {}, el("input", {
    type: "checkbox", checked: simular,
    onchange: (e) => { simular = e.target.checked; if (online) ficar(true); desenhar(); },
  }), "Modo de teste: simular minha localização");

  if (!online)
    return mostrar(
      topo(`Olá, ${estado.eu.nome}`, estado.eu, "motorista", enviar),
      estado.eu.impedimento && el("p.alerta", {}, estado.eu.impedimento),
      ganhos(),
      semLocal && el("p", {}, "O Chrome bloqueou sua localização. Toque no ícone ao lado do endereço do site, permita a localização e tente de novo. Para só testar, marque o modo de teste."),
      el("button", { type: "button", disabled: !!estado.eu.impedimento, onclick: () => ficar(true) }, "Ficar disponível"),
      teste, historico(estado.historico, "Suas últimas corridas"),
    );

  const ofertas = estado.ofertas.filter((o) => !ignoradas.has(o.id));
  mostrar(
    el("h2", {}, ofertas.length ? simular ? "Pedidos de corrida" : "Corridas perto de você" : "Esperando corridas"),
    !ofertas.length && el("div.faixa"),
    !ofertas.length && el("p.nota", {}, !pos
      ? "Esperando sua localização. Se o Chrome perguntar, toque em Permitir."
      : simular ? "Carro simulado: recebe pedidos de qualquer distância." : "Deixe esta página aberta e a tela ligada."),
    !ofertas.length && estado.longe > 0 && el("p", {}, estado.longe === 1 ? "Há 1 pedido a mais de 15 km de você." : `Há ${estado.longe} pedidos a mais de 15 km de você.`),
    ofertas.map((o) => el("article.oferta", {},
      el("div.lado", {}, el("span.preco", {}, reais(o.preco)), el("span", {}, `${km(o.km)}, ${minutos(o.min)}`, el("small", {}, `${NOMES[o.categoria]}, ${o.pagamento === "pix" ? "Pix" : "dinheiro"}`))),
      trajeto(o),
      el("p.nota", {}, `${o.passageiro.nome} está a ${km(o.ate)} de você, em linha reta. ${estrelas(o.passageiro.media)}.`),
      el("div.escolha", {},
        el("button.claro", { type: "button", style: "box-shadow:none;background:var(--calcada)", onclick: () => { ignoradas.add(o.id); desenhar(); } }, "Ignorar"),
        el("button", { type: "button", style: "box-shadow:none;background:var(--faixa)", onclick: () => enviar({ t: "aceitar", id: o.id }) }, "Aceitar")))),
    teste,
    el("button.claro", { type: "button", onclick: () => ficar(false) }, "Parar de receber corridas"),
  );
}

function ganhos() {
  const g = estado.ganhos;
  const linha = (rotulo, x) => el("li", {}, el("span", {}, `${rotulo} (${x.n} ${x.n === 1 ? "corrida" : "corridas"})`), el("b", {}, reais(x.total)));
  return el("section.ganhos", {}, el("div.lado", {}, el("span", {}, "Ganhos de hoje"), el("span", {}, estrelas(g.media))),
    el("span.preco", {}, reais(g.hoje.total)),
    el("ul.historico", {}, linha("7 dias", g.semana), linha("30 dias", g.mes)));
}

function mostrarRecibo() {
  const c = recibo;
  mostrar(
    el("h2", {}, "Viagem encerrada"),
    el("span.preco", {}, reais(c.preco)),
    el("p", {}, c.pagamento === "pix" ? `Confira se o Pix de ${c.passageiro.nome} chegou.` : `Receba em dinheiro de ${c.passageiro.nome}.`),
    c.nota ? el("p", {}, `Você deu nota ${c.nota}.`) : notas(c.id, `Que nota você dá para ${c.passageiro.nome}?`, enviar),
    el("button", { type: "button", onclick: () => { recibo = null; desenhar(); } }, "Continuar"),
  );
}

function corrida(c) {
  const apoio = el("div.escolha.acoes", {}, chat.botao, el("button.claro", { type: "button", onclick: () => emergencia(c) }, "Emergência"));
  const destino = c.situacao === "viagem" ? c.para : c.de;
  const navegar = el("a.botao.claro", { href: `https://www.google.com/maps/dir/?api=1&destination=${destino.lat},${destino.lng}&travelmode=driving`, target: "_blank", rel: "noopener" }, "Abrir no Google Maps");
  const cancelar = el("button.perigo", { type: "button", onclick: () => confirm("Cancelar? A corrida volta para a fila.") && enviar({ t: "cancelar" }) }, "Cancelar corrida");
  const valor = el("div.lado", {}, el("span", {}, c.pagamento === "pix" ? "Receber em Pix" : "Receber em dinheiro"), el("b", {}, reais(c.preco)));

  if (c.situacao === "aceita")
    return mostrar(el("h2", {}, `Busque ${c.passageiro.nome}`), placaDeRua("Partida", c.de), valor,
      el("button", { type: "button", onclick: () => enviar({ t: "cheguei" }) }, "Cheguei ao local"), apoio, navegar, cancelar);
  if (c.situacao === "chegou") {
    const codigo = el("input", { required: true, inputMode: "numeric", maxLength: 4, pattern: "[0-9]{4}", autocomplete: "off" });
    return mostrar(el("h2", {}, `Peça o código a ${c.passageiro.nome}`),
      el("form", { onsubmit: (e) => { e.preventDefault(); enviar({ t: "iniciar", codigo: codigo.value }); } },
        el("label", {}, "Código de 4 números", codigo), el("button", {}, "Iniciar viagem")),
      placaDeRua("Destino", c.para), valor, apoio, cancelar);
  }
  mostrar(el("h2", {}, `Em viagem com ${c.passageiro.nome}`), placaDeRua("Destino", c.para), valor,
    el("button", { type: "button", onclick: () => confirm("Encerrar a viagem?") && enviar({ t: "encerrar" }) }, "Encerrar viagem"), apoio, navegar);
}
