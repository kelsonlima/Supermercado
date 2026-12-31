# Paleta Delivery — Supermercado Paleta

Loja de delivery + painel de gestão, com catálogo no Firebase Firestore e pedidos/configurações no PostgreSQL.

```
paleta/
├── server.js            servidor (API + entrega dos arquivos do site)
├── db.js                conexão com o PostgreSQL, tabelas e dados iniciais (migração automática)
├── public/
│   ├── index.html, style.css, app.js     a loja e o painel
│   ├── rules.js         regras de preço, taxa, horário e pagamento (usado pela loja E pelo servidor)
│   └── privacidade.html política de privacidade (preencha os campos marcados)
├── scripts/             criar usuário, configurar admin, preparar catálogo, checar sintaxe
├── test/                testes automáticos (npm test)
├── Dockerfile, render.yaml   publicação
└── .env.example         modelo das configurações
```

## O que o sistema faz

- **Loja**: catálogo, carrinho, pagamento (Pix, cartão na entrega ou dinheiro), acompanhamento do pedido, consulta do pedido em outro aparelho (número + WhatsApp) e "Pedir de novo".
- **Entrega**: taxa por bairro, pedido mínimo, frete grátis acima de um valor e horários de entrega, tudo editável no painel. O servidor recalcula tudo; o navegador só mostra o resultado.
- **Pagamento**: o cliente só *declara* que pagou. O pedido fica como "Conferir pagamento" até a equipe clicar em **Confirmar pagamento recebido**. Só pagamento confirmado entra como "pago" no caixa.
- **Pedidos**: preparo, saída para entrega, entrega e **cancelamento** (com motivo; o estoque volta sozinho e o pedido sai dos relatórios). Há botão para avisar o cliente pelo WhatsApp em cada etapa.
- **Painel**: pedidos, relatórios financeiros, catálogo, estoque, GPS/gasolina do entregador, configurações e **usuários** (cada pessoa com o próprio login).

## 1. Criar o banco (grátis)

1. Crie uma conta em https://neon.tech e um projeto.
2. Copie a **connection string** (começa com `postgresql://`).

(Supabase, Render ou Railway também servem; qualquer PostgreSQL.)

## 2. Rodar no seu computador

