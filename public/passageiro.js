import {
  avisar, chegada, etapa, buscarLugar, compartilhar, conectar, contaSalva, criarChat, criarMapa, el, emergencia, estrelas, historico, km, minutos, mostrar, NOMES, nomeDoPonto, notas,
  ondeEstou, placaDeRua, reais, telaEntrada, topo, trajeto,
} from "/comum.js";

const mapa = criarMapa();
let estado = null;
let de = null, para = null, cotacao = null, pedido = 0;
let campo = "para"; // qual endereço o toque no mapa define
let pagamento = "pix", categoria = "economico";
let ultima = null; // corrida que estava em andamento, para mostrar o recibo
let recibo = null;

const enviar = conectar("passageiro", (m) => {
  if (m.t === "cadastro") telaEntrada("passageiro", enviar);
  if (m.t === "salvo") contaSalva();
  if (m.t === "msg") chat.receber(m);
  if (m.t === "erro" && cotacao === "calculando") { cotacao = null; para = null; desenhar(); }
  if (m.t === "cotacao" && m.pedido === pedido) { cotacao = m; desenhar(); }
  if (m.t === "carro" && estado?.corrida) { estado.corrida.carro = m; mapa.marcar("carro", m); tempo.textContent = chegada(estado.corrida, m); }
  if (m.t === "estado") {
    const antes = ultima;
    estado = m;
    ultima = m.corrida;
    chat.definir(m.mensagens);
    if (!m.corrida) chat.fechar();
    if (antes && !m.corrida) {
      recibo = m.historico.find((c) => c.id === antes.id) ?? null;
      para = cotacao = null;
    } else if (recibo) recibo = m.historico.find((c) => c.id === recibo.id) ?? null;
    if (!antes || antes.situacao !== m.corrida?.situacao || !m.corrida || !!antes.busca !== !!m.corrida.busca || m.corrida.situacao === "procurando") desenhar();
    if (m.corrida && antes?.situacao !== m.corrida.situacao) enquadrarCorrida(m.corrida);
  }
});

const tempo = el("p.tempo");
const chat = criarChat("passageiro", enviar);

ondeEstou().then(async (p) => {
  if (!p) return avisar("Sem acesso à sua localização. Busque ou toque no mapa para definir a partida.");
  mapa.ir(p);
  if (!de) { de = await nomeDoPonto(p); desenhar(); }
});

mapa.aoTocar(async (p) => {
  if (!estado || estado.corrida || recibo) return;
  definir(campo, await nomeDoPonto(p));
});

function definir(qual, lugar) {
  if (qual === "de") de = lugar;
  else para = lugar;
  campo = de ? "para" : "de";
  cotacao = null;
  if (de && para) {
    cotacao = "calculando";
    enviar({ t: "cotar", pedido: ++pedido, de, para });
  }
  desenhar();
}

function enquadrarCorrida(c) {
  mapa.enquadrar([c.de, c.situacao === "aceita" && c.carro ? c.carro : c.para]);
}

/** Casa, trabalho e destinos recentes: um toque define o destino. */
function atalhos() {
  const { casa, trabalho } = estado.eu.favoritos;
  const vistos = new Set([casa?.nome, trabalho?.nome]);
  const recentes = estado.historico.map((c) => c.para).filter((p) => !vistos.has(p.nome) && vistos.add(p.nome)).slice(0, 3);
  const itens = [casa && ["Casa", casa], trabalho && ["Trabalho", trabalho], ...recentes.map((p) => [p.nome, p])].filter(Boolean);
  if (!itens.length) return null;
  return el("ul.lista", {}, itens.map(([rotulo, p]) => el("li", {},
    el("button", { type: "button", onclick: () => definir("para", p) }, rotulo, rotulo !== p.nome && el("small", {}, p.nome)))));
}
function salvarDestino(lugar) {
  const f = estado.eu.favoritos;
  const b = (tipo, rotulo) => el("button.claro", {
    type: "button", disabled: f[tipo]?.nome === lugar.nome,
    onclick: () => { enviar({ t: "favorito", tipo, lugar }); avisar(`Salvo como ${rotulo}.`); },
  }, rotulo);
  return el("details", {}, el("summary", {}, "Salvar este destino"), el("div.escolha.acoes", {}, b("casa", "Casa"), b("trabalho", "Trabalho")));
}

function campoDeBusca(qual, rotulo, valor) {
  const lista = el("ul.lista");
  let relogio, vez = 0;
  const entrada = el("input", {
    placeholder: valor?.nome ?? "Rua, bairro ou lugar", autocomplete: "off", type: "search",
    onfocus: () => { campo = qual; },
    oninput: () => {
      clearTimeout(relogio);
      const q = entrada.value.trim();
      const minha = ++vez;
      if (q.length < 3) return lista.replaceChildren();
      relogio = setTimeout(async () => {
        try {
          const achados = await buscarLugar(q, de ?? mapa.centro());
          if (minha !== vez) return;
          lista.replaceChildren(...(achados.length
            ? achados.map((l) => el("li", {}, el("button", { type: "button", onclick: () => definir(qual, l) }, l.nome, el("small", {}, l.detalhe))))
            : [el("li.nota", {}, "Nada encontrado. Tente outro nome ou toque no mapa.")]));
        } catch (e) { avisar(e.message); }
      }, 600);
    },
  });
  return el("div", {}, el("label", {}, rotulo, entrada), lista);
}

