import { createClient } from '@supabase/supabase-js';

const DEFAULT_SUPABASE_URL = 'https://bppbyymrgzlrdzsqltma.supabase.co';

function normalizeMpToken(raw?: string): string {
  return (raw || '')
    .trim()
    .replace(/^['"]+|['"]+$/g, '')
    .replace(/^MERCADOPAGO_ACCESS_TOKEN\s*=\s*/i, '')
    .replace(/^Bearer\s+/i, '')
    .replace(/\s+/g, '');
}

export default async function handler(req: any, res: any) {
  if (req.method === 'OPTIONS') return res.status(200).end();

  try {
    const body = typeof req.body === 'string' ? JSON.parse(req.body || '{}') : req.body || {};
    const topic = req.query?.type || req.query?.topic || body?.type || body?.topic;
    const paymentId = req.query?.['data.id'] || req.query?.id || body?.data?.id || body?.id;

    if (!paymentId || (topic && !String(topic).includes('payment'))) {
      return res.status(200).json({ received: true, ignored: true });
    }

    const mpToken = normalizeMpToken(process.env.MERCADOPAGO_ACCESS_TOKEN);
    const serviceRole = (process.env.SUPABASE_SERVICE_ROLE_KEY || '').trim();
    const supabaseUrl = (process.env.VITE_SUPABASE_URL || process.env.SUPABASE_URL || DEFAULT_SUPABASE_URL).trim();

    if (!mpToken || !serviceRole) {
      return res.status(200).json({
        received: true,
        skipped: 'Configure MERCADOPAGO_ACCESS_TOKEN e SUPABASE_SERVICE_ROLE_KEY na Vercel para baixa assíncrona via webhook.',
      });
    }

    // Valida autenticidade do pagamento direto na API do Mercado Pago
    const mpResp = await fetch(`https://api.mercadopago.com/v1/payments/${encodeURIComponent(String(paymentId))}`, {
      headers: { Authorization: `Bearer ${mpToken}` },
    });

    if (!mpResp.ok) {
      return res.status(200).json({ received: true, verified: false });
    }

    const payment = await mpResp.json();
    const pedidoId = Number(payment.external_reference);
    if (!pedidoId) return res.status(200).json({ received: true, noExternalRef: true });

    const admin = createClient(supabaseUrl, serviceRole, { auth: { persistSession: false } });
    const { data: pedido } = await admin
      .from('pedido')
      .select('id_pedido, id_assinatura')
      .eq('id_pedido', pedidoId)
      .maybeSingle();

    if (!pedido) return res.status(200).json({ received: true, notFound: true });

    if (payment.status === 'approved') {
      await admin
        .from('pedido')
        .update({ status_entrega: 'CONFIRMADO', gateway_payment_id: String(payment.id), mp_status: 'approved' })
        .eq('id_pedido', pedidoId);

      if (pedido.id_assinatura) {
        await admin.from('assinatura').update({ status: 'ATIVA' }).eq('id_assinatura', pedido.id_assinatura);
      }
    } else if (payment.status === 'rejected' || payment.status === 'cancelled') {
      await admin
        .from('pedido')
        .update({ gateway_payment_id: String(payment.id), mp_status: payment.status })
        .eq('id_pedido', pedidoId);

      if (pedido.id_assinatura) {
        await admin.from('assinatura').update({ status: 'SUSPENSA' }).eq('id_assinatura', pedido.id_assinatura);
      }
    }

    return res.status(200).json({ received: true, pedidoId, mpStatus: payment.status });
  } catch (err: any) {
    return res.status(500).json({ error: err?.message || 'Erro no webhook Mercado Pago' });
  }
}