Precisa do [Node.js 18+](https://nodejs.org) (recomendado 20 ou 22).

```bash
cd paleta
npm install
cp .env.example .env     # no Windows: copy .env.example .env
```

Abra o `.env` e preencha:

- `DATABASE_URL` — a string do banco.
- `SESSION_SECRET` — rode `node -e "console.log(require('crypto').randomBytes(48).toString('hex'))"` e cole o resultado.
- `ADMIN_USER` / `ADMIN_PASSWORD` — primeiro acesso do dono. **Escolha uma senha própria e forte** (mínimo 8 caracteres).
- `EMPRESA_USER` / `EMPRESA_PASSWORD` — login do atendimento (opcional).

```bash
npm start
```

Abra http://localhost:3000. Na primeira execução o sistema cria as tabelas, 34 produtos de exemplo e os usuários.
Essas variáveis de primeiro acesso só valem quando o banco **ainda não tem nenhum usuário**. Depois disso, gerencie as pessoas pelo painel (**Administrativo → Usuários e permissões**) e apague as senhas do `.env`.

> O Live Server do VS Code **não serve**: o site precisa do servidor Node (`npm start`).

### Esqueci a senha do dono

Com o `.env` preenchido (`DATABASE_URL`, `ADMIN_USER`, `ADMIN_PASSWORD` novos):

```bash
npm run configurar-admin
```

Ou crie/atualize qualquer usuário:

```bash
npm run create-user -- maria SenhaForte123 company
npm run create-user -- joao OutraSenha456 owner
```

- `owner` — dono: vê financeiro, relatórios e usuários.
- `company` — atendimento: pedidos, catálogo, estoque e configurações.

## 3. Publicar na internet

### Render (mais simples)

1. Suba a pasta para um repositório no GitHub (o `.gitignore` já deixa o `.env` de fora).
2. No https://render.com: **New → Blueprint** e escolha o repositório: o arquivo `render.yaml` já traz as configurações (build, start, `/healthz`).
3. Preencha as variáveis marcadas como secretas: `DATABASE_URL`, `ADMIN_USER`, `ADMIN_PASSWORD`. O `SESSION_SECRET` o Render gera sozinho.
4. O endereço `https://...onrender.com` é o link da loja e do painel.

No plano grátis o servidor "dorme" quando fica parado e a primeira visita demora alguns segundos. Os dados ficam no banco, então nada se perde.

### Vercel

1. Importe o repositório na Vercel.
2. Faça um novo deploy. A Vercel publica os arquivos de `public/` como site estático.
3. Não é necessário configurar `DATABASE_URL`, `SESSION_SECRET` ou outras variáveis de autenticação.

O catálogo público lê a coleção `products` do Firestore. As regras de acesso estão em `firestore.rules`; publique-as no projeto Firebase antes de usar o catálogo. As imagens são servidas como arquivos estáticos pelo Vercel, sem ativar Firebase Storage.

A implantação executa `npm run preparar-imagens`, que extrai os arquivos `product-images-*.tar.gz` para `public/images/produtos`. Para importar o CSV ao Firestore usando uma sessão autenticada no Google Cloud Shell:

```bash
npm ci --omit=dev
npm run preparar-imagens
npm run importar-firestore-produtos -- --dry-run
npm run importar-firestore-produtos
```

O importador usa as credenciais ADC do Cloud Shell, cria apenas documentos ausentes e interrompe se encontrar dados conflitantes. Não coloque chaves de conta de serviço no repositório.

### Docker (qualquer servidor)

```bash
docker build -t paleta .
docker run -p 3000:3000 --env-file .env -e NODE_ENV=production paleta
```

Em produção use sempre **HTTPS** (Render e similares já entregam).

## Primeiros passos no painel

1. **Loja e comunicação → WhatsApp, Pix, entrega e senha**: confira o WhatsApp e a chave Pix, cadastre os bairros e as taxas, o pedido mínimo e os horários.
2. **Administrativo → Usuários e permissões**: crie um login para cada pessoa e troque a senha inicial.
3. Abra `public/privacidade.html`, preencha os campos marcados em amarelo e apague o aviso de modelo (peça revisão ao contador/advogado).
4. Faça um pedido de teste, confirme o pagamento, cancele e veja o estoque voltar.

## O que o painel faz além do básico

- **Atenção agora** (Resumo do site): pedidos novos, Pix para conferir, devoluções pendentes e produtos com estoque baixo.
- **Relatórios com todo o histórico**: totais e ranking de produtos são calculados no banco (não só nos últimos 1.000 pedidos). O fechamento do dia funciona para qualquer data.
- **Reembolso**: ao cancelar um pedido que o cliente já pagou (ou disse que pagou), ele fica com “Devolver R$ …” até você marcar como devolvido. Enquanto isso o pedido não pode ser excluído.
- **Imprimir comanda**: botão em cada pedido (papel de 80 mm ou folha comum).
- **Exportar CSV** (Configurações): pedidos por período e produtos. Serve de cópia de segurança e abre no Excel/Planilhas.
- **Histórico de ações** (Administrativo, só dono): quem entrou, cancelou, mudou preço, mexeu em estoque, trocou senha etc.
- **LGPD** (Configurações, só dono): remova os dados pessoais de um pedido entregue/cancelado, ou defina um prazo (a partir de 6 meses) para o sistema remover sozinho nome, telefone e endereço de pedidos antigos. Valores e itens continuam nos relatórios.
- **Loja aberta**: o botão ABERTO/FECHADO do topo mostra aberto das 6h às 20h (horário de Fortaleza). O horário de **entrega** é outro e se edita em Configurações.

## Desenvolvimento e qualidade

```bash
npm run check    # confere a sintaxe de todos os arquivos .js
npm test         # regras de negócio + testes de integração (a parte com banco só roda se TEST_DATABASE_URL existir)
npm run ci       # os dois juntos (é o que o GitHub Actions roda a cada push)
npm run test:e2e # teste de tela no navegador (precisa de Playwright; não faz parte do npm test)
```

**Testes com PostgreSQL de verdade**: crie um banco **só para teste** e rode

```bash
TEST_DATABASE_URL=postgres://usuario:senha@localhost:5432/paleta_test npm test
```

Ele sobe o servidor, cria produtos/pedidos e confere login, estoque, cancelamento, reembolso, LGPD, CSV, sessões e histórico. **Nunca aponte para o banco da loja.** No GitHub o CI já cria esse banco sozinho.

As regras de preço, taxa, horário e pagamento ficam em `public/rules.js` e são usadas pela loja e pelo servidor: mude em um lugar só e rode `npm test`.

## Segurança: troque as chaves se elas já circularam

Se o arquivo `.env` ou a senha do banco já foi enviado por e-mail, chat ou ZIP:

1. **Banco (Neon)**: no painel do Neon, *Roles → Reset password* e cole a nova `DATABASE_URL` no `.env` (e no Render, se publicou lá).
2. **`SESSION_SECRET`**: gere outra com `node -e "console.log(require('crypto').randomBytes(48).toString('hex'))"`. Todos os logins caem uma vez (é esperado).
3. **Senha do dono**: troque em *Loja e comunicação → senha*. Trocar a senha também derruba as outras sessões abertas daquele usuário.

## Pontos de atenção

- **Perfil `company`**: a tela esconde os relatórios financeiros, mas a API ainda entrega a lista de pedidos para ele (precisa dela para atender). Use `owner` só para quem pode ver o financeiro.
- **Avisos ao cliente** abrem o WhatsApp com a mensagem pronta (envio manual). Envio automático exigiria a API oficial do WhatsApp.
- **Pix**: o sistema não consulta o banco. Confira o comprovante e só então confirme o pagamento (Pix automático exige conta em um provedor de pagamentos).
- **Dados pessoais (LGPD)**: preencha a política de privacidade e defina o prazo de guarda em Configurações.
- **Fotos de produtos** vêm de endereços HTTPS e aparecem na loja. Se o site de origem sair do ar, a foto some e o emoji aparece no lugar.
- **Backup**: o plano gratuito do Neon guarda poucos dias de histórico. Exporte os CSVs de tempos em tempos.

## Catálogo e importação em massa

O catálogo agora aceita marca, SKU/código, URL HTTPS de imagem e disponibilidade. A atualização do banco é aditiva: produtos já existentes são preservados.

No painel, abra **Catálogo de produtos**:
1. Clique em **Modelo CSV** e use o arquivo como referência.
2. Preencha a planilha e salve como CSV UTF-8.
3. Clique em **Importar planilha**. O sistema aceita até 5.000 linhas por importação.
4. Se houver SKU, ele funciona como identificador: um SKU já cadastrado atualiza o produto existente; um SKU novo cria outro produto. Sem SKU, a linha cria um novo produto.

Colunas aceitas: `nome;preco;unidade;categoria;marca;sku;imagem_url;emoji;ativo`.
- Preço vazio ou `0` fica como **Preço a definir** e o produto não pode ser comprado até o preço ser atualizado.
- `ativo` pode ser `sim` ou `não`.
- A imagem deve ser um endereço HTTPS direto e você precisa ter direito de utilizá-la.
- Categorias reconhecidas: Mercearia, Hortifruti, Bebidas, Limpeza, Frios e laticínios, Açougue, Carnes e peixes, Biscoitos e chocolates, Padaria e confeitaria, Congelados, Bebê, Pet shop, Bazar e utilidades, Higiene e beleza. Categoria não reconhecida entra como Mercearia.

Se o painel recusar um arquivo por tamanho, divida a planilha em partes de até 5.000 linhas (o arquivo `importacao/produtos-10mil-prontos-para-importar.csv` tem 10 mil linhas, todas com preço 0 e inativas: é só a estrutura, os preços precisam ser preenchidos).

**Importante:** a importação cria a estrutura para milhares de produtos, mas não inventa uma base comercial real. Para carregar 5.000 itens corretos, forneça uma planilha de fornecedor/ERP ou catálogo autorizado com nomes, códigos, preços e imagens.

## Preparar catálogo de referência (opcional)

O projeto inclui um preparador que baixa o CSV público do repositório
[Madhushanudeshike/Sri-lankan-Product-list](https://github.com/Madhushanudeshike/Sri-lankan-Product-list)
e converte os registros para o formato de importação do Paleta.

Dentro da pasta `paleta`, execute:

```bash
npm run preparar-catalogo
```

O script cria a pasta `catalogo-importacao` com arquivos CSV de até 5.000 linhas,
compatíveis com **Catálogo de produtos → Importar CSV** no painel administrativo.
O script não acessa nem altera o banco de dados.

Regras de segurança da preparação:
- preços ficam em `0` e produtos ficam inativos;
- não são inventados códigos de barras: o campo SKU recebe um identificador de origem
  `SL-xxxxx`, que serve apenas para evitar duplicações em novas importações;
- nomes repetidos e linhas que parecem ser apenas marcas/categorias são filtrados;
- categorias são estimadas por palavras-chave e podem precisar de revisão;
- os dados são de um catálogo do Sri Lanka, não um cadastro brasileiro validado;
- imagens e preços não são fornecidos pela base.

No painel, importe uma parte por vez. Produtos sem preço aparecem como indisponíveis
e não podem ser comprados. Defina preço, revise nome/categoria e substitua as imagens
antes de ativar cada item.

**Não publique os produtos importados sem revisão.** A base contém itens e marcas
que podem não ser comercializados no Brasil. O preparador é uma forma de acelerar
o cadastro, não uma validação comercial ou fiscal.


## Estoque (painel → Produtos e Serviços → Estoque)

- Cada produto pode ter o **controle de estoque ligado ou desligado**. Desligado (padrão), ele continua sempre à venda, como antes.
- Ligado, a loja **baixa o estoque sozinha a cada pedido**, recusa pedido maior que o saldo e mostra **"Esgotado"** quando zerar.
- **Movimentar**: entrada (chegou mercadoria), saída (perda/vencimento) ou contagem (define o saldo exato). Movimentar já liga o controle do produto.
- **Controle**: liga/desliga o controle e define o **estoque mínimo** (aparece como "Estoque baixo").
- A aba tem busca, filtro por situação e o histórico das últimas movimentações (inclusive as vendas online).
- Se um pedido for **cancelado** no painel, o estoque dele **volta sozinho** (aparece como "Estorno" no histórico). Só pedidos cancelados podem ser excluídos.
- O banco é atualizado automaticamente ao iniciar (colunas e tabela novas; nada é apagado).

## GPS e gasolina (painel → Atendimentos & Delivery → GPS e gasolina)

- Em **Veículo e gasolina**, informe o preço do litro e o consumo (km por litro). Os valores iniciais (R$ 6,20 e 12 km/L) são só um ponto de partida.
- No celular do entregador, abra o painel, toque em **Iniciar percurso** e mantenha a tela ligada. O sistema mede a distância pelo GPS, mostra o trajeto e calcula litros e gasto em tempo real.
- Ao **Finalizar**, informe quantas entregas foram feitas e salve. O painel mostra o gasto por dia, últimos 7 dias, mês, gasto por entrega e um gráfico de 14 dias.
- Dia sem GPS? Use **Lançar km manualmente**.
- O custo de cada percurso guarda o preço e o consumo da época: mudar a gasolina depois não altera o histórico.
- O GPS do navegador **só funciona em https:// (o link publicado) ou em localhost**. Se o percurso for interrompido (recarregar a página, celular reiniciar), ele volta **pausado** com a distância já medida.
- Leituras com sinal fraco (mais de 50 m de imprecisão), "tremedeira" com o veículo parado e saltos impossíveis de GPS são ignorados. A distância é a real percorrida; o gasto é uma estimativa, pois depende do consumo real do veículo.

## Imagens de produtos (manifesto autorizado)

O projeto inclui `scripts/importar-imagens-produtos.js` para baixar imagens de URLs diretas HTTPS que você tenha autorização para utilizar. O script não faz scraping do Pão de Açúcar, não acessa APIs privadas e não contorna bloqueios. Ele só processa as categorias Mercearia, Bebidas, Limpeza, Higiene e beleza, Carnes e peixes, e Biscoitos e chocolates.

1. Obtenha do fornecedor/fabricante ou de um catálogo com licença compatível um CSV com cabeçalho `sku;imagem_url` (ou `nome;imagem_url`).
2. Salve o manifesto, por exemplo em `importacao/manifesto-imagens.csv`.
3. Na pasta `paleta`, execute `npm run importar-imagens -- importacao/manifesto-imagens.csv`.
4. O script grava os arquivos em `public/images/produtos/` e cria `importacao/produtos-com-imagens.csv`, preservando os demais campos do catálogo. Revise o resultado e importe esse CSV pelo painel.

Formatos aceitos: JPEG, PNG, WebP e AVIF; até 8 MB por imagem. URLs precisam ser HTTPS. O arquivo de exemplo `importacao/MODELO-manifesto-imagens.csv` é apenas ilustrativo e deve ser substituído por URLs reais autorizadas.
