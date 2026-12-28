# ocorrencias-viarias
Sistema de denúncia de buracos - Presidente Prudente

Site estático (`index.html` = `ocorrencias_viarias.html`) com Firebase Firestore + Auth e mapa Leaflet, e um programa pequeno no Cloudflare ([`worker/index.js`](worker/index.js)) que recebe as fotos, limita os envios e entrega a lista pública.

## Como os dados ficam guardados

| Coleção | O que tem | Quem lê | Quem grava |
|---|---|---|---|
| `fila/{id}` | denúncias à espera de aprovação, com os mesmos campos | só a equipe | público só **cria**, com campos validados e selo; aprovar e recusar só a equipe |
| `ocorrencias/{id}` | aprovadas: tipo, local, fotos, status, descrição (**sem dados pessoais**) | todos | só a equipe |
| `denunciantes/{id}` | nome, telefone, e-mail de quem denunciou (mesmo `id` da ocorrência) | só a equipe | público cria junto com a denúncia; denúncia anônima não grava nada |
| `notasEquipe/{id}` | observações internas | só a equipe | só a equipe |
| `config/selo` | segredo do selo (campo `segredo`) | ninguém pelo site; só as regras | **só pelo console** |
| `equipe/{uid}` | lista de quem é da equipe | o próprio usuário | **só pelo console** |

As regras ficam em [`firestore.rules`](firestore.rules). O CPF deixou de ser coletado.

No Cloudflare ficam as fotos (R2, `ocorrencias-viarias`), uma cópia da lista pública e a contagem de envios (D1, `ocorrencias-viarias`; do endereço de internet só fica um resumo, por até 2 dias).

## Aprovação antes de publicar
A denúncia do público entra em `fila` e só aparece no site depois que a equipe aprova. Com a conta da equipe, o número na aba **Ocorrências** mostra quantas esperam; o filtro **Para aprovar** lista só elas. **Aprovar e publicar** passa a denúncia para `ocorrencias`; **Recusar e apagar** exclui a denúncia, os dados pessoais e as fotos. O que a própria equipe denuncia é publicado direto.

**Corrigir posição**, no painel de uma ocorrência ou denúncia em análise, muda só o local e o endereço; protocolo, data, fotos e situação ficam como estavam.

Não há aviso por e-mail ou no celular: é preciso abrir o site. Quem consulta pelo protocolo não distingue uma denúncia em análise de uma recusada.

### Avaliação das fotos por IA
Quando a equipe abre o site, cada denúncia da fila que ainda não foi avaliada tem as fotos analisadas pela IA do Cloudflare (`/api/avaliar-fotos`, modelo em `MODELO`, em `worker/index.js`). O resultado fica em `fila/{id}.avaliacaoIA` e aparece como **Foto parece ok** ou **Foto suspeita**. Ele só orienta: a IA não aprova nem recusa, e some quando a denúncia é aprovada.

A pergunta feita é se a foto mostra uma via, não se há buraco. Cada foto gasta cerca de 4 dos 10.000 créditos grátis por dia (medido em 24/12/2026). Se a cota acabar ou a IA falhar, a denúncia fica sem etiqueta e a aprovação funciona normalmente.

## Proteção contra envios em massa
- Toda denúncia do público passa por `/api/envio`, que limita a 12 por hora e 40 por dia por conexão, e 400 por dia no total (`LIMITES` em `worker/index.js`). A equipe logada não tem limite.
- O servidor devolve um **selo** que vale só para aquela denúncia com aquelas fotos. As regras do Firestore recusam denúncia sem selo, então não adianta gravar direto no banco.
- Limite conhecido: não há verificação "não sou robô". Um ataque vindo de muitas conexões diferentes ainda passa até o teto diário.

## Leitura do banco
O público recebe a lista de `/api/ocorrencias`, renovada no máximo uma vez por minuto e só com o que mudou. O que a equipe altera aparece para o público em até um minuto. A equipe logada lê direto do Firestore, em tempo real.

## Visitantes do site
Com a conta da equipe, a tela **Ocorrências** mostra quantos aparelhos visitaram o site hoje, nos últimos 7 e nos últimos 30 dias, separados em celular e computador. O dia vira à meia-noite de Brasília.

- **Anônimo:** o navegador guarda só a data da última visita e a informa uma vez por dia. O banco guarda apenas totais (tabela `visitas`, em `worker/uso.sql`), sem código de identificação nem endereço de internet.
- **Não conta:** aparelho que já entrou como equipe, robôs conhecidos, endereços de prévia e navegador que não guarda dados.
- **É uma estimativa:** a mesma pessoa no celular e no computador conta duas vezes, e quem limpa os dados do navegador ou usa janela anônima conta de novo. Quem quiser inflar o número de propósito consegue.

Mudou `worker/uso.sql`? Antes de publicar, rode `npx wrangler@4.151.1 d1 execute ocorrencias-viarias --remote --file worker/uso.sql`.

## Zoom na foto
Na foto ampliada: roda do mouse, pinça no celular, dois toques ou as teclas `+` e `-`, até 8 vezes. Arrastar move a foto. Tocar no fundo, no × ou em Esc fecha.

## Quantidades na legenda
Os números da legenda contam os pinos que estão no mapa e acompanham os filtros. Uma ocorrência resolvida entra só em **Resolvida**, não no tipo dela. Para a equipe, as denúncias em análise também contam.

