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

## Publicar no Cloudflare

1. Suba esta pasta para um repositório no GitHub.
2. No painel do Cloudflare, crie uma aplicação em Workers e importe o repositório.
3. Mantenha o nome `rota-livre` e use `npx wrangler deploy` como comando de publicação.

Depois disso, cada envio para a branch principal publica de novo. O banco é criado sozinho e não há chaves para configurar.

## Ajustar

- **Tarifa:** `TARIFA_*` em `wrangler.jsonc`, em centavos.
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

- Verificar identidade, CNH e veículo. Hoje qualquer pessoa pode se cadastrar.
- Login recuperável. Hoje o cadastro fica no navegador: limpar os dados do site perde o acesso.
- Limite de pedidos por pessoa, contra abuso.
- Botão de emergência e canal de suporte.
- Política de privacidade (LGPD) e regras do município para transporte por aplicativo.

As corridas são apagadas depois de 90 dias, e cada pessoa pode apagar os próprios dados.

## Código

- `src/praca.ts`: corridas, motoristas e tempo real (Durable Object com SQLite)
- `src/geo.ts`: endereços, rotas e preço
- `public/`: telas, sem etapa de build

Licença MIT. Mapas © OpenStreetMap. Bibliotecas em `public/vendor` mantêm as próprias licenças.
