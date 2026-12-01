import { createClient } from '@supabase/supabase-js';

const DEFAULT_SUPABASE_URL = 'https://bppbyymrgzlrdzsqltma.supabase.co';
const DEFAULT_SUPABASE_KEY = 'sb_publishable_g9ruJLtA1z7-iNmDmJdmHQ_k_qyuoAb';

const DIAS_ORDEM = ['SEG', 'TER', 'QUA', 'QUI', 'SEX', 'SAB', 'DOM'] as const;
const TIPOS_ORDEM = ['CAFE_MANHA', 'LANCHE_MANHA', 'ALMOCO', 'LANCHE_TARDE', 'JANTAR'] as const;

const TIPO_LABEL: Record<string, string> = {
  CAFE_MANHA: 'Café da manhã',
  LANCHE_MANHA: 'Lanche da manhã',
  ALMOCO: 'Almoço',
  LANCHE_TARDE: 'Lanche da tarde',
  JANTAR: 'Jantar',
};

const TIPO_HORARIO: Record<string, string> = {
  CAFE_MANHA: '07:00',
  LANCHE_MANHA: '10:00',
  ALMOCO: '12:30',
  LANCHE_TARDE: '16:00',
  JANTAR: '19:30',
};

const DIA_LABEL: Record<string, string> = {
  SEG: 'Segunda',
  TER: 'Terça',
  QUA: 'Quarta',
  QUI: 'Quinta',
  SEX: 'Sexta',
  SAB: 'Sábado',
  DOM: 'Domingo',
};

function sanitize(text?: string | null): string {
  return (text || '').replace(/<[^>]*>/g, '').trim();
}