## Fundo do mapa
Ruas do OpenStreetMap (padrão), satélite da Esri ou Google híbrido, pelos botões no canto do mapa. O Google usa um endereço não oficial, sem autorização e sem garantia: pode parar a qualquer momento. Se parar, o site volta sozinho para o satélite; para retirar a opção, apague `google` de `NOMES_FUNDO` e `FUNDOS` em `index.html`. O crédito precisa continuar visível. O OpenStreetMap é mantido por doações e não garante serviço para uso pesado: se o site crescer muito, contrate um provedor de mapas.

## Implantação (fazer nesta ordem)

### 1. Ativar o login da equipe
1. [Firebase Console](https://console.firebase.google.com/project/ocorrencias-viarias/authentication) → **Authentication** → *Primeiros passos* → *Método de login* → ative **E-mail/senha**.
2. Recomendado: em **Authentication → Configurações → Ações do usuário**, desmarque **Ativar criação (inscrição)**. Assim só você cria contas. Mesmo sem isso, quem criar conta sozinho não vira equipe (passo 2).

### 2. Criar os usuários da equipe
Para cada pessoa:
1. **Authentication → Usuários → Adicionar usuário**: informe o e-mail e uma senha inicial. Copie o **UID** que aparece na lista.
2. **Firestore Database → Iniciar coleção** (ou abra a coleção `equipe`): ID da coleção `equipe`, **ID do documento = o UID copiado**, campo `nome` (string) com o nome da pessoa.

Para tirar alguém da equipe, apague o documento `equipe/{uid}` (e, se quiser, o usuário em Authentication).
Para trocar a senha: Authentication → Usuários → ⋮ → *Redefinir senha*.

### 3. Publicar o site
O site oficial fica no Cloudflare: <https://ocorrencias.ariascartografia.com.br>. O merge na `main` **não** o atualiza; depois do merge, na pasta do repositório (branch `main`), rode:
```powershell
.\publicar.ps1
```
O endereço antigo do GitHub Pages só redireciona para o novo; ele publica a branch `gh-pages`, que não deve ser apagada.

**Aplicativo no celular:** o site pode ser instalado (`manifest.webmanifest` e `icons/`). No Android, pelo botão **Instalar** ou pelo menu do Chrome; no iPhone, em Compartilhar → *Adicionar à Tela de Início*. Precisa de internet para funcionar.

**Câmera e rota:** no celular e no tablet, **Tirar foto** abre a câmera direto (`capture` no campo de arquivo) e a galeria fica em **Escolher da galeria**; no computador há só **Escolher foto**. **Navegar** usa o link oficial do Google Maps (`urlRota` em `index.html`): abre o aplicativo no celular e o site no computador.

**Local junto com a foto:** ao tirar a foto pela câmera, o site marca o local sozinho com a posição do momento em que a pessoa tocou em **Tirar foto** (`localDaFoto` em `index.html`). Se não houver uma posição recente e boa, ou se a câmera ficar aberta por mais de 30 s, usa a posição ao voltar da câmera. Não muda um local já marcado e não vale para fotos da galeria nem no computador.

**Ícones:** o site usa uma fonte reduzida (`icons/ti.woff2`) só com os ícones que aparecem nele. Ao usar um ícone novo, rode `python ferramentas/gerar-icones.py` (instruções no próprio arquivo) e faça o commit.

### 4. Publicar as regras do Firestore
Publique as regras **depois** que o site novo estiver no ar. As regras recusam o formato antigo de envio (com CPF no documento), então quem estiver com a página velha aberta precisa recarregar.

Opção A, pelo console: **Firestore Database → Regras**, cole o conteúdo de `firestore.rules` e clique em **Publicar**.

Opção B, pela linha de comando (Node.js instalado), na pasta do repositório:
```bash
npx firebase-tools login
npx firebase-tools deploy --only firestore:rules --project ocorrencias-viarias
```

### 5. Migrar as denúncias antigas (uma vez só)
As ocorrências gravadas antes desta versão têm nome, CPF, telefone e e-mail **dentro do documento público**. As regras não conseguem esconder só alguns campos, então esses dados continuam públicos até serem migrados:

1. Abra o site, clique em **Equipe** no menu e entre.
2. Vá em **Ocorrências**. Aparece o aviso *"N ocorrência(s) antigas ainda têm dados pessoais…"*. Clique em **Migrar agora**.
3. Nome, telefone e e-mail vão para `denunciantes`, a observação vai para `notasEquipe`, e o CPF é apagado. Em denúncias que estavam marcadas como anônimas, os dados pessoais são descartados.

### 6. Ligar o selo (uma vez só)
1. Rode `.\ferramentas\criar-segredo.ps1`. Ele cria o segredo, publica o site com ele e o copia para a área de transferência.
2. No Firestore, crie a coleção `config`, documento `selo`, campo `segredo` (string), e cole o valor.
3. Publique as regras (passo 4).

Entre o passo 1 e o 3, as denúncias são recusadas. Para trocar o segredo, repita os passos 1 e 2.

## Fotos antigas
As fotos anteriores à etapa 3 continuam no ImgBB e não são apagadas junto com a ocorrência. A chave do ImgBB saiu do código, mas segue no histórico do GitHub: desative-a em <https://api.imgbb.com/>.

## Testes (local, sem tocar na produção)
Exigem Node.js 18+ e Java 21+ (para o emulador do Firebase).

Testes automáticos das regras:
```bash
cd tests && npm install && npm test
```

Para testar o site completo contra o emulador:
```bash
cd tests && npx firebase emulators:start --only firestore,auth --project ocorrencias-viarias
```
Em outro terminal:
```bash
cd tests && node seed-emulador.mjs
```
```powershell
.\tests\local.ps1
```
Depois abra <http://127.0.0.1:8787/?emulador>. O banco, o login, as fotos e a contagem são todos locais. O login de teste da equipe está em `tests/seed-emulador.mjs`.
