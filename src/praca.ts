import { DurableObject } from "cloudflare:workers";
import {
  calcularPrecos, calcularTrajeto, Categoria, distanciaKm, Env, lerCategoria, lerPonto, Lugar, Ponto, Tarifa,
} from "./geo";
import { conferirSenha, criarSenha } from "./senha";

type Papel = "passageiro" | "motorista" | "admin";

/** Guardado em cada conexão: sobrevive à hibernação sem gastar escrita no banco. */
interface Sessao {
  uid?: string;
  papel?: Papel;
  online?: boolean;
  /** Carro simulado: recebe pedidos de qualquer distância e categoria. */
  teste?: boolean;
  pos?: Ponto;
  cotouEm?: number;
}

type Linha = Record<string, any>;

const RAIO_KM = 15;
const ESPERA_MS = 10 * 60_000;
const DIA_MS = 86_400_000;
const GUARDAR_MS = 90 * DIA_MS;
const ATIVAS = "('procurando','aceita','chegou','viagem')";

class Aviso extends Error {}

const texto = (v: unknown, max: number) => String(v ?? "").replace(/\s+/g, " ").trim().slice(0, max);
const novoCodigo = () => String(1000 + (crypto.getRandomValues(new Uint32Array(1))[0] % 9000));

function lerLugar(v: any): Lugar {
  const p = lerPonto(v);
  if (!p) throw new Aviso("Escolha o endereço na lista ou toque no mapa.");
  return { ...p, nome: texto(v.nome, 120) || "Local no mapa" };
}
function lerTelefone(v: unknown): string {
  const n = String(v ?? "").replace(/\D/g, "").replace(/^55(?=\d{10,11}$)/, "");
  if (!/^[1-9]\d{9,10}$/.test(n)) throw new Aviso("Informe o celular com DDD.");
  return n;
}
function lerSenha(v: unknown): string {
  const s = String(v ?? "");
  if (s.length < 8 || s.length > 100) throw new Aviso("A senha precisa ter pelo menos 8 caracteres.");
  return s;
}
/** Quem dirige na categoria conforto também atende pedidos econômicos. */
const atende = (motorista: Categoria, pedido: Categoria) =>
  motorista === pedido || (motorista === "conforto" && pedido === "economico");

