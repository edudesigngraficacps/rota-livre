# Rota Livre

Corridas em tempo real, de código aberto, para o navegador. O passageiro pede, o motorista aceita e os dois se veem no mapa. O pagamento em Pix ou dinheiro vai direto ao motorista.

## Testar no computador

Precisa do [Node.js](https://nodejs.org) 22 ou mais novo.

```bash
npm install
npm run dev
```

1. Abra http://localhost:8787/passageiro em uma janela do Chrome.
2. Abra http://localhost:8787/motorista?teste em **outra janela, lado a lado**. O Chrome desacelera abas escondidas.
3. No motorista, faça o cadastro e toque em **Ficar disponível**. No modo de teste o carro recebe pedidos de qualquer distância.
4. Peça a corrida, aceite, toque em **Cheguei ao local** e digite o código que aparece para o passageiro.

O `?teste` faz o carro andar sozinho. Sem ele, o app usa a localização real e só mostra pedidos a até 15 km.

## O que o app faz

- **Passageiro:** busca de endereço ou toque no mapa, preço por categoria (Econômico, Conforto, Moto), Pix ou dinheiro, casa, trabalho e destinos recentes, motorista no mapa em tempo real, código de embarque, chat, link para acompanhar a viagem, emergência, avaliação e histórico.
- **Motorista:** pedidos por distância e categoria, chat, navegação externa, ganhos de hoje, 7 e 30 dias, avaliação do passageiro.
- **Administrador (`/admin`):** aprovar e bloquear, corridas ao vivo, cancelar corrida, tarifa, senha nova para quem esqueceu.
- **Conta:** celular e senha, em qualquer aparelho. O número não é verificado por SMS.

## Criar o administrador

Defina o segredo `ADMIN_CODIGO` (`npx wrangler secret put ADMIN_CODIGO`, ou no arquivo `.dev.vars` para testar no computador) e abra `/admin`. O código serve só para criar o primeiro administrador de cada praça. Depois disso, motoristas novos precisam de aprovação.

Perdeu a senha do painel? Defina um `ADMIN_CODIGO` novo e use **Esqueci a senha** em `/admin`. Cada código vale uma vez.

## Publicar no Cloudflare

1. Suba esta pasta para um repositório no GitHub.
2. No painel do Cloudflare, crie uma aplicação em Workers e importe o repositório.
3. Mantenha o nome `rota-livre` e use `npx wrangler deploy` como comando de publicação.

Depois disso, cada envio para a branch principal publica de novo. O banco é criado sozinho e não há chaves para configurar.

## Ajustar

- **Tarifa:** no painel `/admin`. Os valores iniciais ficam em `TARIFA_*`, no `wrangler.jsonc`, em centavos.
- **Cidades ou grupos separados:** use `?praca=campinas` nas duas páginas. Cada praça tem cadastros e corridas próprios.
- **Mapas:** `BUSCA_URL` e `ROTAS_URL` em `wrangler.jsonc`.

## Limites dos serviços gratuitos

| Serviço | Uso | Limite |
|---|---|---|
| Cloudflare | Site, servidor e banco | 100 mil requisições por dia |
| OpenFreeMap | Mapa | Sem limite, sem garantia de disponibilidade |
| Photon (komoot) | Endereços | Uso moderado; excesso é bloqueado |
| OSRM (demonstração) | Rotas | Uso não comercial, 1 pedido por segundo |

**Para uso comercial, troque o OSRM** por um servidor próprio ou um serviço pago. Se ele não responder, o app estima a distância pela linha reta e avisa o passageiro.

## O que falta antes de transportar pessoas de verdade

- Conferir identidade, CNH e veículo. O painel aprova o motorista, mas não recebe documentos.
- Verificar o celular por SMS, que é um serviço pago.
- Limite de pedidos por pessoa, contra abuso.
- Canal de suporte.
- Política de privacidade (LGPD) e regras do município para transporte por aplicativo.

As corridas são apagadas depois de 90 dias, e cada pessoa pode apagar os próprios dados.

## Código

- `src/praca.ts`: corridas, motoristas e tempo real (Durable Object com SQLite)
- `src/geo.ts`: endereços, rotas e preço
- `public/`: telas, sem etapa de build

Licença MIT. Mapas © OpenStreetMap. Bibliotecas em `public/vendor` mantêm as próprias licenças.
