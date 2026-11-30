-- W34 — Assistant RAG: páginas de ajuda do app do candidato (REQ-7.x).
-- Next free number after 25_w34_kb_metadata_indexes.sql (24 não existe; 10_ e 23_
-- já estão compartilhados por dois arquivos e a ordem aplicada é lexical).
--
-- O que este arquivo faz:
--   1. cria "AssistantPaginas", a fonte das páginas indexadas no RAG;
--   2. semeia uma página por tela/fluxo do PWA (o texto é escrito para o
--      assistente, nomeando os rótulos reais da interface);
--   3. cria o índice de `metadata->>'doc_type'`, usado pelo sync dos documentos
--      de página/FAQ/curso a cada 15 minutos.
--
-- Quem consome: `AssistantDocumentosService` (backend) lê esta tabela, monta um
-- documento por linha (`source_id` = `pagina-<slug>`, `doc_type` = `pagina`) e
-- envia ao webhook `kb-ingest` só quando o texto mudou. Sem o backend rodando, o
-- arquivo é inerte.
--
-- CONTEÚDO É VERSIONADO: uma migration já aplicada nunca roda de novo (ledger
-- `public.schema_migrations`), então o `ON CONFLICT (slug) DO UPDATE` abaixo só
-- serve para execução manual/bootstrap em banco novo. Para corrigir a redação de
-- uma página em produção, escreva a migration 28 com o novo texto — o sync
-- detecta o hash diferente e reindexa sozinho.

CREATE TABLE IF NOT EXISTS "AssistantPaginas" (
  "slug"          VARCHAR(80) PRIMARY KEY,
  "titulo"        VARCHAR(255) NOT NULL,
  "rota"          VARCHAR(255) NOT NULL,
  "conteudo"      TEXT NOT NULL,
  "ordem"         INT NOT NULL DEFAULT 0,
  "ativo"         BOOLEAN NOT NULL DEFAULT TRUE,
  "criado_em"     TIMESTAMP NOT NULL DEFAULT NOW(),
  "atualizado_em" TIMESTAMP NOT NULL DEFAULT NOW()
);

COMMENT ON TABLE "AssistantPaginas" IS
  'REQ-7.x: telas/fluxos do app do candidato indexados no RAG. Uma linha = um documento (`source_id` = pagina-<slug>). Sem UI de admin: o texto muda por migration.';
COMMENT ON COLUMN "AssistantPaginas"."rota" IS
  'Vira `source_url` na citação da resposta. O app é uma SPA em `/`: só `/impugnacao` e `/offline` são URLs reais; `/inscricoes`, `/docs` e `/minhas-contestoes` são deep links que o app reconhece; as demais telas usam `/`.';
COMMENT ON COLUMN "AssistantPaginas"."conteudo" IS
  'Texto indexado (o titulo entra junto, na montagem do documento). Escreva para o assistente: nomeie abas, botões e passos como aparecem na tela.';
COMMENT ON COLUMN "AssistantPaginas"."ativo" IS
  'FALSE remove o documento do índice na próxima passagem do sync.';

-- Índice do filtro por tipo. Sem ele, cada passagem do sync (15 min) varre a
-- tabela de vetores inteira, que também guarda os chunks dos editais.
CREATE INDEX IF NOT EXISTS idx_psi_kb_doc_type
  ON public.psi_knowledge_base ((metadata->>'doc_type'));

