import { createClient } from '@supabase/supabase-js';

const DEFAULT_SUPABASE_URL = 'https://bppbyymrgzlrdzsqltma.supabase.co';
const DEFAULT_SUPABASE_KEY = 'sb_publishable_g9ruJLtA1z7-iNmDmJdmHQ_k_qyuoAb';

function normalizeMpToken(raw?: string): string {
  return (raw || '')
    .trim()
    .replace(/^['"]+|['"]+$/g, '')
    .replace(/^MERCADOPAGO_ACCESS_TOKEN\s*=\s*/i, '')
    .replace(/^Bearer\s+/i, '')
    .replace(/\s+/g, '');
}

function isLikelyPublicKey(token: string): boolean {
  // Public Key do MP tem formato APP_USR-uuid (36 chars) ou TEST-uuid; Access Token tem números e blocos maiores
  return /^(APP_USR|TEST)-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(token);
}

export default async function handler(req: any, res: any) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Authorization, Content-Type');

  if (req.method === 'OPTIONS') {
    return res.status(200).end();
  }
  if (req.method !== 'POST') {
    return res.status(405).json({ error: 'Método não permitido.' });
  }

  try {
    const authHeader = req.headers?.authorization || req.headers?.Authorization || '';
    if (!authHeader.startsWith('Bearer ')) {
      return res.status(401).json({ error: 'Sessão não autenticada. Faça login novamente.' });
    }
    const jwt = authHeader.replace('Bearer ', '').trim();

    const supabaseUrl = (process.env.VITE_SUPABASE_URL || process.env.SUPABASE_URL || DEFAULT_SUPABASE_URL).trim();
    const supabaseKey = (
      process.env.VITE_SUPABASE_PUBLISHABLE_KEY ||
      process.env.SUPABASE_ANON_KEY ||
      DEFAULT_SUPABASE_KEY
    ).trim();
    const mpToken = normalizeMpToken(process.env.MERCADOPAGO_ACCESS_TOKEN);

    if (mpToken && isLikelyPublicKey(mpToken)) {
      return res.status(400).json({
        error:
          'Você colou a Public Key do Mercado Pago em MERCADOPAGO_ACCESS_TOKEN. Troque pelo Access Token (ele é mais longo, começa com APP_USR- ou TEST- seguido de números) nas Environment Variables da Vercel e faça Redeploy.',
      });
    }

    // Cliente autenticado com o próprio JWT do usuário (respeita 100% o RLS do Supabase)
    const sb = createClient(supabaseUrl, supabaseKey, {
      auth: { persistSession: false },
      global: { headers: { Authorization: `Bearer ${jwt}` } },
    });

    const { data: userData, error: userErr } = await sb.auth.getUser(jwt);
    if (userErr || !userData?.user) {
      return res.status(401).json({ error: 'Sessão expirada. Faça login novamente.' });
    }
    const user = userData.user;
    const body = typeof req.body === 'string' ? JSON.parse(req.body) : req.body || {};
    const action = body.action || 'create';

    // === 1. VERIFICAR STATUS DO PAGAMENTO NO MERCADO PAGO ===
    if (action === 'check_status') {
      const pedidoId = Number(body.pedidoId);
      const { data: pedido, error: pErr } = await sb
        .from('pedido')
        .select('*')
        .eq('id_pedido', pedidoId)
        .eq('id_cliente', user.id)
        .single();

      if (pErr || !pedido) {
        return res.status(404).json({ error: 'Pedido não encontrado.' });
      }

      if (['CONFIRMADO', 'EM_PREPARO', 'SAIU_PARA_ENTREGA', 'ENTREGUE'].includes(pedido.status_entrega)) {
        return res.status(200).json({ approved: true, statusEntrega: pedido.status_entrega, mpStatus: 'approved' });
      }

      if (!mpToken) {
        return res.status(200).json({
          approved: false,
          statusEntrega: pedido.status_entrega,
          mpStatus: pedido.mp_status || 'pending',
          needsSecret: true,
        });
      }

      let mpPayment: any = null;
      if (pedido.gateway_payment_id && /^\d+$/.test(String(pedido.gateway_payment_id))) {
        const resp = await fetch(`https://api.mercadopago.com/v1/payments/${pedido.gateway_payment_id}`, {
          headers: { Authorization: `Bearer ${mpToken}` },
        });
        if (resp.ok) mpPayment = await resp.json();
      }

      if (!mpPayment) {
        const searchResp = await fetch(
          `https://api.mercadopago.com/v1/payments/search?external_reference=${encodeURIComponent(String(pedidoId))}&sort=date_created&criteria=desc`,
          { headers: { Authorization: `Bearer ${mpToken}` } }
        );
        if (searchResp.ok) {
          const searchData = await searchResp.json();
          if (Array.isArray(searchData.results) && searchData.results.length > 0) {
            mpPayment = searchData.results[0];
          }
        }
      }

      const mpStatus = mpPayment?.status || pedido.mp_status || 'pending';
      if (mpStatus === 'approved') {
        await sb
          .from('pedido')
          .update({
            status_entrega: 'CONFIRMADO',
            mp_status: 'approved',
            gateway_payment_id: mpPayment?.id ? String(mpPayment.id) : pedido.gateway_payment_id,
          })
          .eq('id_pedido', pedidoId);

        if (pedido.id_assinatura) {
          await sb.from('assinatura').update({ status: 'ATIVA' }).eq('id_assinatura', pedido.id_assinatura);
        }

        return res.status(200).json({ approved: true, statusEntrega: 'CONFIRMADO', mpStatus: 'approved' });
      }

      if (mpStatus === 'rejected' || mpStatus === 'cancelled') {
        await sb.from('pedido').update({ mp_status: mpStatus }).eq('id_pedido', pedidoId);
        if (pedido.id_assinatura) {
          await sb.from('assinatura').update({ status: 'SUSPENSA' }).eq('id_assinatura', pedido.id_assinatura);
        }
      }

      return res.status(200).json({ approved: false, statusEntrega: pedido.status_entrega, mpStatus });
    }

    // === 2. APROVAÇÃO EM MODO TESTE (somente quando token MP não é de produção APP_USR-) ===
    if (action === 'simulate_approval') {
      if (mpToken && !mpToken.startsWith('TEST-')) {
        return res.status(403).json({ error: 'Simulação desabilitada quando o token de produção do Mercado Pago está ativo.' });
      }
      const pedidoId = Number(body.pedidoId);
      const { data: pedido } = await sb
        .from('pedido')
        .select('*')
        .eq('id_pedido', pedidoId)
        .eq('id_cliente', user.id)
        .single();

      if (!pedido) return res.status(404).json({ error: 'Pedido não encontrado.' });

      await sb
        .from('pedido')
        .update({ status_entrega: 'CONFIRMADO', mp_status: 'approved_sandbox' })
        .eq('id_pedido', pedidoId);

      if (pedido.id_assinatura) {
        await sb.from('assinatura').update({ status: 'ATIVA' }).eq('id_assinatura', pedido.id_assinatura);
      }

      return res.status(200).json({ approved: true, statusEntrega: 'CONFIRMADO', mpStatus: 'approved_sandbox' });
    }

    // === 3. CRIAR PEDIDO + COBRANÇA MERCADO PAGO ===
    const enderecoId = Number(body.enderecoId);
    const planoId = body.planoId ? Number(body.planoId) : null;
    const formaPagamento = String(body.formaPagamento || 'PIX');
    const dataEntrega = String(body.dataEntrega || '');
    const janelaHorario = String(body.janelaHorario || '18:00 - 20:00');
    const observacoes = body.observacoes ? String(body.observacoes).replace(/<[^>]*>/g, '').trim() : null;
    const hostProto = req.headers['x-forwarded-proto'] || 'https';
    const hostName = req.headers['x-forwarded-host'] || req.headers.host || 'mymita.vercel.app';
    const siteOrigin = String(body.origin || `${hostProto}://${hostName}`).replace(/\/$/, '');
    const itensReq = Array.isArray(body.itens) ? body.itens : [];

    const { data: endereco } = await sb
      .from('endereco')
      .select('*')
      .eq('id_endereco', enderecoId)
      .eq('id_usuario', user.id)
      .single();

    if (!endereco) {
      return res.status(404).json({ error: 'Endereço de entrega não encontrado.' });
    }

    // RN05: Valida área de cobertura por CEP
    const cepNum = Number(String(endereco.cep).replace(/\D/g, ''));
    const { data: faixas } = await sb.from('faixa_cep_cobertura').select('*').eq('ativo', true);
    const faixaAtendida = (faixas || []).find((f: any) => {
      const ini = Number(String(f.cep_inicio).replace(/\D/g, ''));
      const fim = Number(String(f.cep_fim).replace(/\D/g, ''));
      return cepNum >= ini && cepNum <= fim;
    });

    if (!faixaAtendida) {
      return res.status(422).json({ error: 'Este CEP ainda está fora da nossa área de entrega.' });
    }

    const { data: usuarioRow } = await sb
      .from('usuario')
      .select('nome, email')
      .eq('id_usuario', user.id)
      .maybeSingle();

    let assinaturaId: number | null = null;
    let subtotal = 0;
    let tituloCobranca = 'Pedido MYMita';
    const mpItems: Array<{ title: string; quantity: number; unit_price: number; currency_id: string }> = [];

    if (planoId) {
      const { data: plano } = await sb.from('plano').select('*').eq('id_plano', planoId).single();
      if (!plano) return res.status(404).json({ error: 'Plano selecionado não encontrado.' });

      const prox = new Date();
      prox.setDate(prox.getDate() + (plano.frequencia === 'SEMANAL' ? 7 : 30));

      // RN03: Assinatura nasce AGUARDANDO_PAGAMENTO
      const { data: ass, error: assErr } = await sb
        .from('assinatura')
        .insert({
          id_cliente: user.id,
          id_plano: plano.id_plano,
          data_inicio: new Date().toISOString().split('T')[0],
          proxima_cobranca: prox.toISOString().split('T')[0],
          status: 'AGUARDANDO_PAGAMENTO',
          janela_horario_preferencial: janelaHorario,
          forma_pagamento: formaPagamento,
        })
        .select('*')
        .single();

      if (assErr) return res.status(400).json({ error: assErr.message });
      assinaturaId = Number(ass.id_assinatura);
      subtotal = Number(plano.preco);
      tituloCobranca = `Assinatura MYMita — ${plano.nome_plano} (${plano.qtd_marmitas} refeições)`;
      mpItems.push({
        title: tituloCobranca,
        quantity: 1,
        unit_price: Number(plano.preco),
        currency_id: 'BRL',
      });
    }

    const itensParaInserir: Array<{ id_marmita: number; quantidade: number; preco_unitario: number }> = [];
    for (const it of itensReq) {
      const { data: m } = await sb
        .from('marmita')
        .select('id_marmita, nome, preco_avulso')
        .eq('id_marmita', Number(it.marmitaId))
        .single();
      if (!m) continue;
      const qtd = Math.max(1, Number(it.quantidade || 1));
      itensParaInserir.push({
        id_marmita: Number(m.id_marmita),
        quantidade: qtd,
        preco_unitario: Number(m.preco_avulso),
      });
      if (!planoId) {
        subtotal += Number(m.preco_avulso) * qtd;
        mpItems.push({
          title: `Marmita MYMita — ${m.nome}`,
          quantity: qtd,
          unit_price: Number(m.preco_avulso),
          currency_id: 'BRL',
        });
      }
    }

    if (subtotal <= 0) {
      return res.status(400).json({ error: 'Selecione um plano ou adicione marmitas ao carrinho.' });
    }

    const frete = planoId ? 0 : Number(faixaAtendida.taxa_entrega || 0);
    if (frete > 0) {
      mpItems.push({ title: 'Frete MYMita', quantity: 1, unit_price: frete, currency_id: 'BRL' });
    }
    const valorTotal = Number((subtotal + frete).toFixed(2));

    // RN03: Pedido nasce como AGUARDANDO_PAGAMENTO
    const { data: pedido, error: pedErr } = await sb
      .from('pedido')
      .insert({
        id_cliente: user.id,
        id_assinatura: assinaturaId,
        id_endereco: enderecoId,
        data_entrega: dataEntrega,
        janela_horario: janelaHorario,
        status_entrega: 'AGUARDANDO_PAGAMENTO',
        forma_pagamento: formaPagamento,
        valor_frete: frete,
        valor_total: valorTotal,
        observacoes,
        mp_status: 'pending',
      })
      .select('*')
      .single();

    if (pedErr) return res.status(400).json({ error: pedErr.message });

    if (itensParaInserir.length > 0) {
      await sb.from('pedido_item').insert(itensParaInserir.map((i) => ({ ...i, id_pedido: pedido.id_pedido })));
    }

    const webhookUrl = `${siteOrigin}/api/mercadopago-webhook`;

    if (!mpToken) {
      return res.status(200).json({
        pedidoId: Number(pedido.id_pedido),
        assinaturaId,
        valorTotal,
        formaPagamento,
        mode: 'SANDBOX_UNCONFIGURED',
        needsSecret: true,
        message:
          'Pedido criado em AGUARDANDO_PAGAMENTO. Adicione MERCADOPAGO_ACCESS_TOKEN nas Environment Variables da Vercel para gerar QR Code PIX e Checkout Pro reais do Mercado Pago.',
      });
    }

    const payerEmail = usuarioRow?.email || user.email || 'cliente@mymita.com.br';
    const payerFirstName = (usuarioRow?.nome || 'Cliente').split(' ')[0];

    let forceCheckoutPro = false;

    // PIX DIRETO NO MERCADO PAGO
    if (formaPagamento === 'PIX') {
      const mpResp = await fetch('https://api.mercadopago.com/v1/payments', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${mpToken}`,
          'Content-Type': 'application/json',
          'X-Idempotency-Key': `mymita-pix-${pedido.id_pedido}-${Date.now()}`,
        },
        body: JSON.stringify({
          transaction_amount: valorTotal,
          description: tituloCobranca,
          payment_method_id: 'pix',
          external_reference: String(pedido.id_pedido),
          notification_url: webhookUrl,
          payer: { email: payerEmail, first_name: payerFirstName },
        }),
      });

      const mpData = await mpResp.json();
      if (mpResp.ok) {
        const txData = mpData?.point_of_interaction?.transaction_data || {};
        await sb
          .from('pedido')
          .update({
            gateway_payment_id: String(mpData.id),
            pix_qr_code: txData.qr_code || null,
            pix_qr_code_base64: txData.qr_code_base64 || null,
            mp_init_point: txData.ticket_url || null,
            mp_status: mpData.status || 'pending',
          })
          .eq('id_pedido', pedido.id_pedido);

        return res.status(200).json({
          pedidoId: Number(pedido.id_pedido),
          assinaturaId,
          valorTotal,
          formaPagamento: 'PIX',
          mode: mpToken.startsWith('TEST-') ? 'TEST' : 'PRODUCTION',
          paymentId: String(mpData.id),
          mpStatus: mpData.status,
          pixQrCode: txData.qr_code || null,
          pixQrCodeBase64: txData.qr_code_base64 || null,
          ticketUrl: txData.ticket_url || null,
        });
      }

      const rawMsg = String(mpData?.message || '').toLowerCase();
      if (rawMsg.includes('without key enabled') || rawMsg.includes('qr render')) {
        // Conta MP sem chave PIX cadastrada: faz fallback transparente para o Checkout Pro do Mercado Pago
        forceCheckoutPro = true;
      } else {
        return res.status(502).json({
          error: 'Não foi possível gerar a cobrança PIX no momento. Tente novamente ou pague com Cartão.',
          details: mpData?.cause || mpData,
        });
      }
    }

    // CARTÃO / CHECKOUT PRO DO MERCADO PAGO (ou fallback automático quando conta MP ainda não tem chave PIX)
    if (formaPagamento !== 'PIX' || forceCheckoutPro) {
      const prefResp = await fetch('https://api.mercadopago.com/checkout/preferences', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${mpToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          items: mpItems,
          payer: { email: payerEmail, name: usuarioRow?.nome || payerFirstName },
          external_reference: String(pedido.id_pedido),
          notification_url: webhookUrl,
          back_urls: {
            success: `${siteOrigin}/mais?pagamento=sucesso&pedido=${pedido.id_pedido}`,
            pending: `${siteOrigin}/mais?pagamento=pendente&pedido=${pedido.id_pedido}`,
            failure: `${siteOrigin}/mais?pagamento=falha&pedido=${pedido.id_pedido}`,
          },
          auto_return: 'approved',
        }),
      });

      const prefData = await prefResp.json();
      if (!prefResp.ok) {
        return res.status(502).json({
          error: 'Não foi possível iniciar o pagamento no Mercado Pago agora. Tente novamente em instantes.',
          details: prefData?.cause || prefData,
        });
      }

      const checkoutUrl = mpToken.startsWith('TEST-')
        ? prefData.sandbox_init_point || prefData.init_point
        : prefData.init_point;

      await sb
        .from('pedido')
        .update({
          mp_preference_id: prefData.id,
          mp_init_point: checkoutUrl,
          mp_status: 'pending',
        })
        .eq('id_pedido', pedido.id_pedido);

      return res.status(200).json({
        pedidoId: Number(pedido.id_pedido),
        assinaturaId,
        valorTotal,
        formaPagamento: forceCheckoutPro ? 'CHECKOUT_PRO' : formaPagamento,
        mode: mpToken.startsWith('TEST-') ? 'TEST' : 'PRODUCTION',
        preferenceId: prefData.id,
        initPoint: checkoutUrl,
      });
    }
  } catch (err: any) {
    return res.status(500).json({ error: err?.message || 'Erro interno no checkout Mercado Pago.' });
  }
}
