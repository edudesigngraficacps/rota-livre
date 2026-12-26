import { conectar, contaSalva, el, estrelas, janela, mostrar, NOMES, reais, telaEntrada, topo } from "/comum.js";

let estado = null, aba = "motoristas", editando = false;
const SITUACAO = { procurando: "Procurando", aceita: "A caminho", chegou: "No local", viagem: "Em viagem", concluida: "Concluída", cancelada: "Cancelada" };

const enviar = conectar("admin", (m) => {
  if (m.t === "cadastro") telaEntrada("admin", enviar, { semAdmin: m.semAdmin }, m.semAdmin);
  if (m.t === "salvo") { editando = false; contaSalva(); desenhar(); }
  if (m.t === "novaSenha") janela("Senha nova", el("p", {}, `Passe esta senha para ${m.nome}. Ela não aparece de novo.`), el("p.codigo", {}, m.senha));
  if (m.t === "estado") { estado = m; if (!editando) desenhar(); }
});

const botao = (texto, m, pergunta, classe = "claro") =>
  el(`button.${classe}`, { type: "button", onclick: () => (!pergunta || confirm(pergunta)) && enviar(m) }, texto);

function pessoa(p, papel) {
  const motorista = papel === "motorista";
  const pendente = motorista && !p.aprovado;
  return el("article.ficha", {},
    el("div", {}, el("b", {}, p.nome), motorista && ` (${p.carro}, ${p.placa}, ${NOMES[p.categoria]})`,
      el("br"), el("span.nota", {}, `${p.telefone ?? "Sem celular"}. ${p.corridas} ${p.corridas === 1 ? "corrida" : "corridas"}. ${estrelas(p.media)}.`)),
    el("div.etiquetas", {}, p.online && el("span.etiqueta.verde", {}, "Disponível"), pendente && el("span.etiqueta.amarela", {}, "Aguardando aprovação"), !!p.bloqueado && el("span.etiqueta.vermelha", {}, "Bloqueado")),
    el("div.botoes", {},
      pendente ? botao("Aprovar", { t: "aprovar", id: p.id, sim: true }, null, "principal")
        : motorista && botao("Retirar aprovação", { t: "aprovar", id: p.id, sim: false }, `Retirar a aprovação de ${p.nome}?`),
      p.bloqueado ? botao("Desbloquear", { t: "bloquear", id: p.id, sim: false }) : botao("Bloquear", { t: "bloquear", id: p.id, sim: true }, `Bloquear ${p.nome}?`),
      p.telefone && botao("Gerar senha nova", { t: "novaSenha", id: p.id }, `Gerar uma senha nova para ${p.nome}? A atual deixa de funcionar.`)));
}

function corrida(c) {
  const ativa = !["concluida", "cancelada"].includes(c.situacao);
  return el("article.ficha", {},
    el("div", {}, el("b", {}, `${c.de} até ${c.para}`), el("br"),
      el("span.nota", {}, `${new Date(c.criado).toLocaleString("pt-BR", { dateStyle: "short", timeStyle: "short" })}. ${c.passageiro ?? "Conta apagada"}${c.motorista ? ` com ${c.motorista}` : ""}. ${NOMES[c.categoria]}, ${c.pagamento === "pix" ? "Pix" : "dinheiro"}.`)),
    el("div.etiquetas", {}, el("b", {}, reais(c.preco)), el(`span.etiqueta${ativa ? ".amarela" : c.situacao === "concluida" ? ".verde" : ""}`, {}, SITUACAO[c.situacao])),
    ativa && el("div.botoes", {}, botao("Cancelar corrida", { t: "cancelarCorrida", id: c.id }, "Cancelar esta corrida para os dois?")));
}

function ajustes() {
  const a = estado.ajustes;
  const dinheiro = (rotulo, v) => { const i = el("input", { type: "number", min: 0, step: "0.01", required: true, value: (v / 100).toFixed(2) }); return { i, rotulo: el("label", {}, rotulo, i) }; };
  const c = { base: dinheiro("Valor inicial (R$)", a.base), km: dinheiro("Por quilômetro (R$)", a.km), min: dinheiro("Por minuto (R$)", a.min), minima: dinheiro("Corrida mínima (R$)", a.minima) };
  const aprovacao = el("input", { type: "checkbox", checked: a.aprovacao });
  return el("form.ajustes", {
    oninput: () => { editando = true; },
    onsubmit: (e) => { e.preventDefault(); enviar({ t: "ajustes", aprovacao: aprovacao.checked, ...Object.fromEntries(Object.entries(c).map(([k, x]) => [k, Math.round(x.i.value * 100)])) }); },
  }, Object.values(c).map((x) => x.rotulo),
    el("p.nota", {}, "Estes valores são da categoria Econômico. Conforto custa 35% a mais e Moto, 35% a menos."),
    el("label.linha", {}, aprovacao, "Motoristas novos precisam da minha aprovação"),
    el("button", {}, "Salvar"));
}

function desenhar() {
  const r = estado.resumo;
  const pendentes = estado.motoristas.filter((m) => !m.aprovado).length;
  const abas = { motoristas: pendentes ? `Motoristas (${pendentes} a aprovar)` : "Motoristas", passageiros: "Passageiros", corridas: "Corridas", ajustes: "Tarifa e regras" };
  const lista = (l, f, vazio) => (l.length ? l.map(f) : el("p.nota", {}, vazio));
  mostrar(
    topo("Administração", estado.eu, "admin", enviar),
    el("dl.resumo", {}, [["Motoristas disponíveis", r.online], ["Corridas em andamento", r.andamento], ["Concluídas hoje", r.hoje.n], ["Valor das corridas hoje", reais(r.hoje.total)], ["Canceladas hoje", r.canceladas]]
      .map(([k, v]) => el("div", {}, el("dt", {}, k), el("dd", {}, v)))),
    el("div.abas", {}, Object.entries(abas).map(([id, nome]) => el("button", { type: "button", "aria-pressed": String(aba === id), onclick: () => { aba = id; editando = false; desenhar(); } }, nome))),
    ...[{
      motoristas: () => lista(estado.motoristas, (p) => pessoa(p, "motorista"), "Nenhum motorista ainda. Envie o link /motorista para quem vai dirigir."),
      passageiros: () => lista(estado.passageiros, (p) => pessoa(p, "passageiro"), "Nenhum passageiro ainda."),
      corridas: () => lista(estado.corridas, corrida, "Nenhuma corrida ainda."),
      ajustes,
    }[aba]()].flat(),
  );
}
