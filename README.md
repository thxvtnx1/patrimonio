# Patrimônio

Aplicação web de controle de carteira financeira pessoal. Permite cadastrar instituições e ativos, acompanhar aportes e resgates, consultar a composição patrimonial e simular metas.

## Tecnologias

- HTML, CSS e JavaScript.
- Firebase Authentication para autenticação.
- Cloud Firestore para persistência.
- Motor de cálculos independente em `calc.js`.
- Testes automatizados com Node.js, sem dependências externas.

## Executar localmente

O projeto é estático e carrega os módulos Firebase por CDN. Abra a pasta por um servidor HTTP local (não use `file://`).

Com a extensão Live Server do VS Code, clique com o botão direito em `index.html` e escolha **Open with Live Server**.

Para validar a lógica financeira e os scripts embutidos no HTML:

```bash
npm run validate
```

O projeto não exige dependências npm para esses testes. O workflow do GitHub Actions executa as mesmas verificações em Pull Requests para `main`.

## Publicar as regras do Firestore

O arquivo `firestore.rules` precisa ser publicado no projeto Firebase para que as validações tenham efeito. Depois de selecionar o projeto correto no Firebase CLI (por exemplo, com `firebase use --add`), execute:

```bash
firebase deploy --only firestore:rules
```

A conexão do app com Auth/Firestore deve usar o mesmo projeto. As regras do repositório não passam a valer apenas por fazer commit; a publicação no Firebase é uma etapa operacional separada.

## Persistência e segurança

Cada carteira fica em `wallets/{uid}`. As regras do Firestore autorizam o usuário autenticado a ler e alterar apenas o documento cujo identificador corresponde ao próprio UID. As regras validam o formato de nível superior, tipos e limites de quantidade/tamanho; não substituem validação de domínio no cliente nem auditoria de cada evento em um serviço confiável.

A configuração Firebase presente no cliente (incluindo `apiKey`) é identificador público do projeto, não uma senha. A proteção efetiva depende das regras do Firestore, dos domínios autorizados no Firebase Authentication e das restrições de API no Google Cloud.

As gravações agora usam transações do Firestore e uma revisão incremental. Se outra sessão modificar a carteira desde a última leitura, a gravação é recusada em vez de substituir silenciosamente os dados remotos. As regras também exigem que toda atualização incremente a revisão em uma unidade. O usuário deve recarregar a carteira para resolver o conflito.

## Motor financeiro

O saldo bruto é reconstruído por um livro cronológico de eventos:

- Aportes criam lotes de principal.
- Rendimentos são registrados em centavos inteiros.
- Resgates consomem lotes e calculam imposto sobre a parcela de ganho realizada.
- Estornos são eventos compensatórios; o evento original não é apagado.
- Rendimentos automáticos são idempotentes e guardam a taxa usada no dia, permitindo recompor o livro após movimentações retroativas sem aplicar a taxa atual ao passado.

O rendimento diário é sempre bruto. IR e IOF não são subtraídos diariamente: são estimados por lote na posição líquida e apurados sobre o ganho no resgate. A classificação tributária do lote fica registrada na abertura, para que uma mudança futura nas configurações do ativo não altere retroativamente o tratamento de lotes existentes.

### Migração de carteiras antigas

Na primeira abertura de uma carteira legada, cada saldo atual é transformado em um lote de abertura na data de corte registrada no documento. O histórico antigo de movimentações continua disponível para consulta e estatísticas, mas o sistema **não inventa** custo de aquisição, ganhos ou datas de aplicações anteriores que não estejam comprovados.

Por isso, o valor líquido estimado pode mudar em relação ao modelo antigo: ele passa a considerar apenas os ganhos registrados após a migração. Faça um backup JSON antes da primeira abertura na versão migrada.

### Premissas e limites dos cálculos

- A apropriação usa dias úteis e uma convenção de 252 dias úteis por ano.
- A taxa CDI é um parâmetro configurado pelo usuário; ela não é buscada automaticamente em uma fonte oficial.
- A tributação regressiva e o IOF são aproximações para aplicações tributáveis compatíveis com esse modelo. Produtos com regras próprias, come-cotas, carência, taxas, crédito privado, fundos, renda variável ou tributação especial exigem modelagem específica.
- O modo líquido representa uma estimativa do valor após os tributos modelados se a posição fosse liquidada na data de referência. Não é extrato bancário, informe fiscal ou cálculo oficial de imposto.
- As projeções são cenários indicativos, não promessa de retorno. A projeção de crescimento não deve ser tratada como valor líquido garantido.
- O livro de eventos ainda é armazenado no documento da carteira. O Firestore limita cada documento a 1 MiB; carteiras com muitos ativos e anos de apropriação diária precisarão migrar os eventos para uma subcoleção ou armazenamento segmentado antes de atingir esse limite.

## Backups

Use a função de exportação JSON antes de atualizações importantes. O arquivo contém a configuração da carteira, as movimentações e o livro de eventos. A importação valida e reconstrói o estado antes de aceitar a substituição; se falhar, a carteira aberta é restaurada.

## Segurança operacional

Nunca publique chaves privadas, service-account JSON ou credenciais administrativas no frontend. Se uma credencial administrativa tiver sido exposta anteriormente, revogue-a e gere outra. A chave pública Firebase `apiKey` não substitui as regras de segurança.
