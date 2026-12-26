import { avisar, chegada, criarMapa, el, etapa, mostrar, SERVIDOR, trajeto } from "/comum.js";

const mapa = criarMapa();
const busca = new URLSearchParams(location.search);
const pedido = `${SERVIDOR}/api/acompanhar?${new URLSearchParams({ c: busca.get("c") ?? "", praca: busca.get("praca") ?? "principal" })}`;
let situacao = null;
const tempo = el("p.tempo");

async function atualizar() {
  // Com a aba escondida não consulta, para poupar o limite gratuito
  if (document.hidden) return setTimeout(atualizar, 5000);
  try {
    const c = await (await fetch(pedido)).json();
    if (!c?.de) {
      mapa.rota(null);
      ["de", "para", "carro"].forEach((n) => mapa.marcar(n, null));
      const texto = !c ? ["Link inválido", "Peça um link novo a quem está viajando."]
        : c.situacao === "procurando" ? ["Procurando um motorista", "Esta página atualiza sozinha."]
        : c.situacao === "concluida" ? ["Viagem encerrada", "O passageiro chegou ao destino."] : ["Corrida cancelada", "Esta viagem não aconteceu."];
      mostrar(el("h2", {}, texto[0]), el("p", {}, texto[1]));
      situacao = c?.situacao;
      return c?.situacao === "procurando" ? setTimeout(atualizar, 5000) : undefined;
    }
    mapa.marcar("de", c.de);
    mapa.marcar("para", c.para);
    mapa.marcar("carro", c.carro);
    tempo.textContent = chegada(c, c.carro);
    mapa.rota((etapa(c) ?? c).linha);
    if (situacao !== c.situacao) {
      situacao = c.situacao;
      mapa.enquadrar([c.de, c.para, c.carro]);
      mostrar(
        el("h2", {}, { aceita: `O motorista vai buscar ${c.passageiro}`, chegou: `O motorista está com ${c.passageiro}`, viagem: `${c.passageiro} está em viagem` }[c.situacao]),
        tempo,
        c.motorista && el("div.lado", {}, el("span", {}, c.motorista.nome, el("br"), el("span.nota", {}, c.motorista.carro)), el("span.chapa", {}, c.motorista.placa)),
        trajeto(c), el("p.nota", {}, "O mapa atualiza a cada 5 segundos."));
    }
  } catch {
    avisar("Sem conexão. Tentando de novo.");
  }
  setTimeout(atualizar, 5000);
}
atualizar();
