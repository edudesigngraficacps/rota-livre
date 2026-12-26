import { DurableObject } from "cloudflare:workers";
import { calcularPreco, calcularTrajeto, distanciaKm, Env, lerPonto, Lugar, Ponto } from "./geo";

type Papel = "passageiro" | "motorista";
type Situacao = "procurando" | "aceita" | "chegou" | "viagem" | "concluida" | "cancelada";

/** Guardado em cada conexão: sobrevive à hibernação sem gastar escrita no banco. */
interface Sessao {
  uid?: string;
  papel?: Papel;
  online?: boolean;
  /** Carro simulado: recebe pedidos de qualquer distância. */
  teste?: boolean;
  pos?: Ponto;
  cotouEm?: number;
}

type Linha = Record<string, any>;

const RAIO_KM = 15;
const ESPERA_MS = 10 * 60_000;
const GUARDAR_MS = 90 * 86_400_000;
const ATIVAS = "('procurando','aceita','chegou','viagem')";

class Aviso extends Error {}

const texto = (v: unknown, max: number) => String(v ?? "").replace(/\s+/g, " ").trim().slice(0, max);

function lerLugar(v: any): Lugar {
  const p = lerPonto(v);
  if (!p) throw new Aviso("Escolha o endereço na lista ou toque no mapa.");
  return { ...p, nome: texto(v.nome, 120) || "Local no mapa" };
}

