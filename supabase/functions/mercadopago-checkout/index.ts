import { createClient } from "jsr:@supabase/supabase-js@2";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

function json(data: unknown, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  });
}

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") {
    return new Response("ok", { headers: corsHeaders });
  }

  try {
    const authHeader = req.headers.get("Authorization");
    if (!authHeader?.startsWith("Bearer ")) {
      return json({ error: "Token de autenticação ausente." }, 401);
    }
    const jwt = authHeader.replace("Bearer ", "").trim();

    const supabaseUrl = Deno.env.get("SUPABASE_URL")!;
    const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
    const mpToken = (Deno.env.get("MERCADOPAGO_ACCESS_TOKEN") || "").trim();

    const admin = createClient(supabaseUrl, serviceKey, {
      auth: { persistSession: false },
    });

    const { data: userData, error: userErr } = await admin.auth.getUser(jwt);
    if (userErr || !userData?.user) {
      return json({ error: "Sessão inválida ou expirada." }, 401);
    }
    const user = userData.user;
    const body = await req.json();
    const action = body.action || "create";

    if (action === "check_status") {
      const pedidoId = Number(body.pedidoId);
      const { data: pedido, error: pErr } = await admin
        .from("pedido")
        .select("*")
        .eq("id_pedido", pedidoId)
        .eq("id_cliente", user.id)
        .single();

      if (pErr || !pedido) {
        return json({ error: "Pedido não encontrado." }, 404);
      }

      if (
        pedido.status_entrega === "CONFIRMADO" ||
        pedido.status_entrega === "EM_PREPARO" ||
        pedido.status_entrega === "ENTREGUE"
      ) {
        return json({ approved: true, statusEntrega: pedido.status_entrega, mpStatus: "approved" });
      }

      if (!mpToken) {
        return json({
          approved: false,
          statusEntrega: pedido.status_entrega,
          mpStatus: pedido.mp_status || "pending",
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

      const mpStatus = mpPayment?.status || pedido.mp_status || "pending";
      if (mpStatus === "approved") {
        await admin
          .from("pedido")
          .update({
            status_entrega: "CONFIRMADO",
            mp_status: "approved",
            gateway_payment_id: mpPayment?.id ? String(mpPayment.id) : pedido.gateway_payment_id,
          })
          .eq("id_pedido", pedidoId);

        if (pedido.id_assinatura) {
          await admin.from("assinatura").update({ status: "ATIVA" }).eq("id_assinatura", pedido.id_assinatura);
        }

        return json({ approved: true, statusEntrega: "CONFIRMADO", mpStatus: "approved" });
      }

      if (mpStatus === "rejected" || mpStatus === "cancelled") {
        await admin.from("pedido").update({ mp_status: mpStatus }).eq("id_pedido", pedidoId);
        if (pedido.id_assinatura) {
          await admin.from("assinatura").update({ status: "SUSPENSA" }).eq("id_assinatura", pedido.id_assinatura);
        }
      }

      return json({ approved: false, statusEntrega: pedido.status_entrega, mpStatus });
    }

    if (action === "simulate_approval") {
      if (mpToken && !mpToken.startsWith("TEST-")) {
        return json({ error: "Simulação desabilitada em modo de produção." }, 403);
      }
      const pedidoId = Number(body.pedidoId);
      const { data: pedido } = await admin
        .from("pedido")
        .select("*")
        .eq("id_pedido", pedidoId)
        .eq("id_cliente", user.id)
        .single();

      if (!pedido) return json({ error: "Pedido não encontrado." }, 404);

      await admin
        .from("pedido")
        .update({ status_entrega: "CONFIRMADO", mp_status: "approved_sandbox" })
        .eq("id_pedido", pedidoId);

      if (pedido.id_assinatura) {
        await admin.from("assinatura").update({ status: "ATIVA" }).eq("id_assinatura", pedido.id_assinatura);
      }

      return json({ approved: true, statusEntrega: "CONFIRMADO", mpStatus: "approved_sandbox" });
    }

    const enderecoId = Number(body.enderecoId);
    const planoId = body.planoId ? Number(body.planoId) : null;
    const formaPagamento = String(body.formaPagamento || "PIX");
    const dataEntrega = String(body.dataEntrega || "");
    const janelaHorario = String(body.janelaHorario || "18:00 - 20:00");
    const observacoes = body.observacoes ? String(body.observacoes).replace(/<[^>]*>/g, "").trim() : null;
    const siteOrigin = String(body.origin || "https://mymita.vercel.app").replace(/\/$/, "");
    const itensReq = Array.isArray(body.itens) ? body.itens : [];

    const { data: endereco } = await admin
      .from("endereco")
      .select("*")
      .eq("id_endereco", enderecoId)
      .eq("id_usuario", user.id)
      .single();

    if (!endereco) {
      return json({ error: "Endereço de entrega não encontrado." }, 404);
    }

    const cepNum = Number(String(endereco.cep).replace(/\D/g, ""));
    const { data: faixas } = await admin.from("faixa_cep_cobertura").select("*").eq("ativo", true);
    const faixaAtendida = (faixas || []).find((f: any) => {
      const ini = Number(String(f.cep_inicio).replace(/\D/g, ""));
      const fim = Number(String(f.cep_fim).replace(/\D/g, ""));
      return cepNum >= ini && cepNum <= fim;
    });

    if (!faixaAtendida) {
      return json({ error: "CEP fora da área de cobertura logística (RN05)." }, 422);
    }

    const { data: usuarioRow } = await admin
      .from("usuario")
      .select("nome, email")
      .eq("id_usuario", user.id)
      .maybeSingle();

    let assinaturaId: number | null = null;
    let subtotal = 0;
    let tituloCobranca = "Pedido MYMita";
    const mpItems: Array<{ title: string; quantity: number; unit_price: number; currency_id: string }> = [];

    if (planoId) {
      const { data: plano } = await admin.from("plano").select("*").eq("id_plano", planoId).single();
      if (!plano) return json({ error: "Plano selecionado não encontrado." }, 404);

      const prox = new Date();
      prox.setDate(prox.getDate() + (plano.frequencia === "SEMANAL" ? 7 : 30));

      const { data: ass, error: assErr } = await admin
        .from("assinatura")
        .insert({
          id_cliente: user.id,
          id_plano: plano.id_plano,
          data_inicio: new Date().toISOString().split("T")[0],
          proxima_cobranca: prox.toISOString().split("T")[0],
          status: "AGUARDANDO_PAGAMENTO",
          janela_horario_preferencial: janelaHorario,
          forma_pagamento: formaPagamento,
        })
        .select("*")
        .single();

      if (assErr) return json({ error: assErr.message }, 400);
      assinaturaId = Number(ass.id_assinatura);
      subtotal = Number(plano.preco);
      tituloCobranca = `Assinatura MYMita — ${plano.nome_plano} (${plano.qtd_marmitas} refeições)`;
      mpItems.push({
        title: tituloCobranca,
        quantity: 1,
        unit_price: Number(plano.preco),
        currency_id: "BRL",
      });
    }

    const itensParaInserir: Array<{ id_marmita: number; quantidade: number; preco_unitario: number }> = [];
    for (const it of itensReq) {
      const { data: m } = await admin
        .from("marmita")
        .select("id_marmita, nome, preco_avulso")
        .eq("id_marmita", Number(it.marmitaId))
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
          currency_id: "BRL",
        });
      }
    }

    if (subtotal <= 0) {
      return json({ error: "Selecione um plano ou adicione marmitas ao carrinho." }, 400);
    }

    const frete = planoId ? 0 : Number(faixaAtendida.taxa_entrega || 0);
    if (frete > 0) {
      mpItems.push({ title: "Frete MYMita", quantity: 1, unit_price: frete, currency_id: "BRL" });
    }
    const valorTotal = Number((subtotal + frete).toFixed(2));

    const { data: pedido, error: pedErr } = await admin
      .from("pedido")
      .insert({
        id_cliente: user.id,
        id_assinatura: assinaturaId,
        id_endereco: enderecoId,
        data_entrega: dataEntrega,
        janela_horario: janelaHorario,
        status_entrega: "AGUARDANDO_PAGAMENTO",
        forma_pagamento: formaPagamento,
        valor_frete: frete,
        valor_total: valorTotal,
        observacoes,
        mp_status: "pending",
      })
      .select("*")
      .single();

    if (pedErr) return json({ error: pedErr.message }, 400);

    if (itensParaInserir.length > 0) {
      await admin
        .from("pedido_item")
        .insert(itensParaInserir.map((i) => ({ ...i, id_pedido: pedido.id_pedido })));
    }

    const webhookUrl = `${supabaseUrl}/functions/v1/mercadopago-webhook`;

    if (!mpToken) {
      return json({
        pedidoId: Number(pedido.id_pedido),
        assinaturaId,
        valorTotal,
        formaPagamento,
        mode: "SANDBOX_UNCONFIGURED",
        needsSecret: true,
        message:
          "Pedido criado em AGUARDANDO_PAGAMENTO. Configure o secret MERCADOPAGO_ACCESS_TOKEN no Supabase para cobranças reais no Mercado Pago (ou use o modo teste abaixo).",
      });
    }

    const payerEmail = usuarioRow?.email || user.email || "cliente@mymita.com.br";
    const payerFirstName = (usuarioRow?.nome || "Cliente").split(" ")[0];

    if (formaPagamento === "PIX") {
      const mpResp = await fetch("https://api.mercadopago.com/v1/payments", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${mpToken}`,
          "Content-Type": "application/json",
          "X-Idempotency-Key": `mymita-pix-${pedido.id_pedido}-${Date.now()}`,
        },
        body: JSON.stringify({
          transaction_amount: valorTotal,
          description: tituloCobranca,
          payment_method_id: "pix",
          external_reference: String(pedido.id_pedido),
          notification_url: webhookUrl,
          payer: { email: payerEmail, first_name: payerFirstName },
        }),
      });

      const mpData = await mpResp.json();
      if (!mpResp.ok) {
        return json(
          { error: mpData?.message || "Erro ao gerar cobrança PIX no Mercado Pago.", details: mpData?.cause || mpData },
          502
        );
      }

      const txData = mpData?.point_of_interaction?.transaction_data || {};
      await admin
        .from("pedido")
        .update({
          gateway_payment_id: String(mpData.id),
          pix_qr_code: txData.qr_code || null,
          pix_qr_code_base64: txData.qr_code_base64 || null,
          mp_init_point: txData.ticket_url || null,
          mp_status: mpData.status || "pending",
        })
        .eq("id_pedido", pedido.id_pedido);

      return json({
        pedidoId: Number(pedido.id_pedido),
        assinaturaId,
        valorTotal,
        formaPagamento: "PIX",
        mode: mpToken.startsWith("TEST-") ? "TEST" : "PRODUCTION",
        paymentId: String(mpData.id),
        mpStatus: mpData.status,
        pixQrCode: txData.qr_code || null,
        pixQrCodeBase64: txData.qr_code_base64 || null,
        ticketUrl: txData.ticket_url || null,
      });
    }

    const prefResp = await fetch("https://api.mercadopago.com/checkout/preferences", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${mpToken}`,
        "Content-Type": "application/json",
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
        auto_return: "approved",
      }),
    });

    const prefData = await prefResp.json();
    if (!prefResp.ok) {
      return json(
        { error: prefData?.message || "Erro ao criar Checkout Pro no Mercado Pago.", details: prefData?.cause || prefData },
        502
      );
    }

    const checkoutUrl = mpToken.startsWith("TEST-")
      ? prefData.sandbox_init_point || prefData.init_point
      : prefData.init_point;

    await admin
      .from("pedido")
      .update({
        mp_preference_id: prefData.id,
        mp_init_point: checkoutUrl,
        mp_status: "pending",
      })
      .eq("id_pedido", pedido.id_pedido);

    return json({
      pedidoId: Number(pedido.id_pedido),
      assinaturaId,
      valorTotal,
      formaPagamento,
      mode: mpToken.startsWith("TEST-") ? "TEST" : "PRODUCTION",
      preferenceId: prefData.id,
      initPoint: checkoutUrl,
    });
  } catch (err: any) {
    return json({ error: err?.message || "Erro interno na função de pagamento." }, 500);
  }
});