function desenhar() {
  if (!estado) return;
  const c = estado.corrida;
  const visivel = c ?? (cotacao && cotacao !== "calculando" ? cotacao : null);
  mapa.rota((c ? etapa(c) ?? c : visivel)?.linha ?? null);
  mapa.marcar("de", c?.de ?? (recibo ? null : de));
  mapa.marcar("para", c?.para ?? (recibo ? null : para));
  mapa.marcar("carro", c?.carro ?? null);
  if (c) return corrida(c);
  if (recibo) return mostrarRecibo();
  if (visivel) return confirmar(visivel);

  mostrar(
    topo(`Para onde, ${estado.eu.nome}?`, estado.eu, "passageiro", enviar),
    estado.eu.impedimento && el("p.alerta", {}, estado.eu.impedimento),
    campoDeBusca("de", "Partida", de),
    campoDeBusca("para", "Destino", para),
    atalhos(),
    cotacao === "calculando" ? el("p.nota", {}, "Calculando o preço...") : el("p.nota", {}, "Você também pode tocar no mapa."),
    historico(estado.historico, "Suas últimas corridas"),
  );
}

function confirmar(c) {
  mapa.enquadrar([c.de, c.para]);
  const opcao = (id, nome) => el("button", { type: "button", "aria-pressed": String(pagamento === id), onclick: () => { pagamento = id; confirmar(c); } }, nome);
  mostrar(
    el("div.lado", {}, el("h2", {}, "Escolha como ir"), el("span", {}, `${km(c.km)}, ${minutos(c.min)}`)),
    el("div.categorias", {}, Object.entries(c.precos).map(([id, preco]) =>
      el("button", { type: "button", "aria-pressed": String(categoria === id), onclick: () => { categoria = id; confirmar(c); } }, el("span", {}, NOMES[id]), el("b", {}, reais(preco))))),
    trajeto(c),
    c.estimado && el("p.nota", {}, "O serviço de rotas não respondeu. Distância e preço são estimados."),
    el("div.escolha", {}, opcao("pix", "Pix"), opcao("dinheiro", "Dinheiro")),
    el("button", { type: "button", onclick: (e) => { e.target.disabled = true; enviar({ t: "pedir", pagamento, categoria }); setTimeout(() => (e.target.disabled = false), 3000); } }, `Pedir ${NOMES[categoria]}`),
    salvarDestino(c.para),
    el("button.texto", { type: "button", onclick: () => { para = cotacao = null; campo = "para"; desenhar(); } }, "Mudar o destino"),
  );
}

function corrida(c) {
  tempo.textContent = c.motorista ? chegada(c, c.carro) : "";
  const m = c.motorista;
  const cancelar = el("button.perigo", { type: "button", onclick: () => confirm("Cancelar esta corrida?") && enviar({ t: "cancelar" }) }, "Cancelar corrida");
  const titulo = {
    procurando: "Procurando um motorista", aceita: `${m?.nome} está a caminho`,
    chegou: `${m?.nome} chegou`, viagem: "Em viagem",
  }[c.situacao];
  mostrar(
    el("h2", {}, titulo),
    m && tempo,
    c.situacao === "procurando" && el("div.faixa"),
    c.situacao === "procurando" && el("p", {}, !estado.motoristas
      ? "Nenhum motorista disponível a até 15 km agora. Seu pedido espera por 10 minutos."
      : estado.motoristas === 1 ? "1 motorista recebeu seu pedido." : `${estado.motoristas} motoristas receberam seu pedido.`),
    m && el("div.lado", {},
      el("span", {}, m.carro, el("br"), el("span.nota", {}, estrelas(m.media))),
      el("span.chapa", {}, m.placa)),
    ["aceita", "chegou"].includes(c.situacao) && el("div", {}, el("p", {}, "Diga este código ao entrar no carro"), el("p.codigo", {}, c.codigo)),
    m && el("div.escolha.acoes", {}, chat.botao,
      c.acompanhar && el("button.claro", { type: "button", onclick: () => compartilhar(c) }, "Compartilhar")),
    c.situacao === "viagem" ? placaDeRua("Destino", c.para) : trajeto(c),
    el("div.lado", {}, el("span", {}, `${NOMES[c.categoria]}, ${c.pagamento === "pix" ? "Pix" : "dinheiro"}`), el("b", {}, reais(c.preco))),
    m && el("button.perigo", { type: "button", onclick: () => emergencia(c) }, "Emergência"),
    c.situacao !== "viagem" && cancelar,
  );
}

function mostrarRecibo() {
  const c = recibo, m = c.motorista;
  mostrar(
    el("h2", {}, "Você chegou"),
    el("span.preco", {}, reais(c.preco)),
    c.pagamento === "pix"
      ? m?.pix
        ? el("div.grupo", {}, el("p", {}, `Pague em Pix para ${m.nome}:`), el("p.pix", {}, m.pix),
            el("button.claro", { type: "button", onclick: async () => { try { await navigator.clipboard.writeText(m.pix); avisar("Chave Pix copiada."); } catch { avisar("Não foi possível copiar. Selecione a chave acima."); } } }, "Copiar chave Pix"))
        : el("p", {}, "Peça a chave Pix ao motorista.")
      : el("p", {}, "Pague em dinheiro ao motorista."),
    c.nota
      ? el("p", {}, `Você deu nota ${c.nota}.`)
      : notas(c.id, "Que nota você dá para a viagem?", enviar),
    el("button", { type: "button", onclick: () => { recibo = null; desenhar(); } }, "Pedir outra corrida"),
  );
}