export class Praca extends DurableObject<Env> {
  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair("ping", "pong"));
    ctx.blockConcurrencyWhile(async () => this.prepararBanco());
  }

  private prepararBanco() {
    this.ctx.storage.sql.exec(`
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
      CREATE TABLE IF NOT EXISTS sessoes (token TEXT PRIMARY KEY, pessoa TEXT NOT NULL, criado INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS mensagens (
        id INTEGER PRIMARY KEY AUTOINCREMENT, corrida TEXT NOT NULL, autor TEXT NOT NULL, texto TEXT NOT NULL, criado INTEGER NOT NULL);
      CREATE INDEX IF NOT EXISTS mensagens_corrida ON mensagens (corrida);
      CREATE TABLE IF NOT EXISTS config (chave TEXT PRIMARY KEY, valor TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS falhas (chave TEXT PRIMARY KEY, n INTEGER NOT NULL, ate INTEGER NOT NULL);
    `);
    // Atualiza bancos criados pela primeira versão, sem perder cadastros
    if (!this.sql("PRAGMA table_info(pessoas)").some((c) => c.name === "telefone")) {
      this.ctx.storage.sql.exec(`
        ALTER TABLE pessoas ADD COLUMN telefone TEXT;
        ALTER TABLE pessoas ADD COLUMN senha TEXT;
        ALTER TABLE pessoas ADD COLUMN categoria TEXT NOT NULL DEFAULT 'economico';
        ALTER TABLE pessoas ADD COLUMN aprovado INTEGER NOT NULL DEFAULT 0;
        ALTER TABLE pessoas ADD COLUMN bloqueado INTEGER NOT NULL DEFAULT 0;
        ALTER TABLE pessoas ADD COLUMN favoritos TEXT NOT NULL DEFAULT '{}';
        CREATE UNIQUE INDEX pessoas_telefone ON pessoas (telefone, papel);
        ALTER TABLE corridas ADD COLUMN categoria TEXT NOT NULL DEFAULT 'economico';
        ALTER TABLE corridas ADD COLUMN acompanhar TEXT;
        ALTER TABLE corridas ADD COLUMN nota_passageiro INTEGER;
        INSERT OR IGNORE INTO sessoes SELECT token, id, criado FROM pessoas;
      `);
    }
  }

  private sql(q: string, ...v: any[]): Linha[] {
    return this.ctx.storage.sql.exec(q, ...v).toArray();
  }
  private pessoa(id?: string | null): Linha | undefined {
    return id ? this.sql("SELECT * FROM pessoas WHERE id=?", id)[0] : undefined;
  }

  async fetch(): Promise<Response> {
    const [cliente, servidor] = Object.values(new WebSocketPair());
    this.ctx.acceptWebSocket(servidor);
    servidor.serializeAttachment({});
    return new Response(null, { status: 101, webSocket: cliente });
  }

  /** Página pública de acompanhamento: só quem tem o link vê, e só durante a corrida. */
  async acompanhar(chave: string) {
    const c = this.sql("SELECT * FROM corridas WHERE acompanhar=?", chave)[0];
    if (!c) return null;
    if (!["aceita", "chegou", "viagem"].includes(c.situacao)) return { situacao: c.situacao as string };
    const d = JSON.parse(c.dados);
    const m = this.pessoa(c.motorista);
    return {
      situacao: c.situacao as string, de: d.de, para: d.para, linha: d.linha, min: d.min as number, carro: this.posicaoDe(c.motorista), busca: d.busca ?? null,
      passageiro: String(this.pessoa(c.passageiro)?.nome ?? "Passageiro"),
      motorista: m ? { nome: String(m.nome), carro: String(m.carro), placa: String(m.placa) } : null,
    };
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
  private posicaoDe(motorista?: string | null): Ponto | null {
    return (motorista && this.conexoes((x) => x.uid === motorista && !!x.pos)[0]?.s.pos) || null;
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
      if (m.t === "login") return await this.login(ws, m);
      if (m.t === "criar") return await this.criar(ws, m);
      if (m.t === "recuperar") return await this.recuperarAdmin(ws, m);
      const s = this.sessao(ws);
      const eu = this.pessoa(s.uid);
      if (!eu) throw new Aviso("Entre na sua conta primeiro.");
      if (m.t === "perfil") return await this.mudarPerfil(ws, eu, m);
      if (m.t === "sair") {
        this.sql("DELETE FROM sessoes WHERE token=? AND pessoa=?", String(m.token), s.uid);
        this.guardar(ws, {});
        this.enviar(ws, { t: "esquecido" });
        return this.atualizarQuemProcura();
      }
      if (s.papel === "admin") return await this.doAdmin(ws, eu, m);
      if (m.t === "esquecer") return this.esquecer(s);
      if (m.t === "msg") return this.conversar(s, m);
      if (s.papel === "passageiro") await this.doPassageiro(ws, s, eu, m);
      else if (m.t === "rota") await this.rotaDeBusca(s);
      else this.doMotorista(ws, s, eu, m);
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

  // ---------- conta ----------

  private entrar(ws: WebSocket, m: any) {
    const p = m.token
      ? this.sql("SELECT p.* FROM sessoes s JOIN pessoas p ON p.id=s.pessoa WHERE s.token=? AND p.papel=?", String(m.token), String(m.papel))[0]
      : null;
    if (!p) return this.enviar(ws, { t: "cadastro", semAdmin: m.papel === "admin" && !this.temAdmin() });
    this.guardar(ws, { uid: p.id, papel: p.papel });
    this.atualizar(ws);
  }

  private abrirSessao(ws: WebSocket, p: Linha) {
    const token = crypto.randomUUID() + crypto.randomUUID();
    this.sql("INSERT INTO sessoes VALUES (?,?,?)", token, p.id, Date.now());
    this.enviar(ws, { t: "token", token });
    this.guardar(ws, { uid: p.id, papel: p.papel });
    this.atualizar(ws);
  }

  private falhou(chave: string) {
    this.sql(
      `INSERT INTO falhas VALUES (?,1,?) ON CONFLICT(chave) DO UPDATE SET
       n = CASE WHEN ate < ? THEN 1 ELSE n+1 END, ate = excluded.ate`,
      chave, Date.now() + 15 * 60_000, Date.now(),
    );
  }
  private barrarExcesso(chave: string) {
    const f = this.sql("SELECT * FROM falhas WHERE chave=? AND ate>?", chave, Date.now())[0];
    if (f?.n >= 8) throw new Aviso("Muitas tentativas. Espere 15 minutos.");
  }

  private async login(ws: WebSocket, m: any) {
    const papel = String(m.papel);
    const telefone = lerTelefone(m.telefone);
    const chave = `${papel}:${telefone}`;
    this.barrarExcesso(chave);
    this.falhou(chave); // conta antes de conferir, para tentativas simultâneas não escaparem
    const p = this.sql("SELECT * FROM pessoas WHERE telefone=? AND papel=?", telefone, papel)[0];
    if (!p?.senha || !(await conferirSenha(String(m.senha ?? ""), p.senha))) throw new Aviso("Celular ou senha incorretos.");
    this.sql("DELETE FROM falhas WHERE chave=?", chave);
    this.abrirSessao(ws, p);
  }

  private temAdmin() {
    return this.sql("SELECT 1 FROM pessoas WHERE papel='admin' LIMIT 1").length > 0;
  }

  /** O código vem do segredo ADMIN_CODIGO do Cloudflare e vale uma única vez. */
  private conferirCodigo(v: unknown) {
    this.barrarExcesso("admin-codigo");
    const certo = this.env.ADMIN_CODIGO;
    if (!certo || String(v ?? "").trim().toUpperCase() !== certo.toUpperCase()) {
      this.falhou("admin-codigo");
      throw new Aviso("Código de ativação incorreto.");
    }
    if (this.config("codigo_usado") === certo) throw new Aviso("Esse código já foi usado. Defina um novo no Cloudflare.");
  }

  /** Devolve o painel ao dono do projeto e desconecta quem estava nele. */
  private async recuperarAdmin(ws: WebSocket, m: any) {
    const telefone = lerTelefone(m.telefone);
    const senha = lerSenha(m.senha);
    this.conferirCodigo(m.codigo);
    const guardada = await criarSenha(senha);
    this.conferirCodigo(m.codigo); // outro pedido pode ter usado o código enquanto a senha era calculada
    const p = this.sql("SELECT id FROM pessoas WHERE papel='admin' LIMIT 1")[0];
    if (!p) throw new Aviso("Ainda não há administrador. Use Criar conta.");
    this.gravarConfig("codigo_usado", this.env.ADMIN_CODIGO!);
    this.sql("UPDATE pessoas SET telefone=?, senha=? WHERE id=?", telefone, guardada, p.id);
    this.sql("DELETE FROM sessoes WHERE pessoa=?", p.id);
    this.sql("DELETE FROM falhas WHERE chave=?", `admin:${telefone}`);
    this.desconectar(p.id);
    this.abrirSessao(ws, this.pessoa(p.id)!);
  }

  private async criar(ws: WebSocket, m: any) {
    const papel: Papel = m.papel === "motorista" || m.papel === "admin" ? m.papel : "passageiro";
    const nome = texto(m.nome, 40);
    if (!nome) throw new Aviso("Informe seu nome.");
    const telefone = lerTelefone(m.telefone);
    const senha = lerSenha(m.senha);
    const carro = texto(m.carro, 40);
    const placa = texto(m.placa, 8).toUpperCase();
    if (papel === "motorista" && (!carro || !placa)) throw new Aviso("Informe o veículo e a placa.");
    if (papel === "admin") this.conferirCodigo(m.codigo);
    const guardada = await criarSenha(senha);
    if (papel === "admin" && this.temAdmin()) throw new Aviso("Já existe um administrador.");
    if (this.sql("SELECT 1 FROM pessoas WHERE telefone=? AND papel=?", telefone, papel).length)
      throw new Aviso("Esse celular já tem conta. Use Entrar.");
    const p = this.sql(
      `INSERT INTO pessoas (id,token,papel,nome,carro,placa,pix,criado,telefone,senha,categoria)
       VALUES (?,?,?,?,?,?,?,?,?,?,?) RETURNING *`,
      crypto.randomUUID(), crypto.randomUUID(), papel, nome, carro, placa, texto(m.pix, 80), Date.now(), telefone, guardada, lerCategoria(m.categoria),
    )[0];
    // Com um administrador no comando, motoristas novos passam a depender de aprovação
    if (papel === "admin") {
      this.gravarConfig("aprovacao", "1");
      this.gravarConfig("codigo_usado", this.env.ADMIN_CODIGO!);
    }
    this.abrirSessao(ws, p);
    this.atualizarAdmins();
  }

  private async mudarPerfil(ws: WebSocket, eu: Linha, m: any) {
    const nome = texto(m.nome, 40) || eu.nome;
    const carro = texto(m.carro, 40) || eu.carro;
    const placa = texto(m.placa, 8).toUpperCase() || eu.placa;
    const categoria = m.categoria ? lerCategoria(m.categoria) : eu.categoria;
    const pix = m.pix === undefined ? eu.pix : texto(m.pix, 80);
    let { telefone, senha } = eu;
    if (m.senha) {
      const nova = lerSenha(m.senha);
      if (eu.senha) {
        this.barrarExcesso(`perfil:${eu.id}`);
        this.falhou(`perfil:${eu.id}`);
        if (!(await conferirSenha(String(m.senhaAtual ?? ""), eu.senha))) throw new Aviso("A senha atual está incorreta.");
        this.sql("DELETE FROM falhas WHERE chave=?", `perfil:${eu.id}`);
      } else {
        telefone = lerTelefone(m.telefone);
      }
      senha = await criarSenha(nova);
      if (this.sql("SELECT 1 FROM pessoas WHERE telefone=? AND papel=? AND id<>?", telefone, eu.papel, eu.id).length)
        throw new Aviso("Esse celular já tem conta.");
    }
    // Trocar de veículo exige nova aprovação
    const trocou = eu.papel === "motorista" && (carro !== eu.carro || placa !== eu.placa || categoria !== eu.categoria);
    if (trocou && this.corridaAtiva({ uid: eu.id, papel: "motorista" })) throw new Aviso("Termine a corrida antes de trocar de veículo.");
    this.sql(
      "UPDATE pessoas SET nome=?,carro=?,placa=?,categoria=?,pix=?,telefone=?,senha=?,aprovado=CASE WHEN ? THEN 0 ELSE aprovado END WHERE id=?",
      nome, carro, placa, categoria, pix, telefone, senha, trocou ? 1 : 0, eu.id,
    );
    this.enviar(ws, { t: "salvo" });
    this.atualizar(ws);
    this.atualizarAdmins();
  }

  /** Apaga o cadastro e as corridas da pessoa. */
  private esquecer(s: Sessao) {
    if (this.corridaAtiva(s)) throw new Aviso("Termine ou cancele a corrida antes de apagar seus dados.");
    this.sql("DELETE FROM corridas WHERE passageiro = ? OR motorista = ?", s.uid, s.uid);
    this.sql("DELETE FROM mensagens WHERE corrida NOT IN (SELECT id FROM corridas)");
    this.sql("DELETE FROM cotacoes WHERE passageiro = ?", s.uid);
    this.sql("DELETE FROM sessoes WHERE pessoa = ?", s.uid);
    this.sql("DELETE FROM pessoas WHERE id = ?", s.uid);
    this.desconectar(s.uid!);
    this.atualizarAdmins();
  }
  private desconectar(uid: string) {
    for (const { ws } of this.conexoes((x) => x.uid === uid)) {
      this.guardar(ws, {});
      this.enviar(ws, { t: "esquecido" });
    }
  }

  // ---------- ajustes ----------

  private config(chave: string): string | undefined {
    return this.sql("SELECT valor FROM config WHERE chave=?", chave)[0]?.valor;
  }
  private gravarConfig(chave: string, valor: string) {
    this.sql("INSERT OR REPLACE INTO config VALUES (?,?)", chave, valor);
  }
  private tarifa(): Tarifa {
    const salva = this.config("tarifa");
    if (salva) return JSON.parse(salva);
    const e = this.env;
    return { base: +e.TARIFA_BASE, km: +e.TARIFA_KM, min: +e.TARIFA_MIN, minima: +e.TARIFA_MINIMA };
  }
  private impedimento(p: Linha): string | null {
    if (p.bloqueado) return "Sua conta está bloqueada. Fale com o administrador.";
    if (p.papel === "motorista" && !p.aprovado && this.config("aprovacao") === "1")
      return "Seu cadastro está em análise. Você poderá dirigir quando o administrador aprovar.";
    return null;
  }

  // ---------- conversa ----------

  private conversar(s: Sessao, m: any) {
    const c = this.corridaAtiva(s);
    const t = texto(m.texto, 300);
    if (!t) return;
    if (!c?.motorista) throw new Aviso("O chat abre quando um motorista aceita a corrida.");
    if (this.sql("SELECT COUNT(*) n FROM mensagens WHERE corrida=?", c.id)[0].n >= 200) throw new Aviso("Limite de mensagens atingido.");
    const criado = Date.now();
    this.sql("INSERT INTO mensagens (corrida,autor,texto,criado) VALUES (?,?,?,?)", c.id, s.papel, t, criado);
    for (const { ws } of this.conexoes((x) => x.uid === c.passageiro || x.uid === c.motorista))
      this.enviar(ws, { t: "msg", autor: s.papel, texto: t, criado });
  }

  // ---------- passageiro ----------

  private async doPassageiro(ws: WebSocket, s: Sessao, eu: Linha, m: any) {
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
        const cot = { de, para, ...trajeto, precos: calcularPrecos(this.tarifa(), trajeto) };
        this.sql("INSERT OR REPLACE INTO cotacoes VALUES (?,?,?)", s.uid, JSON.stringify(cot), Date.now());
        return this.enviar(ws, { t: "cotacao", pedido: m.pedido, ...cot });
      }
      case "pedir": {
        const nao = this.impedimento(eu);
        if (nao) throw new Aviso(nao);
        if (this.corridaAtiva(s)) throw new Aviso("Você já tem uma corrida em andamento.");
        // O preço vem da cotação guardada aqui, nunca do navegador
        const c = this.sql("SELECT * FROM cotacoes WHERE passageiro = ? AND criado > ?", s.uid, Date.now() - ESPERA_MS)[0];
        const cot = c && JSON.parse(c.dados);
        if (!cot?.precos) throw new Aviso("O preço expirou. Escolha o destino de novo.");
        const categoria = lerCategoria(m.categoria);
        const { precos, ...dados } = cot;
        this.sql(
          `INSERT INTO corridas (id,passageiro,situacao,dados,preco,pagamento,codigo,criado,categoria,acompanhar)
           VALUES (?,?,'procurando',?,?,?,?,?,?,?)`,
          crypto.randomUUID(), s.uid, JSON.stringify(dados), precos[categoria], m.pagamento === "dinheiro" ? "dinheiro" : "pix",
          novoCodigo(), Date.now(), categoria, crypto.randomUUID(),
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
      case "avaliar":
        this.avaliar("nota", "passageiro", s, m);
        return this.atualizar(ws);
      case "favorito": {
        if (m.tipo !== "casa" && m.tipo !== "trabalho") return;
        const f = JSON.parse(eu.favoritos);
        if (m.lugar) f[m.tipo] = lerLugar(m.lugar);
        else delete f[m.tipo];
        this.sql("UPDATE pessoas SET favoritos=? WHERE id=?", JSON.stringify(f), s.uid);
        return this.atualizar(ws);
      }
    }
  }

  private avaliar(coluna: "nota" | "nota_passageiro", papel: "passageiro" | "motorista", s: Sessao, m: any) {
    const nota = Math.round(Number(m.nota));
    if (!(nota >= 1 && nota <= 5)) return;
    this.sql(
      `UPDATE corridas SET ${coluna}=? WHERE id=? AND ${papel}=? AND situacao='concluida' AND ${coluna} IS NULL`,
      nota, String(m.id), s.uid,
    );
  }

  // ---------- motorista ----------

  /** Caminho do carro até o passageiro, calculado uma vez por aceite. */
  private async rotaDeBusca(s: Sessao) {
    const c = this.corridaAtiva(s);
    if (c?.situacao !== "aceita" || !s.pos || JSON.parse(c.dados).busca) return;
    const { km, min, linha } = await calcularTrajeto(this.env, s.pos, JSON.parse(c.dados).de);
    // A corrida pode ter mudado enquanto o serviço de rotas respondia
    const ok = this.sql(
      "UPDATE corridas SET dados=json_set(dados,'$.busca',json(?)) WHERE id=? AND motorista=? AND situacao='aceita' RETURNING passageiro",
      JSON.stringify({ km, min, linha }), c.id, s.uid,
    )[0];
    if (ok) for (const { ws } of this.conexoes((x) => x.uid === s.uid || x.uid === ok.passageiro)) this.atualizar(ws);
  }

  private doMotorista(ws: WebSocket, s: Sessao, eu: Linha, m: any) {
    const c = this.corridaAtiva(s);
    switch (m.t) {
      case "online": {
        const nao = this.impedimento(eu);
        const sim = !!m.sim && (!nao || !!c);
        this.guardar(ws, { ...s, online: sim, teste: !!m.teste });
        this.atualizar(ws);
        this.atualizarQuemProcura();
        if (m.sim && !sim) throw new Aviso(nao!);
        return;
      }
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
        const nao = this.impedimento(eu);
        if (nao) throw new Aviso(nao);
        if (c) throw new Aviso("Termine a corrida atual primeiro.");
        if (!s.online) throw new Aviso("Fique disponível para aceitar corridas.");
        const pedido = this.sql("SELECT categoria FROM corridas WHERE id=?", String(m.id))[0];
        if (pedido && !s.teste && !atende(eu.categoria, pedido.categoria)) throw new Aviso("Esse pedido é de outra categoria.");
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
      case "avaliar":
        this.avaliar("nota_passageiro", "motorista", s, m);
        return this.atualizar(ws);
      case "cancelar":
        if (!c || c.situacao === "viagem") return;
        // Volta para a fila, com novo prazo, novo código e novo link
        this.sql("DELETE FROM mensagens WHERE corrida=?", c.id);
        this.sql(
          "UPDATE corridas SET situacao='procurando', motorista=NULL, dados=json_remove(dados,'$.busca'), tentativas=0, criado=?, codigo=?, acompanhar=? WHERE id=?",
          Date.now(), novoCodigo(), crypto.randomUUID(), c.id,
        );
        this.ctx.waitUntil(this.ctx.storage.setAlarm(Date.now() + ESPERA_MS + 1000));
        this.avisar(c.passageiro, "O motorista cancelou. Estamos procurando outro.");
        return this.atualizarTodos(c.passageiro);
    }
  }

  // ---------- administrador ----------

  private async doAdmin(ws: WebSocket, eu: Linha, m: any) {
    const alvo = this.pessoa(String(m.id ?? ""));
    switch (m.t) {
      case "aprovar":
        if (alvo?.papel !== "motorista") return;
        this.sql("UPDATE pessoas SET aprovado=? WHERE id=?", m.sim ? 1 : 0, alvo.id);
        this.avisar(alvo.id, m.sim ? "Seu cadastro foi aprovado. Você já pode dirigir." : "Sua aprovação foi retirada.");
        break;
      case "bloquear":
        if (!alvo || alvo.papel === "admin") return;
        this.sql("UPDATE pessoas SET bloqueado=? WHERE id=?", m.sim ? 1 : 0, alvo.id);
        break;
      case "novaSenha": {
        if (!alvo?.telefone || alvo.papel === "admin") throw new Aviso("Essa conta não tem celular cadastrado.");
        const senha = crypto.randomUUID().slice(0, 8);
        this.sql("UPDATE pessoas SET senha=? WHERE id=?", await criarSenha(senha), alvo.id);
        this.sql("DELETE FROM sessoes WHERE pessoa=?", alvo.id);
        this.desconectar(alvo.id);
        this.enviar(ws, { t: "novaSenha", nome: alvo.nome, senha });
        break;
      }
      case "cancelarCorrida": {
        const c = this.sql(
          `UPDATE corridas SET situacao='cancelada', fim=? WHERE id=? AND situacao IN ${ATIVAS} RETURNING passageiro, motorista`,
          Date.now(), String(m.id),
        )[0];
        if (!c) return;
        for (const id of [c.passageiro, c.motorista]) if (id) this.avisar(id, "O administrador cancelou a corrida.");
        return this.atualizarTodos(c.passageiro, c.motorista);
      }
      case "ajustes": {
        const v = (x: unknown, max: number) => {
          const n = Math.round(Number(x));
          if (!(n >= 0 && n <= max)) throw new Aviso("Confira os valores da tarifa.");
          return n;
        };
        this.gravarConfig("tarifa", JSON.stringify({ base: v(m.base, 10000), km: v(m.km, 5000), min: v(m.min, 5000), minima: v(m.minima, 20000) }));
        this.gravarConfig("aprovacao", m.aprovacao ? "1" : "0");
        this.enviar(ws, { t: "salvo" });
        break;
      }
      default:
        return;
    }
    // Quem perdeu o direito de dirigir sai da lista de disponíveis
    for (const { ws: w, s } of this.conexoes((x) => !!x.online)) {
      const p = this.pessoa(s.uid);
      if (p && this.impedimento(p) && !this.corridaAtiva(s)) this.guardar(w, { ...s, online: false });
    }
    if (alvo) for (const { ws: w } of this.conexoes((x) => x.uid === alvo.id)) this.atualizar(w);
    this.atualizarTodos();
    this.atualizarQuemProcura();
  }

  private painelAdmin() {
    const dia = this.inicioDoDia();
    const n = (q: string, ...v: any[]) => this.sql(q, ...v)[0];
    const online = new Set(this.conexoes((x) => !!x.online).map(({ s }) => s.uid));
    const pessoas = (papel: string) =>
      this.sql(
        `SELECT id,nome,telefone,carro,placa,categoria,aprovado,bloqueado,criado,
         (SELECT COUNT(*) FROM corridas c WHERE c.${papel}=pessoas.id AND situacao='concluida') corridas,
         (SELECT AVG(${papel === "motorista" ? "nota" : "nota_passageiro"}) FROM corridas c WHERE c.${papel}=pessoas.id) media
         FROM pessoas WHERE papel=? ORDER BY aprovado, criado DESC LIMIT 200`, papel,
      ).map((p) => ({ ...p, online: online.has(p.id) }));
    return {
      resumo: {
        online: online.size,
        andamento: n(`SELECT COUNT(*) n FROM corridas WHERE situacao IN ${ATIVAS}`).n,
        hoje: n("SELECT COUNT(*) n, COALESCE(SUM(preco),0) total FROM corridas WHERE situacao='concluida' AND fim>=?", dia),
        canceladas: n("SELECT COUNT(*) n FROM corridas WHERE situacao='cancelada' AND fim>=?", dia).n,
      },
      motoristas: pessoas("motorista"),
      passageiros: pessoas("passageiro"),
      corridas: this.sql(
        `SELECT c.id,c.situacao,c.preco,c.categoria,c.pagamento,c.criado,c.nota,p.nome passageiro,m.nome motorista,
         json_extract(c.dados,'$.de.nome') de, json_extract(c.dados,'$.para.nome') para
         FROM corridas c LEFT JOIN pessoas p ON p.id=c.passageiro LEFT JOIN pessoas m ON m.id=c.motorista
         ORDER BY c.criado DESC LIMIT 40`,
      ),
      ajustes: { ...this.tarifa(), aprovacao: this.config("aprovacao") === "1" },
    };
  }

  // ---------- estado enviado às telas ----------

  /** Meia-noite no horário de Brasília. */
  private inicioDoDia() {
    const fuso = 3 * 3_600_000;
    return Math.floor((Date.now() - fuso) / DIA_MS) * DIA_MS + fuso;
  }

  private corridaAtiva(s: Sessao): Linha | undefined {
    const campo = s.papel === "motorista" ? "motorista" : "passageiro";
    return this.sql(`SELECT * FROM corridas WHERE ${campo} = ? AND situacao IN ${ATIVAS} LIMIT 1`, s.uid)[0];
  }

  private avisar(uid: string, aviso: string) {
    for (const { ws } of this.conexoes((x) => x.uid === uid)) this.enviar(ws, { t: "aviso", texto: aviso });
  }

  /** Atualiza as pessoas envolvidas, os motoristas disponíveis e o painel. */
  private atualizarTodos(...uids: (string | null | undefined)[]) {
    for (const { ws } of this.conexoes((x) => uids.includes(x.uid) || !!x.online)) this.atualizar(ws);
    this.atualizarAdmins();
  }
  private atualizarAdmins() {
    for (const { ws } of this.conexoes((x) => x.papel === "admin")) this.atualizar(ws);
  }
  /** Passageiros esperando veem quantos motoristas podem atender. */
  private atualizarQuemProcura() {
    const uids = this.sql("SELECT passageiro FROM corridas WHERE situacao='procurando'").map((c) => c.passageiro);
    if (uids.length) for (const { ws } of this.conexoes((x) => uids.includes(x.uid))) this.atualizar(ws);
    this.atualizarAdmins();
  }

  private motoristasPerto(de: Ponto, categoria: Categoria): number {
    const aptos = this.conexoes((x) => !!x.online && !!x.pos && (!!x.teste || distanciaKm(x.pos, de) <= RAIO_KM));
    return new Set(
      aptos
        .filter(({ s }) => !this.corridaAtiva(s) && (s.teste || atende(this.pessoa(s.uid)?.categoria, categoria)))
        .map(({ s }) => s.uid),
    ).size;
  }

  private montar(c: Linha, papel: Papel) {
    const base = {
      id: c.id, situacao: c.situacao, preco: c.preco, pagamento: c.pagamento, categoria: c.categoria,
      nota: papel === "motorista" ? c.nota_passageiro : c.nota, criado: c.criado, ...JSON.parse(c.dados),
    };
    if (papel === "motorista") {
      const media = this.sql("SELECT AVG(nota_passageiro) m FROM corridas WHERE passageiro=?", c.passageiro)[0].m;
      return { ...base, passageiro: { nome: this.pessoa(c.passageiro)?.nome ?? "Passageiro", media } };
    }
    const d = this.pessoa(c.motorista);
    const media = d && this.sql("SELECT AVG(nota) m FROM corridas WHERE motorista=?", d.id)[0].m;
    return {
      ...base,
      codigo: c.codigo,
      acompanhar: c.acompanhar,
      carro: this.posicaoDe(c.motorista),
      motorista: d ? { nome: d.nome, carro: d.carro, placa: d.placa, pix: d.pix, media } : null,
    };
  }

  private atualizar(ws: WebSocket) {
    const s = this.sessao(ws);
    const p = this.pessoa(s.uid);
    if (!p || !s.papel) return;
    const papel = s.papel;
    const eu = {
      nome: p.nome, carro: p.carro, placa: p.placa, pix: p.pix, categoria: p.categoria, telefone: p.telefone,
      temSenha: !!p.senha, favoritos: JSON.parse(p.favoritos), impedimento: this.impedimento(p),
    };
    if (papel === "admin") return this.enviar(ws, { t: "estado", eu, ...this.painelAdmin() });

    const ativa = this.corridaAtiva(s);
    const historico = this.sql(
      `SELECT * FROM corridas WHERE ${papel}=? AND situacao='concluida' ORDER BY criado DESC LIMIT 20`, s.uid,
    ).map((c) => {
      const { linha, busca, acompanhar, ...resto } = this.montar(c, papel) as any;
      return resto;
    });
    const mensagens = ativa?.motorista
      ? this.sql("SELECT autor,texto,criado FROM mensagens WHERE corrida=? ORDER BY id", ativa.id)
      : [];
    const comum = { t: "estado", eu, corrida: ativa ? this.montar(ativa, papel) : null, historico, mensagens };

    if (papel === "passageiro") {
      const motoristas = ativa?.situacao === "procurando" ? this.motoristasPerto(JSON.parse(ativa.dados).de, ativa.categoria) : null;
      return this.enviar(ws, { ...comum, motoristas });
    }

    let ofertas: any[] = [];
    let longe = 0;
    if (s.online && s.pos && !ativa) {
      const todas = this.sql("SELECT * FROM corridas WHERE situacao='procurando' AND criado > ? ORDER BY criado LIMIT 50", Date.now() - ESPERA_MS)
        .filter((c) => s.teste || atende(p.categoria, c.categoria))
        .map((c) => {
          const { linha, ...r } = this.montar(c, "motorista") as any;
          return { ...r, ate: distanciaKm(s.pos!, r.de), resta: c.criado + ESPERA_MS - Date.now() };
        })
        .sort((a, b) => a.ate - b.ate);
      const alcance = todas.filter((o) => s.teste || o.ate <= RAIO_KM);
      longe = todas.length - alcance.length;
      ofertas = alcance.slice(0, 5);
    }
    const soma = (desde: number) =>
      this.sql("SELECT COUNT(*) n, COALESCE(SUM(preco),0) total FROM corridas WHERE motorista=? AND situacao='concluida' AND fim>=?", s.uid, desde)[0];
    const ganhos = {
      hoje: soma(this.inicioDoDia()), semana: soma(this.inicioDoDia() - 6 * DIA_MS), mes: soma(this.inicioDoDia() - 29 * DIA_MS),
      media: this.sql("SELECT AVG(nota) m FROM corridas WHERE motorista=?", s.uid)[0].m,
    };
    this.enviar(ws, { ...comum, online: !!s.online, ofertas, longe, ganhos });
  }

  // ---------- limpeza ----------

  async alarm() {
    const vencidas = this.sql(
      "UPDATE corridas SET situacao='cancelada', fim=? WHERE situacao='procurando' AND criado <= ? RETURNING passageiro",
      Date.now(), Date.now() - ESPERA_MS,
    );
    for (const v of vencidas) this.avisar(v.passageiro, "Nenhum motorista aceitou em 10 minutos. Tente de novo.");
    this.sql("DELETE FROM corridas WHERE situacao IN ('concluida','cancelada') AND criado < ?", Date.now() - GUARDAR_MS);
    this.sql("DELETE FROM mensagens WHERE corrida NOT IN (SELECT id FROM corridas)");
    this.sql("DELETE FROM falhas WHERE ate < ?", Date.now());
    if (vencidas.length) this.atualizarTodos(...vencidas.map((v) => v.passageiro));
    const prox = this.sql("SELECT MIN(criado) c FROM corridas WHERE situacao='procurando'")[0]?.c;
    const antiga = this.sql("SELECT MIN(criado) c FROM corridas")[0]?.c;
    if (prox) await this.ctx.storage.setAlarm(prox + ESPERA_MS + 1000);
    else if (antiga) await this.ctx.storage.setAlarm(antiga + GUARDAR_MS + 1000);
  }
}
