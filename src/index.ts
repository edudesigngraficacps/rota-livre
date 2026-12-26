import { buscar, enderecoDe, Env, lerPonto } from "./geo";
export { Praca } from "./praca";

export default {
  async fetch(req: Request, env: Env): Promise<Response> {
    const url = new URL(req.url);
    const ponto = lerPonto({ lat: url.searchParams.get("lat"), lng: url.searchParams.get("lng") });

    if (url.pathname === "/ws") {
      if (req.headers.get("Upgrade") !== "websocket") return new Response("Use WebSocket", { status: 426 });
      // Cada praça (cidade ou grupo) é independente das outras
      const praca = (url.searchParams.get("praca") || "principal").toLowerCase();
      if (!/^[a-z0-9-]{1,40}$/.test(praca)) return new Response("Praça inválida", { status: 400 });
      return env.PRACA.getByName(praca).fetch(req);
    }
    try {
      if (url.pathname === "/api/acompanhar") {
        const praca = (url.searchParams.get("praca") || "principal").toLowerCase();
        const chave = url.searchParams.get("c") ?? "";
        if (!/^[a-z0-9-]{1,40}$/.test(praca) || !/^[0-9a-f-]{36}$/.test(chave)) return Response.json(null);
        return Response.json(await env.PRACA.getByName(praca).acompanhar(chave), { headers: { "Cache-Control": "no-store" } });
      }
      if (url.pathname === "/api/buscar") {
        const q = (url.searchParams.get("q") ?? "").trim().slice(0, 120);
        return Response.json(q.length < 3 ? [] : await buscar(env, q, ponto));
      }
      if (url.pathname === "/api/endereco" && ponto) return Response.json(await enderecoDe(env, ponto));
    } catch (e) {
      console.error(e);
      return Response.json({ erro: "A busca de endereços não respondeu." }, { status: 502 });
    }
    return Response.json({ erro: "Não encontrado" }, { status: 404 });
  },
} satisfies ExportedHandler<Env>;
