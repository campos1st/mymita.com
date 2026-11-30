import { createClient } from "jsr:@supabase/supabase-js@2";

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") {
    return new Response("ok", { status: 200 });
  }

  try {
    const url = new URL(req.url);
    let body: any = {};
    try {
      body = await req.json();
    } catch {
      body = {};
    }

    const topic = url.searchParams.get("type") || url.searchParams.get("topic") || body?.type || body?.topic;
    const paymentId =
      url.searchParams.get("data.id") ||
      url.searchParams.get("id") ||
      body?.data?.id ||
      body?.id;

    if (!paymentId || (topic && !String(topic).includes("payment"))) {
      return new Response(JSON.stringify({ received: true, ignored: true }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    }

    const mpToken = (Deno.env.get("MERCADOPAGO_ACCESS_TOKEN") || "").trim();
    if (!mpToken) {
      return new Response(JSON.stringify({ error: "MERCADOPAGO_ACCESS_TOKEN não configurado." }), {
        status: 500,
        headers: { "Content-Type": "application/json" },
      });
    }

    const mpResp = await fetch(`https://api.mercadopago.com/v1/payments/${encodeURIComponent(String(paymentId))}`, {
      headers: { Authorization: `Bearer ${mpToken}` },
    });

    if (!mpResp.ok) {
      return new Response(JSON.stringify({ received: true, verified: false }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    }

    const payment = await mpResp.json();
    const pedidoId = Number(payment.external_reference);
    if (!pedidoId) {
      return new Response(JSON.stringify({ received: true, noExternalRef: true }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    }

    const admin = createClient(
      Deno.env.get("SUPABASE_URL")!,
      Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!,
      { auth: { persistSession: false } }
    );

    const { data: pedido } = await admin
      .from("pedido")
      .select("id_pedido, id_assinatura, status_entrega")
      .eq("id_pedido", pedidoId)
      .maybeSingle();

    if (!pedido) {
      return new Response(JSON.stringify({ received: true, notFound: true }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    }

    if (payment.status === "approved") {
      await admin
        .from("pedido")
        .update({
          status_entrega: "CONFIRMADO",
          gateway_payment_id: String(payment.id),
          mp_status: "approved",
        })
        .eq("id_pedido", pedidoId);

      if (pedido.id_assinatura) {
        await admin.from("assinatura").update({ status: "ATIVA" }).eq("id_assinatura", pedido.id_assinatura);
      }
    } else if (payment.status === "rejected" || payment.status === "cancelled") {
      await admin
        .from("pedido")
        .update({
          gateway_payment_id: String(payment.id),
          mp_status: payment.status,
        })
        .eq("id_pedido", pedidoId);

      if (pedido.id_assinatura) {
        await admin.from("assinatura").update({ status: "SUSPENSA" }).eq("id_assinatura", pedido.id_assinatura);
      }
    }

    return new Response(JSON.stringify({ received: true, pedidoId, mpStatus: payment.status }), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    });
  } catch (err: any) {
    return new Response(JSON.stringify({ error: err?.message || "Erro no webhook" }), {
      status: 500,
      headers: { "Content-Type": "application/json" },
    });
  }
});