function normalizeGeminiKey(raw?: string): string {
  return (raw || '')
    .trim()
    .replace(/^['"]+|['"]+$/g, '')
    .replace(/^GEMINI_API_KEY\s*=\s*/i, '')
    .replace(/\s+/g, '');
}

function marmitaSegura(m: any, perfil: any): boolean {
  if (!perfil) return true;
  const alergias: string[] = Array.isArray(perfil.alergias) ? perfil.alergias : [];
  const restricoes: string[] = Array.isArray(perfil.restricoes) ? perfil.restricoes : [];
  const alergenos: string[] = Array.isArray(m.alergenos) ? m.alergenos : [];

  const bloqueados = new Set<string>(alergias.map((a) => a.toLowerCase()));
  for (const r of restricoes) {
    const n = r.toLowerCase();
    if (n.includes('lactose')) bloqueados.add('lactose');
    if (n.includes('gluten') || n.includes('glúten')) bloqueados.add('gluten');
    if (n.includes('amendoim')) bloqueados.add('amendoim');
    if (n.includes('castanha')) bloqueados.add('castanhas');
    if (n.includes('peixe') || n.includes('frutos_do_mar')) bloqueados.add('peixe');
    if (n.includes('soja')) bloqueados.add('soja');
    if (n.includes('ovo')) bloqueados.add('ovo');
  }

  if (restricoes.some((r) => r.toLowerCase() === 'vegano') && m.categoria !== 'VEGANA') {
    return false;
  }
  return !alergenos.some((a) => bloqueados.has(a.toLowerCase()));
}

function mapMarmita(row: any) {
  return {
    id: Number(row.id_marmita),
    nome: row.nome,
    descricao: row.descricao,
    imagemUrl: row.imagem_url,
    altText: row.alt_text,
    categoria: row.categoria,
    tipoSugerido: row.tipo_sugerido || 'ALMOCO',
    pesoGramas: Number(row.peso_gramas ?? 350),
    tempoPreparoMin: Number(row.tempo_preparo_min ?? 5),
    ingredientes: row.ingredientes,
    alergenos: Array.isArray(row.alergenos) ? row.alergenos : [],
    kcal: Number(row.kcal),
    proteinaG: Number(row.proteina_g),
    carboG: Number(row.carbo_g),
    gorduraG: Number(row.gordura_g),
    fibraG: Number(row.fibra_g ?? 5),
    precoAvulso: Number(row.preco_avulso),
    disponivel: Boolean(row.disponivel),
  };
}

function extrairDiaETipo(texto: string): { dia?: string; tipo?: string } {
  const q = texto.toLowerCase();
  let dia: string | undefined;
  if (q.includes('segunda')) dia = 'SEG';
  else if (q.includes('terça') || q.includes('terca')) dia = 'TER';
  else if (q.includes('quarta')) dia = 'QUA';
  else if (q.includes('quinta')) dia = 'QUI';
  else if (q.includes('sexta')) dia = 'SEX';
  else if (q.includes('sábado') || q.includes('sabado')) dia = 'SAB';
  else if (q.includes('domingo')) dia = 'DOM';

  let tipo: string | undefined;
  if (q.includes('café') || q.includes('cafe')) tipo = 'CAFE_MANHA';
  else if (q.includes('lanche da manhã') || q.includes('lanche da manha')) tipo = 'LANCHE_MANHA';
  else if (q.includes('almoço') || q.includes('almoco')) tipo = 'ALMOCO';
  else if (q.includes('lanche')) tipo = 'LANCHE_TARDE';
  else if (q.includes('jantar') || q.includes('janta')) tipo = 'JANTAR';

  return { dia, tipo };
}

function pontuarMarmita(m: any, q: string): number {
  let score = 0;
  const texto = `${m.nome} ${m.ingredientes} ${m.descricao}`.toLowerCase();
  if (q.includes('lanche') && (m.tipo_sugerido === 'LANCHE_TARDE' || m.tipo_sugerido === 'LANCHE_MANHA')) score += 10;
  if ((q.includes('café') || q.includes('cafe') || q.includes('manhã')) && m.tipo_sugerido === 'CAFE_MANHA') score += 10;
  if ((q.includes('almoço') || q.includes('almoco')) && m.tipo_sugerido === 'ALMOCO') score += 8;
  if ((q.includes('jantar') || q.includes('janta')) && m.tipo_sugerido === 'JANTAR') score += 9;
  if (q.includes('frango') && texto.includes('frango')) score += 8;
  if ((q.includes('salmão') || q.includes('salmao') || q.includes('peixe') || q.includes('tilápia')) && (texto.includes('salmão') || texto.includes('tilápia'))) score += 8;
  if ((q.includes('carne') || q.includes('patinho')) && (texto.includes('patinho') || texto.includes('carne'))) score += 8;
  if ((q.includes('vegano') || q.includes('vegana') || q.includes('planta')) && m.categoria === 'VEGANA') score += 10;
  if (q.includes('low carb') && m.categoria === 'LOW_CARB') score += 9;
  if ((q.includes('poucas calorias') || q.includes('leve') || q.includes('emagrec') || q.includes('secar')) && Number(m.kcal) <= 360) score += 7;
  if ((q.includes('proteína') || q.includes('proteina') || q.includes('hipertrofia') || q.includes('massa')) && Number(m.proteina_g) >= 32) score += 7;
  if (q.includes('arroz') && texto.includes('arroz')) score += 5;
  if ((q.includes('abóbora') || q.includes('abobora')) && texto.includes('abóbora')) score += 8;
  if (q.includes('quinoa') && texto.includes('quinoa')) score += 7;
  return score;
}

async function callGeminiJson(apiKey: string, systemPrompt: string, contents: any[]): Promise<any | null> {
  const preferredModel = (process.env.GEMINI_MODEL || '').trim();
  const models = [preferredModel, 'gemini-2.5-flash', 'gemini-2.0-flash'].filter(Boolean);
  const isVertexExpress = apiKey.startsWith('AQ.');

  for (const model of models) {
    try {
      const url = isVertexExpress
        ? `https://aiplatform.googleapis.com/v1/publishers/google/models/${encodeURIComponent(model)}:generateContent`
        : `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`;

      const resp = await fetch(url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-goog-api-key': apiKey,
        },
        body: JSON.stringify({
          systemInstruction: { parts: [{ text: systemPrompt }] },
          contents,
          generationConfig: {
            temperature: 0.65,
            responseMimeType: 'application/json',
          },
        }),
      });
      if (!resp.ok) continue;
      const data = await resp.json();
      const rawText = data?.candidates?.[0]?.content?.parts?.[0]?.text || '';
      if (!rawText) continue;
      const cleaned = rawText.replace(/^```json\s*/i, '').replace(/```$/i, '').trim();
      return JSON.parse(cleaned);
    } catch {
      continue;
    }
  }
  return null;
}