INSERT INTO "AssistantPaginas" ("slug", "titulo", "rota", "conteudo", "ordem", "ativo")
SELECT v.slug, v.titulo, v.rota, v.conteudo, v.ordem, TRUE
FROM (
  VALUES
    (
      'visao-geral',
      'Visão geral do app do candidato',
      '/',
      'O PSI — Processos Seletivos IFB é o aplicativo do candidato. A barra inferior tem quatro abas: Início, Inscrições, Avisos e Perfil. Na aba Início ficam os cursos disponíveis, os filtros de busca e os atalhos Minhas Inscrições, Enviar Documentos e Ajuda Rápida. O botão flutuante Abrir Assistente Virtual abre o chat do assistente em qualquer tela. Regra do sistema: o candidato pode ter apenas uma inscrição ativa por edital (um curso); para trocar de curso é preciso cancelar a inscrição atual enquanto a fase de Inscrição estiver aberta. A lista de cursos e a ficha do processo são públicas (sem login); enviar inscrição, ver inscrições e enviar documentos exigem login.',
      1
    ),
    (
      'login-cadastro',
      'Entrar ou criar conta',
      '/',
      'A conta é criada e acessada na aba Perfil, que mostra duas abas: Entrar e Criar conta. Em Entrar, informe CPF ou e-mail e a senha e toque em Entrar — isso é necessário para se inscrever, ver Minhas Inscrições e enviar documentos. Em Criar conta, preencha nome completo, CPF, e-mail, senha, data de nascimento e telefone e toque em Criar conta e entrar. Com a conta ativa, o Perfil exibe Candidato autenticado e o menu Meus Dados, Preferência de Avisos, Central de Ajuda, Privacidade / LGPD, Minhas Inscrições e Documentos Enviados; Sair da Conta fica no fim da tela.',
      2
    ),
    (
      'buscar-cursos',
      'Buscar cursos e processos abertos',
      '/',
      'Para procurar um curso, abra a aba Início e use a seção Cursos disponíveis: o campo Buscar curso, campus, área…, o filtro Processo / edital (opção Todos os processos), o filtro Campus (Todos os campi) e os chips de tipo Todos, Técnico, Superior e Médio. Cada cartão mostra curso, processo, campus, turno, número de vagas e prazo. O botão Ver todos abre a tela Processos Abertos, com os cursos que estão com inscrições abertas. Quando nenhum curso atende aos filtros, o app responde Nenhum curso encontrado com estes filtros. Navegar e buscar cursos não exige login.',
      3
    ),
    (
      'ficha-processo',
      'Ficha do processo (tela do edital)',
      '/',
      'A ficha do processo abre ao tocar em um curso e reúne os dados da oferta (curso, processo, campus, turno, vagas e área) e a tabela de cronograma, com as colunas Data e Etapa — publicação do edital, período de inscrições, recurso, resultado e matrícula. O botão INSCREVER-SE só aparece quando as inscrições estão abertas; se estiverem encerradas, o app mostra Inscrições encerradas para esta oferta. Se o candidato já tem inscrição em andamento, aparecem Acompanhar Inscrição e Enviar documentos; se o resultado já saiu, aparece Ver Resultado Completo. Quando o edital prevê contestação, a ficha também oferece Impugnar edital (público) e Apresentar recurso / justificativa.',
      4
    ),
    (
      'inscricao',
      'Fazer a inscrição (formulário)',
      '/',
      'Para se inscrever, abra o curso pretendido, entre na conta e toque em INSCREVER-SE. O formulário tem as etapas Dados Pessoais, Cotas, Socioeconômico e Revisão, nessa ordem, e uma etapa Foto PPI inserida logo depois de Cotas quando a modalidade escolhida exige a foto. O cabeçalho mostra o nome da etapa e o contador de passos; use Voltar e Continuar para navegar e Confirmar Inscrição na última etapa, que só habilita depois de marcar Li e concordo com o edital e com a política de privacidade do IFB. Na etapa Revisão há o resumo da inscrição (curso, nome, CPF, e-mail, escola de origem, modalidade e dados socioeconômicos). Lembre-se: é permitida apenas uma inscrição ativa por edital.',
      5
    ),
    (
      'cotas-e-ppi',
      'Cotas e foto PPI (heteroidentificação)',
      '/',
      'Na etapa Cotas do formulário, o candidato informa primeiro a escola de origem (Escola Pública ou Escola Privada) e depois a modalidade: Preto, Pardo ou Indígena (PPI), Pessoa com Deficiência (PcD), Renda Familiar Baixa ou Ampla Concorrência. Quem escolhe PPI passa pela etapa Foto PPI, que começa com o aviso de privacidade (LGPD) e o botão Entendi e Concordo; a captura pede Centralize seu rosto na moldura, com boa iluminação, expressão neutra e rosto centralizado, e permite Repetir antes de seguir. A foto é enviada junto com a inscrição e não há classificação automática: a heteroidentificação é feita por comissão. A cota de renda familiar baixa leva ao formulário socioeconômico na etapa seguinte.',
      6
    ),
    (
      'socioeconomico',
      'Formulário socioeconômico (renda)',
      '/',
      'A etapa Socioeconômico só se aplica a quem escolheu a cota de Renda Familiar Baixa; para as outras modalidades o app informa que o formulário não se aplica e libera a ida para a Revisão. Quem se enquadra informa a Faixa de renda familiar e o Número de pessoas na residência. Se o gestor ainda não configurou as faixas de salário mínimo, a inscrição continua permitida e fica marcada como Documentação Pendente até a configuração. No resumo da Revisão, esses dados aparecem na linha Socioeconômico.',
      7
    ),
    (
      'meus-dados',
      'Meus Dados (dados pessoais e endereço)',
      '/',
      'Meus Dados fica no menu da aba Perfil e guarda o que é reaproveitado nas inscrições. Em Dados pessoais, o candidato edita nome completo, data de nascimento e telefone (CPF e e-mail aparecem somente para leitura); em Endereço, informa CEP, logradouro, número, complemento, bairro, cidade e estado. O botão Salvar Meus Dados confirma a alteração e o app avisa que inscrições já enviadas não são alteradas. A mesma tela tem a seção Documentos da conta, onde cada tipo base aceita um arquivo por vez (Substituir, Enviar ou Remover); esses arquivos podem ser reutilizados em inscrições futuras pelo botão Reutilizar, que cria uma cópia na inscrição sem manter vínculo com a conta.',
      8
    ),
    (
      'documentos-envio',
      'Enviar documentos',
      '/docs',
      'O envio de documentos acontece na tela Envio de Documentos, aberta pelo atalho Enviar Documentos (Início) ou pelo botão Enviar documentos na inscrição. Ela lista os documentos exigidos para aquela inscrição, marcando os obrigatórios, com o progresso (enviados sobre total) e o aviso de quantos ainda faltam. Cada item oferece Arquivo, para escolher um JPG, PNG ou PDF de até 5MB, ou Tirar Foto; quando o mesmo tipo já existe nos Meus Dados, o app oferece Reutilizar. Se o candidato estiver sem internet, o envio entra em uma fila offline e sincroniza quando a rede volta. O botão Finalizar Envio só habilita quando todos os obrigatórios foram enviados. Documentos devem estar em boa iluminação, sem rasuras e com todos os cantos visíveis.',
      9
    ),
    (
      'minhas-inscricoes',
      'Minhas Inscrições, protocolo e cancelamento',
      '/inscricoes',
      'A aba Inscrições mostra Minhas Inscrições: o curso e o campus, o número do protocolo, a data da inscrição, a situação e a linha de etapas Inscrição, Análise de Documentos, Classificação, Homologação e Matrícula, com a etapa atual marcada como Em andamento. Quem não está logado vê o aviso Login necessário com o botão Ir para Perfil / Entrar; quem nunca se inscreveu vê Nenhuma inscrição ativa e o botão Ver cursos. Nesta tela ficam também Baixar comprovante (PDF), que gera o comprovante da inscrição, e Cancelar inscrição, que pede confirmação e só é permitido enquanto a fase de inscrição está aberta. Abaixo, a seção Inscrições Anteriores guarda o histórico, e o botão Nova Inscrição volta para a escolha de curso.',
      10
    ),
    (
      'resultado',
      'Resultado, classificação e matrícula',
      '/inscricoes',
      'Não existe uma tela separada de resultado: o andamento aparece em Minhas Inscrições, na linha de etapas, em que Classificação significa sorteio ou nota do ENEM e Homologação significa resultado final, além da etiqueta de situação da candidatura (por exemplo Em Análise, Em Andamento, Aprovado ou Reprovado). Na ficha do processo, quando o resultado já foi publicado, o botão Ver Resultado Completo leva aos detalhes e o app recomenda consultar as datas de matrícula no edital. Prazos, critérios de desempate e documentos de matrícula são definidos no edital do processo, e a data de cada etapa está no cronograma da ficha do processo.',
      11
    ),
    (
      'avisos',
      'Avisos e notificações',
      '/',
      'A aba Avisos reúne as notificações do processo: alterações de cronograma, comunicados do gestor e resultado de contestação. A tela mostra o contador de avisos não lidos, o botão Marcar todas e a lista; tocar em um aviso o marca como lido e abre a tela relacionada (inscrições, documentos ou contestações). Quando não há nada, o app mostra Nenhum aviso por enquanto. Avisos oficiais são aqueles que o candidato não deve perder: eles aparecem mesmo com o aviso silenciado, conforme a Preferência de Avisos.',
      12
    ),
    (
      'preferencias-avisos',
      'Preferência de Avisos',
      '/',
      'A tela Preferência de Avisos, no menu da aba Perfil, tem as opções Silenciar e-mail, Silenciar push e Silenciar leitura de avisos oficiais. Avisos oficiais incluem alterações de cronograma e comunicados do processo. A opção de push depende do navegador e da permissão do dispositivo: se não houver suporte ou permissão, o app avisa que as notificações push estão indisponíveis naquele aparelho ou que a permissão foi negada, e o candidato deve liberá-la nas configurações do navegador.',
      13
    ),
    (
      'contestar',
      'Apresentar recurso ou justificativa',
      '/',
      'Quando o edital prevê contestação e a janela está aberta, a ficha do processo mostra o botão Apresentar recurso / justificativa. O formulário pede o Tipo (Recurso ou Justificativa), o Texto com a argumentação e, opcionalmente, um Anexo de até 5MB em PDF, JPG ou PNG. O envio é confirmado com o número da contestação e a situação inicial. Se a janela já fechou, o app informa que o recurso ou justificativa está indisponível no momento. As respostas e o andamento ficam em Minhas contestações.',
      14
    ),
    (
      'minhas-contestoes',
      'Minhas contestações',
      '/minhas-contestoes',
      'A tela Minhas contestações lista tudo o que o candidato enviou, com número, tipo, situação e data. As situações possíveis são Enviada, Em análise, Deferida e Indeferida. Ao abrir uma contestação, o app mostra o Histórico de respostas com as manifestações da comissão e o anexo enviado. Quando não há nada, aparece Nenhuma contestação enviada. O candidato é avisado da resposta também pela aba Avisos.',
      15
    ),
    (
      'impugnacao',
      'Impugnar o edital (público, sem login)',
      '/impugnacao',
      'A impugnação do edital é pública e não exige login. Ela é aberta pelo link Impugnar edital (público) na ficha do processo, que leva à página /impugnacao com o edital na URL, ou pelo endereço direto com ?edital=ID. O formulário pede Nome, E-mail, o Fundamento da impugnação e, opcionalmente, um anexo em PDF, JPEG ou PNG de até 5MB; também é possível enviar pelo cliente de e-mail usando o modelo do edital. A impugnação só é aceita durante a etapa prevista no cronograma: fora dela o app informa que a janela está fechada ou que a impugnação está indisponível.',
      16
    ),
    (
      'central-ajuda',
      'Central de Ajuda',
      '/',
      'A Central de Ajuda, no menu da aba Perfil, reúne as Perguntas frequentes (por exemplo: como me inscrever, onde enviar documentos, como funciona o sorteio e qual é o prazo) e os contatos do IFB, incluindo o canal da Reitoria para assuntos de LGPD e remoção de dados. Cada pergunta abre a resposta em um acordeão. No fim da tela, o botão Falar com o assistente abre o chat, que é o mesmo assistente virtual disponível no botão flutuante de qualquer tela.',
      17
    ),
    (
      'lgpd',
      'Privacidade e LGPD',
      '/',
      'A tela Privacidade / LGPD, no menu da aba Perfil, explica o tratamento de dados conforme a Lei 13.709/2018, incluindo o uso da foto de heteroidentificação. A seção Remoção de dados indica o canal da Reitoria do IFB (reitoria@ifb.edu.br) para pedidos de exclusão de dados pessoais. O mesmo aviso de privacidade aparece antes da captura da foto PPI no formulário de inscrição, com os itens por que a foto é coletada, como os dados são usados e quais são os direitos do titular.',
      18
    ),
    (
      'offline',
      'Usar o app sem internet',
      '/offline',
      'O app do candidato funciona parcialmente sem conexão. A página /offline avisa que o candidato está sem conexão no momento e que o shell do aplicativo continua disponível. Documentos enviados sem rede entram em uma fila local; a tela de Envio de Documentos mostra quantos itens aguardam sincronização e o app envia tudo automaticamente quando a internet volta. Se o envio automático falhar, o candidato pode repetir pelo botão Arquivo na lista de documentos.',
      19
    ),
    (
      'assistente',
      'Falar com o assistente virtual',
      '/',
      'O assistente virtual fica no botão flutuante Abrir Assistente Virtual, presente em todas as telas, e também no botão Falar com o assistente da Central de Ajuda. O chat abre com uma saudação e sugere perguntas frequentes; o candidato pode digitar a dúvida no campo Digite sua dúvida… e enviar. O assistente responde com base no conteúdo dos editais, nas orientações do app e nas perguntas frequentes publicadas, e cita a fonte usada. Se a resposta falhar, o app pede para tentar novamente em instantes.',
      20
    )
) AS v(slug, titulo, rota, conteudo, ordem)
ON CONFLICT ("slug") DO UPDATE SET
  "titulo" = EXCLUDED."titulo",
  "rota" = EXCLUDED."rota",
  "conteudo" = EXCLUDED."conteudo",
  "ordem" = EXCLUDED."ordem",
  "ativo" = TRUE,
  "atualizado_em" = NOW();