export class Praca extends DurableObject<Env> {
  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair("ping", "pong"));
    ctx.blockConcurrencyWhile(async () => {
      ctx.storage.sql.exec(`
        CREATE TABLE IF NOT EXISTS pessoas (
          id TEXT PRIMARY KEY, token TEXT UNIQUE NOT NULL, papel TEXT NOT NULL, nome TEXT NOT NULL,
          carro TEXT, placa TEXT, pix TEXT, criado INTEGER NOT NULL);
        CREATE TABLE IF NOT EXISTS cotacoes (
          passageiro TEXT PRIMARY KEY, dados TEXT NOT NULL, criado INTEGER NOT NULL);
        CREATE TABLE IF NOT EXISTS corridas (
          id TEXT PRIMARY KEY, passageiro TEXT NOT NULL, motorista TEXT, situacao TEXT NOT NULL,
          dados TEXT NOT NULL, preco INTEGER NOT NULL, pagamento TEXT NOT NULL, codigo TEXT NOT NULL,
          tentativas INTEGER NOT NULL DEFAULT 0, nota INTEGER, criado INTEGER NOT NULL, fim INTEGER);
        CREATE INDEX IF NOT EXISTS corridas_situacao ON corridas (situacao);
        CREATE INDEX IF NOT EXISTS corridas_passageiro ON corridas (passageiro, criado);
        CREATE INDEX IF NOT EXISTS corridas_motorista ON corridas (motorista, criado);
      `);
    });
  }

  private sql(q: string, ...v: any[]): Linha[] {
    return this.ctx.storage.sql.exec(q, ...v).toArray();
  }

  async fetch(): Promise<Response> {
    const [cliente, servidor] = Object.values(new WebSocketPair());
    this.ctx.acceptWebSocket(servidor);
    servidor.serializeAttachment({});
    return new Response(null, { status: 101, webSocket: cliente });
  }

  // ---------- conexões ----------

  private sessao(ws: WebSocket): Sessao {
    return ws.deserializeAttachment() ?? {};
  }
  private guardar(ws: WebSocket, s: Sessao) {
    ws.serializeAttachment(s);
  }
  private conexoes(filtro: (s: Sessao) => boolean): { ws: WebSocket; s: Sessao }[] {
    return this.ctx
      .getWebSockets()
      .map((ws) => ({ ws, s: this.sessao(ws) }))
      .filter(({ ws, s }) => ws.readyState === WebSocket.OPEN && s.uid && filtro(s));
  }
  private enviar(ws: WebSocket, m: object) {
    try {
      ws.send(JSON.stringify(m));
    } catch {
      /* conexão já fechada */
    }
  }

  async webSocketMessage(ws: WebSocket, bruto: string | ArrayBuffer) {
    try {
      if (typeof bruto !== "string" || bruto.length > 4000) return;
      const m = JSON.parse(bruto);
      if (m.t === "entrar") return this.entrar(ws, m);
      const s = this.sessao(ws);
      if (!s.uid) throw new Aviso("Entre primeiro.");
      if (s.papel === "passageiro") await this.doPassageiro(ws, s, m);
      else this.doMotorista(ws, s, m);
    } catch (e) {
      if (!(e instanceof Aviso)) console.error(e);
      this.enviar(ws, { t: "erro", texto: e instanceof Aviso ? e.message : "Algo falhou. Tente de novo." });
    }
  }

  webSocketClose(ws: WebSocket) {
    try {
      ws.close();
    } catch {
      /* já fechada */
    }
    if (this.sessao(ws).online) this.atualizarQuemProcura();
  }

  // ---------- entrada ----------

  private entrar(ws: WebSocket, m: any) {
    const papel: Papel = m.papel === "motorista" ? "motorista" : "passageiro";
    let p = m.token ? this.sql("SELECT * FROM pessoas WHERE token = ? AND papel = ?", String(m.token), papel)[0] : null;
    if (!p) {
      const nome = texto(m.nome, 40);
      if (!nome) return this.enviar(ws, { t: "cadastro" });
      const carro = texto(m.carro, 40);
      const placa = texto(m.placa, 8).toUpperCase();
      if (papel === "motorista" && (!carro || !placa)) throw new Aviso("Informe o carro e a placa.");
      const token = crypto.randomUUID() + crypto.randomUUID();
      p = this.sql(
        "INSERT INTO pessoas VALUES (?,?,?,?,?,?,?,?) RETURNING *",
        crypto.randomUUID(), token, papel, nome, carro, placa, texto(m.pix, 80), Date.now(),
      )[0];
      this.enviar(ws, { t: "token", token });
    }
    this.guardar(ws, { uid: p.id, papel });
    this.atualizar(ws);
  }

  /** Apaga o cadastro e tira nome e endereços das corridas antigas. */
  private esquecer(s: Sessao) {
    if (this.corridaAtiva(s)) throw new Aviso("Termine ou cancele a corrida antes de apagar seus dados.");
    this.sql("DELETE FROM corridas WHERE passageiro = ? OR motorista = ?", s.uid, s.uid);
    this.sql("DELETE FROM cotacoes WHERE passageiro = ?", s.uid);
    this.sql("DELETE FROM pessoas WHERE id = ?", s.uid);
    for (const { ws } of this.conexoes((x) => x.uid === s.uid)) {
      this.guardar(ws, {});
      this.enviar(ws, { t: "esquecido" });
    }
  }

  // ---------- passageiro ----------

  private async doPassageiro(ws: WebSocket, s: Sessao, m: any) {
    switch (m.t) {
      case "cotar": {
        if (Date.now() - (s.cotouEm ?? 0) < 1000) throw new Aviso("Aguarde um segundo e tente de novo.");
        this.guardar(ws, { ...s, cotouEm: Date.now() });
        const de = lerLugar(m.de);
        const para = lerLugar(m.para);
        const reta = distanciaKm(de, para);
        if (reta < 0.1) throw new Aviso("Partida e destino são o mesmo lugar.");
        if (reta > 200) throw new Aviso("O destino fica a mais de 200 km.");
        const trajeto = await calcularTrajeto(this.env, de, para);
        const cot = { de, para, ...trajeto, preco: calcularPreco(this.env, trajeto) };
        this.sql("INSERT OR REPLACE INTO cotacoes VALUES (?,?,?)", s.uid, JSON.stringify(cot), Date.now());
        return this.enviar(ws, { t: "cotacao", pedido: m.pedido, ...cot });
      }
      case "pedir": {
        if (this.corridaAtiva(s)) throw new Aviso("Você já tem uma corrida em andamento.");
        // O preço vem da cotação guardada aqui, nunca do navegador
        const c = this.sql("SELECT * FROM cotacoes WHERE passageiro = ? AND criado > ?", s.uid, Date.now() - ESPERA_MS)[0];
        if (!c) throw new Aviso("O preço expirou. Escolha o destino de novo.");
        const { preco } = JSON.parse(c.dados);
        const codigo = String(1000 + (crypto.getRandomValues(new Uint32Array(1))[0] % 9000));
        this.sql(
          "INSERT INTO corridas (id,passageiro,situacao,dados,preco,pagamento,codigo,criado) VALUES (?,?,'procurando',?,?,?,?,?)",
          crypto.randomUUID(), s.uid, c.dados, preco, m.pagamento === "dinheiro" ? "dinheiro" : "pix", codigo, Date.now(),
        );
        this.sql("DELETE FROM cotacoes WHERE passageiro = ?", s.uid);
        await this.ctx.storage.setAlarm(Date.now() + ESPERA_MS + 1000);
        return this.atualizarTodos(s.uid!);
      }
      case "cancelar": {
        const c = this.corridaAtiva(s);
        if (!c) return;
        if (c.situacao === "viagem") throw new Aviso("A viagem já começou. Peça ao motorista para encerrar.");
        this.sql("UPDATE corridas SET situacao='cancelada', fim=? WHERE id=?", Date.now(), c.id);
        if (c.motorista) this.avisar(c.motorista, "O passageiro cancelou a corrida.");
        return this.atualizarTodos(s.uid!, c.motorista);
      }
      case "avaliar": {
        const nota = Math.round(Number(m.nota));
        if (!(nota >= 1 && nota <= 5)) return;
        this.sql(
          "UPDATE corridas SET nota=? WHERE id=? AND passageiro=? AND situacao='concluida' AND nota IS NULL",
          nota, String(m.id), s.uid,
        );
        return this.atualizarTodos(s.uid!);
      }
      case "esquecer":
        return this.esquecer(s);
    }
  }

  // ---------- motorista ----------

  private doMotorista(ws: WebSocket, s: Sessao, m: any) {
    const c = this.corridaAtiva(s);
    switch (m.t) {
      case "online":
        this.guardar(ws, { ...s, online: !!m.sim, teste: !!m.teste });
        this.atualizar(ws);
        return this.atualizarQuemProcura();
      case "pos": {
        const pos = lerPonto(m);
        if (!pos) return;
        const primeira = !s.pos;
        this.guardar(ws, { ...s, pos });
        if (c) for (const p of this.conexoes((x) => x.uid === c.passageiro)) this.enviar(p.ws, { t: "carro", ...pos });
        else if (primeira || distanciaKm(s.pos!, pos) > 0.3) {
          this.atualizar(ws);
          this.atualizarQuemProcura();
        }
        return;
      }
      case "aceitar": {
        if (c) throw new Aviso("Termine a corrida atual primeiro.");
        if (!s.online) throw new Aviso("Fique disponível para aceitar corridas.");
        // Só o primeiro motorista consegue mudar a corrida de "procurando"
        const ok = this.sql(
          "UPDATE corridas SET situacao='aceita', motorista=? WHERE id=? AND situacao='procurando' RETURNING passageiro",
          s.uid, String(m.id),
        )[0];
        if (!ok) {
          this.atualizar(ws);
          throw new Aviso("Essa corrida já foi aceita ou cancelada.");
        }
        return this.atualizarTodos(ok.passageiro);
      }
      case "cheguei":
        if (c?.situacao !== "aceita") return;
        this.sql("UPDATE corridas SET situacao='chegou' WHERE id=?", c.id);
        return this.atualizarTodos(c.passageiro, s.uid);
      case "iniciar": {
        if (c?.situacao !== "chegou") return;
        if (c.tentativas >= 5) throw new Aviso("Muitas tentativas. Cancele e peça uma nova corrida.");
        if (String(m.codigo) !== c.codigo) {
          this.sql("UPDATE corridas SET tentativas=tentativas+1 WHERE id=?", c.id);
          throw new Aviso("Código errado. Confira com o passageiro.");
        }
        this.sql("UPDATE corridas SET situacao='viagem' WHERE id=?", c.id);
        return this.atualizarTodos(c.passageiro, s.uid);
      }
      case "encerrar":
        if (c?.situacao !== "viagem") return;
        this.sql("UPDATE corridas SET situacao='concluida', fim=? WHERE id=?", Date.now(), c.id);
        return this.atualizarTodos(c.passageiro, s.uid);
      case "cancelar":
        if (!c || c.situacao === "viagem") return;
        // Volta para a fila, com novo prazo e novo código
        this.sql(
          "UPDATE corridas SET situacao='procurando', motorista=NULL, tentativas=0, criado=?, codigo=? WHERE id=?",
          Date.now(), String(1000 + (crypto.getRandomValues(new Uint32Array(1))[0] % 9000)), c.id,
        );
        this.ctx.waitUntil(this.ctx.storage.setAlarm(Date.now() + ESPERA_MS + 1000));
        this.avisar(c.passageiro, "O motorista cancelou. Estamos procurando outro.");
        return this.atualizarTodos(c.passageiro);
      case "esquecer":
        return this.esquecer(s);
    }
  }

  // ---------- estado enviado às telas ----------

  private corridaAtiva(s: Sessao): Linha | undefined {
    const campo = s.papel === "motorista" ? "motorista" : "passageiro";
    return this.sql(`SELECT * FROM corridas WHERE ${campo} = ? AND situacao IN ${ATIVAS} LIMIT 1`, s.uid)[0];
  }

  private avisar(uid: string, aviso: string) {
    for (const { ws } of this.conexoes((x) => x.uid === uid)) this.enviar(ws, { t: "aviso", texto: aviso });
  }

  /** Atualiza as pessoas envolvidas e os motoristas disponíveis. */
  private atualizarTodos(...uids: (string | null | undefined)[]) {
    for (const { ws } of this.conexoes((x) => uids.includes(x.uid) || !!x.online)) this.atualizar(ws);
  }

  /** Passageiros esperando veem quantos motoristas podem atender. */
  private atualizarQuemProcura() {
    const uids = this.sql("SELECT passageiro FROM corridas WHERE situacao='procurando'").map((c) => c.passageiro);
    if (uids.length) for (const { ws } of this.conexoes((x) => uids.includes(x.uid))) this.atualizar(ws);
  }

  private motoristasPerto(de: Ponto): number {
    const perto = this.conexoes((x) => !!x.online && !!x.pos && (!!x.teste || distanciaKm(x.pos, de) <= RAIO_KM));
    return new Set(perto.filter(({ s }) => !this.corridaAtiva(s)).map(({ s }) => s.uid)).size;
  }

  private montar(c: Linha, papel: Papel) {
    const base = {
      id: c.id, situacao: c.situacao as Situacao, preco: c.preco, pagamento: c.pagamento,
      nota: c.nota, criado: c.criado, ...JSON.parse(c.dados),
    };
    if (papel === "motorista") {
      const p = this.sql("SELECT nome FROM pessoas WHERE id=?", c.passageiro)[0];
      return { ...base, passageiro: { nome: p?.nome ?? "Passageiro" } };
    }
    const d = c.motorista && this.sql("SELECT nome,carro,placa,pix FROM pessoas WHERE id=?", c.motorista)[0];
    const media = c.motorista && this.sql("SELECT AVG(nota) m, COUNT(nota) n FROM corridas WHERE motorista=?", c.motorista)[0];
    const pos = c.motorista && this.conexoes((x) => x.uid === c.motorista && !!x.pos)[0]?.s.pos;
    return {
      ...base,
      codigo: c.codigo,
      carro: pos || null,
      motorista: d ? { nome: d.nome, carro: d.carro, placa: d.placa, pix: d.pix, media: media.n ? media.m : null } : null,
    };
  }

  private atualizar(ws: WebSocket) {
    const s = this.sessao(ws);
    if (!s.uid || !s.papel) return;
    const papel = s.papel;
    const eu = this.sql("SELECT nome,carro,placa,pix FROM pessoas WHERE id=?", s.uid)[0];
    const ativa = this.corridaAtiva(s);
    const historico = this.sql(
      `SELECT * FROM corridas WHERE ${papel}=? AND situacao='concluida' ORDER BY criado DESC LIMIT 10`, s.uid,
    ).map((c) => {
      const { linha, ...resto } = this.montar(c, papel) as any;
      return resto;
    });

    let ofertas: object[] = [];
    let longe = 0;
    if (papel === "motorista" && s.online && s.pos && !ativa) {
      const todas = this.sql("SELECT * FROM corridas WHERE situacao='procurando' AND criado > ? ORDER BY criado LIMIT 50", Date.now() - ESPERA_MS)
        .map((c) => {
          const r = this.montar(c, "motorista") as any;
          return { ...r, ate: distanciaKm(s.pos!, r.de) };
        })
        .sort((a, b) => a.ate - b.ate);
      const alcance = todas.filter((o) => s.teste || o.ate <= RAIO_KM);
      longe = todas.length - alcance.length;
      ofertas = alcance.slice(0, 5);
    }
    this.enviar(ws, {
      t: "estado", eu, online: !!s.online, corrida: ativa ? this.montar(ativa, papel) : null, historico, ofertas, longe,
      motoristas: papel === "passageiro" && ativa?.situacao === "procurando" ? this.motoristasPerto(JSON.parse(ativa.dados).de) : null,
    });
  }

  // ---------- limpeza ----------

  async alarm() {
    const limite = Date.now() - ESPERA_MS;
    const vencidas = this.sql(
      "UPDATE corridas SET situacao='cancelada', fim=? WHERE situacao='procurando' AND criado <= ? RETURNING passageiro",
      Date.now(), limite,
    );
    for (const v of vencidas) this.avisar(v.passageiro, "Nenhum motorista aceitou em 10 minutos. Tente de novo.");
    this.sql("DELETE FROM corridas WHERE situacao IN ('concluida','cancelada') AND criado < ?", Date.now() - GUARDAR_MS);
    if (vencidas.length) this.atualizarTodos(...vencidas.map((v) => v.passageiro));
    const prox = this.sql("SELECT MIN(criado) c FROM corridas WHERE situacao='procurando'")[0]?.c;
    const antiga = this.sql("SELECT MIN(criado) c FROM corridas")[0]?.c;
    if (prox) await this.ctx.storage.setAlarm(prox + ESPERA_MS + 1000);
    else if (antiga) await this.ctx.storage.setAlarm(antiga + GUARDAR_MS + 1000);
  }
}