function mondayIso(): string {
  const now = new Date();
  const day = now.getDay();
  const diff = day === 0 ? -6 : 1 - day;
  const mon = new Date(now.getFullYear(), now.getMonth(), now.getDate() + diff);
  return mon.toISOString().split('T')[0];
}

export default async function handler(req: any, res: any) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Authorization, Content-Type');

  if (req.method === 'OPTIONS') return res.status(200).end();
  if (req.method !== 'POST') return res.status(405).json({ error: 'Método não permitido.' });

  try {
    const authHeader = req.headers?.authorization || req.headers?.Authorization || '';
    if (!authHeader.startsWith('Bearer ')) {
      return res.status(401).json({ error: 'Faça login novamente para conversar com a Mila.' });
    }
    const jwt = authHeader.replace('Bearer ', '').trim();

    const supabaseUrl = (process.env.VITE_SUPABASE_URL || process.env.SUPABASE_URL || DEFAULT_SUPABASE_URL).trim();
    const supabaseKey = (
      process.env.VITE_SUPABASE_PUBLISHABLE_KEY ||
      process.env.SUPABASE_ANON_KEY ||
      DEFAULT_SUPABASE_KEY
    ).trim();
    const geminiKey = normalizeGeminiKey(process.env.GEMINI_API_KEY);

    const sb = createClient(supabaseUrl, supabaseKey, {
      auth: { persistSession: false },
      global: { headers: { Authorization: `Bearer ${jwt}` } },
    });

    const { data: userData, error: userErr } = await sb.auth.getUser(jwt);
    if (userErr || !userData?.user) {
      return res.status(401).json({ error: 'Sua sessão expirou. Faça login novamente.' });
    }
    const user = userData.user;
    const body = typeof req.body === 'string' ? JSON.parse(req.body || '{}') : req.body || {};
    const action = body.action || 'chat';

    // Carrega contexto completo do usuário (perfil, marmitas seguras, cardápio atual)
    const [{ data: usuarioRow }, { data: perfil }, { data: todasMarmitas }, { data: cardapioAtual }] =
      await Promise.all([
        sb.from('usuario').select('nome').eq('id_usuario', user.id).maybeSingle(),
        sb.from('perfil_nutricional').select('*').eq('id_cliente', user.id).maybeSingle(),
        sb.from('marmita').select('*').eq('disponivel', true).order('id_marmita', { ascending: true }),
        sb
          .from('cardapio_planejado')
          .select('*, cardapio_item(*, marmita(id_marmita, nome, kcal, proteina_g))')
          .eq('id_cliente', user.id)
          .order('semana_referencia', { ascending: false })
          .limit(1)
          .maybeSingle(),
      ]);

    const primeiroNome = (usuarioRow?.nome || 'Assinante').split(' ')[0];
    const catalogoSeguro = (todasMarmitas || []).filter((m: any) => marmitaSegura(m, perfil));
    const seguroPorId = new Map<number, any>(catalogoSeguro.map((m: any) => [Number(m.id_marmita), m]));

    // =========================================================================
    // ACTION A: OTIMIZAR PLANO SEMANAL COM GEMINI (respeitando alergias + travas)
    // =========================================================================
    if (action === 'optimize_plan') {
      const { data: ativa } = await sb
        .from('assinatura')
        .select('id_assinatura')
        .eq('id_cliente', user.id)
        .eq('status', 'ATIVA')
        .limit(1);

      if (!ativa || ativa.length === 0) {
        return res.status(402).json({
          error: 'Assine um plano semanal ou mensal para a Mila montar seu cardápio personalizado.',
        });
      }
      if (catalogoSeguro.length === 0) {
        return res.status(422).json({
          error: 'Nenhuma marmita disponível compatível com suas restrições alimentares.',
        });
      }

      let cardapio = cardapioAtual;
      if (!cardapio) {
        const { data: created, error: cErr } = await sb
          .from('cardapio_planejado')
          .insert({
            id_cliente: user.id,
            semana_referencia: mondayIso(),
            status_aprovacao: 'GERADO_IA',
          })
          .select('*, cardapio_item(*)')
          .single();
        if (cErr) return res.status(400).json({ error: cErr.message });
        cardapio = created;
      }

      const itensExistentes: any[] = cardapio.cardapio_item || [];
      const travadosSet = new Set(
        itensExistentes.filter((i) => i.travado_nutri).map((i) => `${i.dia_semana}_${i.tipo_refeicao}`)
      );

      let planoGemini: Record<string, Record<string, number>> | null = null;
      if (geminiKey) {
        const catalogoTexto = catalogoSeguro
          .map(
            (m: any) =>
              `ID ${m.id_marmita}: ${m.nome} | Tipo:${m.tipo_sugerido} | Cat:${m.categoria} | ${m.kcal}kcal | P:${m.proteina_g}g C:${m.carbo_g}g G:${m.gordura_g}g`
          )
          .join('\n');

        const prompt = `Você é a Mila, nutricionista virtual do MYMita. Monte um cardápio semanal (SEG a DOM) variado e equilibrado usando APENAS os IDs do catálogo seguro abaixo, buscando aproximar a meta diária do cliente (${perfil?.meta_kcal || 1800} kcal/dia, ${perfil?.meta_proteina_g || 120}g proteína/dia, objetivo ${perfil?.objetivo || 'SAUDE'}). Evite repetir o mesmo prato principal em dias seguidos.
Retorne JSON estrito no formato:
{"plano":{"SEG":{"CAFE_MANHA":1,"LANCHE_MANHA":2,"ALMOCO":3,"LANCHE_TARDE":10,"JANTAR":4}, ... para SEG, TER, QUA, QUI, SEX, SAB, DOM}}

Catálogo seguro:
${catalogoTexto}`;

        const aiResult = await callGeminiJson(geminiKey, prompt, [
          { role: 'user', parts: [{ text: 'Gere o cardápio semanal otimizado em JSON.' }] },
        ]);
        if (aiResult?.plano && typeof aiResult.plano === 'object') {
          planoGemini = aiResult.plano;
        }
      }

      await sb
        .from('cardapio_item')
        .delete()
        .eq('id_cardapio', cardapio.id_cardapio)
        .eq('travado_nutri', false);

      const cafes = catalogoSeguro.filter((m: any) => m.tipo_sugerido === 'CAFE_MANHA');
      const lanches = catalogoSeguro.filter(
        (m: any) => m.tipo_sugerido === 'LANCHE_MANHA' || m.tipo_sugerido === 'LANCHE_TARDE'
      );
      const principais = catalogoSeguro.filter(
        (m: any) => m.tipo_sugerido === 'ALMOCO' || m.tipo_sugerido === 'JANTAR'
      );

      const novosItens: any[] = [];
      let idx = 0;
      for (const dia of DIAS_ORDEM) {
        for (const tipo of TIPOS_ORDEM) {
          if (travadosSet.has(`${dia}_${tipo}`)) continue;

          const suggestedId = Number(planoGemini?.[dia]?.[tipo]);
          let escolhida = suggestedId && seguroPorId.has(suggestedId) ? seguroPorId.get(suggestedId) : null;

          if (!escolhida) {
            let pool =
              tipo === 'CAFE_MANHA'
                ? cafes
                : tipo === 'LANCHE_MANHA' || tipo === 'LANCHE_TARDE'
                  ? lanches
                  : principais;
            if (pool.length === 0) pool = catalogoSeguro;
            escolhida = pool[idx++ % pool.length];
          }

          novosItens.push({
            id_cardapio: cardapio.id_cardapio,
            id_marmita: Number(escolhida.id_marmita),
            dia_semana: dia,
            tipo_refeicao: tipo,
            horario_sugerido: TIPO_HORARIO[tipo],
            consumido: false,
            travado_nutri: false,
          });
        }
      }

      if (novosItens.length > 0) {
        const { error: insErr } = await sb.from('cardapio_item').insert(novosItens);
        if (insErr) return res.status(400).json({ error: insErr.message });
      }

      return res.status(200).json({
        ok: true,
        cardapioId: Number(cardapio.id_cardapio),
        aiEngine: planoGemini ? 'gemini' : 'local',
      });
    }

    // =========================================================================
    // ACTION B: CHAT CONVERSACIONAL COM A MILA (memória + Gemini + ações 1 clique)
    // =========================================================================
    const conteudo = sanitize(body.conteudo);
    if (!conteudo) {
      return res.status(400).json({ error: 'Digite sua mensagem para a Mila.' });
    }

    // Busca histórico recente ANTES de inserir para compor a memória conversacional
    const { data: historicoRows } = await sb
      .from('mensagem_chat')
      .select('remetente_tipo, conteudo')
      .eq('id_cliente', user.id)
      .order('timestamp', { ascending: false })
      .limit(10);

    const { data: msgUser, error: uErr } = await sb
      .from('mensagem_chat')
      .insert({
        id_cliente: user.id,
        remetente_tipo: 'CLIENTE',
        conteudo,
      })
      .select('*')
      .single();
    if (uErr) return res.status(400).json({ error: uErr.message });

    const itensCardapio: any[] = cardapioAtual?.cardapio_item || [];
    let respostaTexto = '';
    let marmitaSugeridaRow: any = null;
    let acaoSugerida: any = null;
    let aiEngine: 'gemini' | 'local' = 'local';

    if (geminiKey) {
      const catalogoResumo = catalogoSeguro
        .map(
          (m: any) =>
            `ID ${m.id_marmita}: ${m.nome} (${m.categoria}, ${m.tipo_sugerido}, ${m.kcal} kcal, ${m.proteina_g}g prot, ${m.carbo_g}g carb, ${m.gordura_g}g gord, R$${Number(m.preco_avulso).toFixed(2)}) — Ingredientes: ${m.ingredientes}`
        )
        .join('\n');

      const cardapioResumo =
        itensCardapio.length > 0
          ? itensCardapio
              .slice(0, 20)
              .map(
                (i: any) =>
                  `${i.dia_semana} ${i.tipo_refeicao}: ${i.marmita?.nome || 'Prato'} (${i.marmita?.kcal || 0}kcal)${
                    i.travado_nutri ? ' [TRAVADO_PELO_NUTRICIONISTA]' : ''
                  }`
              )
              .join('\n')
          : 'Usuário ainda não possui cardápio ativo.';

      const systemPrompt = `Você é a Mila, a assistente nutricional virtual 3D da plataforma MYMita ("Sua alimentação saudável no piloto automático").
Personalidade: acolhedora, inteligente, prática, empática e brasileira. Fale em português do Brasil natural, conciso (2 a 4 frases diretas) e sem jargões técnicos de sistema.

DADOS DO CLIENTE (${primeiroNome}):
- Objetivo: ${perfil?.objetivo || 'Alimentação saudável'}
- Meta diária: ${perfil?.meta_kcal || 2000} kcal | Proteína: ${perfil?.meta_proteina_g || 140}g | Carbo: ${perfil?.meta_carbo_g || 200}g | Gordura: ${perfil?.meta_gordura_g || 60}g | Água: ${perfil?.meta_agua_litros || 2.5}L
- Alergias BLOQUEADAS: ${JSON.stringify(perfil?.alergias || [])}
- Restrições: ${JSON.stringify(perfil?.restricoes || [])}
- Prescrição/Observações do nutricionista: ${perfil?.observacoes_clinicas || 'Nenhuma observação especial'}

CARDÁPIO ATUAL DO CLIENTE:
${cardapioResumo}

CATÁLOGO SEGURO DISPONÍVEL (já filtrado 100% sem alergênicos do cliente — NUNCA invente pratos fora desta lista quando recomendar uma marmita):
${catalogoResumo}

REGRAS:
1. Nunca sugira alimentos que contenham as alergias do cliente.
2. Se o cliente pedir sugestão de refeição, substituição, prato leve, rico em proteína, vegano, almoço, jantar ou lanche, escolha o melhor ID do CATÁLOGO SEGURO em "marmita_id".
3. Se o cliente apenas fizer uma pergunta geral (ex.: "oi", "quanta água beber?", "dica de treino"), responda com carinho e coloque "marmita_id": null (só recomende prato quando fizer sentido!).
4. Se o cliente pedir explicitamente para TROCAR ou SUBSTITUIR uma refeição do plano (e houver cardápio ativo), preencha "acao_sugerida" com {"tipo":"TROCAR_REFEICAO","dia_semana":"SEG|TER|QUA|QUI|SEX|SAB|DOM","tipo_refeicao":"CAFE_MANHA|LANCHE_MANHA|ALMOCO|LANCHE_TARDE|JANTAR","motivo":"texto curto"}. Se o slot estiver [TRAVADO_PELO_NUTRICIONISTA], avise gentilmente na resposta e deixe "acao_sugerida": null.

Responda SEMPRE em JSON estrito neste formato:
{
  "resposta": "sua resposta acolhedora e objetiva aqui",
  "marmita_id": 5,
  "acao_sugerida": null
}`;

      const historyContents = [...(historicoRows || [])]
        .reverse()
        .map((h: any) => ({
          role: h.remetente_tipo === 'CLIENTE' ? 'user' : 'model',
          parts: [{ text: h.conteudo }],
        }));

      historyContents.push({ role: 'user', parts: [{ text: conteudo }] });

      const aiJson = await callGeminiJson(geminiKey, systemPrompt, historyContents);
      if (aiJson && typeof aiJson.resposta === 'string' && aiJson.resposta.trim()) {
        aiEngine = 'gemini';
        respostaTexto = sanitize(aiJson.resposta);
        const suggestedId = Number(aiJson.marmita_id);
        if (suggestedId && seguroPorId.has(suggestedId)) {
          marmitaSugeridaRow = seguroPorId.get(suggestedId);
        }

        if (
          aiJson.acao_sugerida?.tipo === 'TROCAR_REFEICAO' &&
          marmitaSugeridaRow &&
          itensCardapio.length > 0
        ) {
          const diaAlvo = String(aiJson.acao_sugerida.dia_semana || 'SEG').toUpperCase();
          const tipoAlvo = String(aiJson.acao_sugerida.tipo_refeicao || 'ALMOCO').toUpperCase();
          const itemAlvo = itensCardapio.find(
            (i: any) => i.dia_semana === diaAlvo && i.tipo_refeicao === tipoAlvo && !i.travado_nutri
          );
          if (itemAlvo) {
            acaoSugerida = {
              tipo: 'TROCAR_REFEICAO',
              itemId: Number(itemAlvo.id_item),
              diaSemana: diaAlvo,
              tipoRefeicao: tipoAlvo,
              tipoLabel: `${TIPO_LABEL[tipoAlvo] || tipoAlvo} de ${DIA_LABEL[diaAlvo] || diaAlvo}`,
              novaMarmitaId: Number(marmitaSugeridaRow.id_marmita),
              motivo: sanitize(aiJson.acao_sugerida.motivo) || 'Aplicar sugestão no plano',
            };
          }
        }
      }
    }

    // Fallback inteligente local (caso GEMINI_API_KEY ainda não esteja na Vercel)
    if (!respostaTexto) {
      const q = conteudo.toLowerCase();
      const ehSaudacao = /^(oi|olá|ola|bom dia|boa tarde|boa noite|tudo bem|hey|eai)\b/.test(q) && q.length < 30;
      const ehAgua = q.includes('água') || q.includes('agua') || q.includes('hidrata');
      const ehTroca = q.includes('troca') || q.includes('substitu') || q.includes('mudar');
      const { dia, tipo } = extrairDiaETipo(q);

      if (ehSaudacao) {
        respostaTexto = `Oi, ${primeiroNome}! Tudo ótimo por aqui! Posso sugerir marmitas dentro da sua meta de ${
          perfil?.meta_kcal || 2000
        } kcal, tirar dúvidas de nutrição ou trocar refeições do seu cardápio. Como posso ajudar hoje?`;
      } else if (ehAgua) {
        const metaAgua = Number(perfil?.meta_agua_litros || 2.5).toFixed(1).replace('.', ',');
        respostaTexto = `Para o seu perfil, a meta ideal é cerca de ${metaAgua}L de água por dia! Uma ótima estratégia é tomar 500 ml ao acordar, manter uma garrafinha perto no trabalho e reforçar no pós-treino.`;
      } else {
        marmitaSugeridaRow =
          catalogoSeguro.length > 0
            ? [...catalogoSeguro].sort((a, b) => pontuarMarmita(b, q) - pontuarMarmita(a, q))[0]
            : null;

        if (marmitaSugeridaRow) {
          const alergiasList: string[] = Array.isArray(perfil?.alergias) ? perfil.alergias : [];
          const alergiaNota =
            alergiasList.length > 0 ? ` (100% livre de ${alergiasList.join(', ')})` : '';
          respostaTexto = `Separei uma ótima opção alinhada à sua meta de ${perfil?.meta_kcal || 2000} kcal${alergiaNota}: ${
            marmitaSugeridaRow.nome
          } (${marmitaSugeridaRow.kcal} kcal e ${marmitaSugeridaRow.proteina_g}g de proteína).`;

          if (ehTroca && itensCardapio.length > 0) {
            const diaAlvo = dia || 'SEG';
            const tipoAlvo = tipo || marmitaSugeridaRow.tipo_sugerido || 'ALMOCO';
            const itemAlvo = itensCardapio.find(
              (i: any) => i.dia_semana === diaAlvo && i.tipo_refeicao === tipoAlvo
            );
            if (itemAlvo?.travado_nutri) {
              respostaTexto += ` Como o ${TIPO_LABEL[tipoAlvo]} de ${DIA_LABEL[diaAlvo]} foi definido pelo seu nutricionista, vale confirmar a troca na aba Nutricionista!`;
            } else if (itemAlvo) {
              acaoSugerida = {
                tipo: 'TROCAR_REFEICAO',
                itemId: Number(itemAlvo.id_item),
                diaSemana: diaAlvo,
                tipoRefeicao: tipoAlvo,
                tipoLabel: `${TIPO_LABEL[tipoAlvo] || tipoAlvo} de ${DIA_LABEL[diaAlvo] || diaAlvo}`,
                novaMarmitaId: Number(marmitaSugeridaRow.id_marmita),
                motivo: `Substituir ${TIPO_LABEL[tipoAlvo]} de ${DIA_LABEL[diaAlvo]}`,
              };
            }
          }
        } else {
          respostaTexto = `Analisei seu perfil, ${primeiroNome}! Me conte que tipo de refeição ou dúvida nutricional você tem hoje que eu te ajudo agora mesmo.`;
        }
      }
    }

    const { data: msgIa, error: iErr } = await sb
      .from('mensagem_chat')
      .insert({
        id_cliente: user.id,
        remetente_tipo: 'IA',
        conteudo: respostaTexto,
        marmita_sugerida_id: marmitaSugeridaRow ? Number(marmitaSugeridaRow.id_marmita) : null,
      })
      .select('*, marmita(*)')
      .single();

    if (iErr) return res.status(400).json({ error: iErr.message });

    return res.status(200).json({
      aiEngine,
      mensagens: [
        {
          id: Number(msgUser.id_mensagem),
          remetenteTipo: 'CLIENTE',
          conteudo: msgUser.conteudo,
          timestamp: msgUser.timestamp,
        },
        {
          id: Number(msgIa.id_mensagem),
          remetenteTipo: 'IA',
          conteudo: msgIa.conteudo,
          marmitaSugerida: msgIa.marmita ? mapMarmita(msgIa.marmita) : undefined,
          acaoSugerida: acaoSugerida || undefined,
          timestamp: msgIa.timestamp,
        },
      ],
    });
  } catch (err: any) {
    return res.status(500).json({
      error: 'A Mila teve uma instabilidade momentânea ao responder. Tente novamente em instantes.',
      details: err?.message,
    });
  }
}
