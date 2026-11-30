import React, { useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import {
  AlertCircle,
  CheckCircle2,
  Copy,
  CreditCard,
  ExternalLink,
  Lock,
  MapPin,
  Minus,
  Plus,
  QrCode,
  RefreshCw,
  ShoppingCart,
  Trash2,
} from 'lucide-react';
import { api, formatUserError } from '../services/api';
import { useCart } from '../contexts/CartContext';
import type { CepCobertura, Endereco, MercadoPagoCheckoutResponse } from '../types';

export const CarrinhoPage: React.FC = () => {
  const { items, selectedPlan, totalItems, subtotal, updateQty, removeMarmita, selectPlan, clearCart } = useCart();
  const navigate = useNavigate();

  const [step, setStep] = useState<'CARRINHO' | 'CHECKOUT' | 'PAGAMENTO_MP' | 'SUCESSO'>('CARRINHO');
  const [enderecos, setEnderecos] = useState<Endereco[]>([]);
  const [enderecoId, setEnderecoId] = useState<number | ''>('');
  const [cepCheck, setCepCheck] = useState('');
  const [cobertura, setCobertura] = useState<CepCobertura | null>(null);
  const [showNovoEndereco, setShowNovoEndereco] = useState(false);

  const [novoEnd, setNovoEnd] = useState({
    apelido: 'Casa',
    cep: '',
    logradouro: '',
    numero: '',
    complemento: '',
    bairro: '',
    cidade: 'Brasília',
    uf: 'DF',
  });

  const minDate = new Date(Date.now() + 2 * 86400000).toISOString().split('T')[0];
  const [dataEntrega, setDataEntrega] = useState(minDate);
  const [janelaHorario, setJanelaHorario] = useState('18:00 - 20:00');
  const [formaPagamento, setFormaPagamento] = useState<'PIX' | 'CARTAO_CREDITO'>('PIX');
  const [observacoes, setObservacoes] = useState('');
  const [loading, setLoading] = useState(false);
  const [checkingMp, setCheckingMp] = useState(false);
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [mpSession, setMpSession] = useState<MercadoPagoCheckoutResponse | null>(null);

  useEffect(() => {
    api
      .listarEnderecos()
      .then((list) => {
        setEnderecos(list);
        if (list.length > 0) {
          setEnderecoId(list[0].id);
          setCepCheck(list[0].cep);
          api.validarCep(list[0].cep).then(setCobertura).catch(() => {});
        } else {
          setShowNovoEndereco(true);
        }
      })
      .catch(() => {});
  }, []);

  // Auto-polling de status PIX a cada 6s enquanto está aguardando pagamento no Mercado Pago
  useEffect(() => {
    if (step !== 'PAGAMENTO_MP' || !mpSession || mpSession.needsSecret) return;
    const interval = setInterval(async () => {
      try {
        const st = await api.verificarPagamentoMercadoPago(mpSession.pedidoId);
        if (st.approved) {
          clearCart();
          setStep('SUCESSO');
        }
      } catch {}
    }, 6000);
    return () => clearInterval(interval);
  }, [step, mpSession, clearCart]);

  const handleValidarCep = async () => {
    setError(null);
    if (!cepCheck.trim()) {
      setError('Digite um CEP para verificar a disponibilidade de entrega.');
      return;
    }
    try {
      const res = await api.validarCep(cepCheck);
      setCobertura(res);
    } catch (err) {
      setError(formatUserError(err, 'Não foi possível validar o CEP informado.'));
    }
  };

  const handleCriarEndereco = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    if (!novoEnd.cep.trim() || !novoEnd.logradouro.trim() || !novoEnd.numero.trim() || !novoEnd.bairro.trim() || !novoEnd.cidade.trim() || !novoEnd.uf.trim()) {
      setError('Preencha todos os campos do endereço (CEP, rua, número, bairro, cidade e UF).');
      return;
    }
    try {
      const criado = await api.criarEndereco(novoEnd);
      setEnderecos((prev) => [...prev, criado]);
      setEnderecoId(criado.id);
      setCepCheck(criado.cep);
      const cob = await api.validarCep(criado.cep);
      setCobertura(cob);
      setShowNovoEndereco(false);
    } catch (err) {
      setError(formatUserError(err, 'Não foi possível salvar o endereço. Confira os dados e o CEP.'));
    }
  };

  const freteEstimado = selectedPlan ? 0 : Number(cobertura?.taxaEntrega ?? 0);
  const total = subtotal + freteEstimado;

  const handleIniciarPagamentoMp = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    if (!enderecoId) {
      setError('Cadastre e selecione um endereço de entrega válido antes de continuar.');
      return;
    }
    if (!dataEntrega) {
      setError('Escolha uma data para a entrega das suas marmitas.');
      return;
    }
    setLoading(true);
    try {
      const resp = await api.iniciarCheckoutMercadoPago({
        planoId: selectedPlan?.id ?? null,
        enderecoId: Number(enderecoId),
        dataEntrega,
        janelaHorario,
        formaPagamento,
        observacoes,
        itens: items.map((i) => ({ marmitaId: i.marmita.id, quantidade: i.quantidade })),
      });
      setMpSession(resp);
      setStep('PAGAMENTO_MP');
    } catch (err) {
      setError(formatUserError(err, 'Não foi possível iniciar o pagamento no Mercado Pago. Tente novamente.'));
    } finally {
      setLoading(false);
    }
  };

  const handleVerificarAgora = async () => {
    if (!mpSession) return;
    setError(null);
    setCheckingMp(true);
    try {
      const st = await api.verificarPagamentoMercadoPago(mpSession.pedidoId);
      if (st.approved) {
        clearCart();
        setStep('SUCESSO');
      } else {
        setError('Pagamento ainda pendente de compensação. Assim que concluir, clique novamente para verificar.');
      }
    } catch (err) {
      setError(formatUserError(err, 'Não foi possível consultar o status do pagamento agora.'));
    } finally {
      setCheckingMp(false);
    }
  };

  const handleSimularAprovacaoTeste = async () => {
    if (!mpSession) return;
    setError(null);
    setCheckingMp(true);
    try {
      const st = await api.simularAprovacaoSandbox(mpSession.pedidoId);
      if (st.approved) {
        clearCart();
        setStep('SUCESSO');
      }
    } catch (err) {
      setError(formatUserError(err, 'Não foi possível concluir a confirmação de teste.'));
    } finally {
      setCheckingMp(false);
    }
  };

  const handleCopiarPix = () => {
    if (!mpSession?.pixQrCode) return;
    navigator.clipboard?.writeText(mpSession.pixQrCode);
    setCopied(true);
    setTimeout(() => setCopied(false), 2500);
  };

  // === TELA DE SUCESSO (ASSINATURA ATIVA + CARDÁPIO LIBERADO) ===
  if (step === 'SUCESSO') {
    return (
      <div className="max-w-lg mx-auto py-10">
        <div className="mymita-card p-8 text-center space-y-5">
          <div className="w-16 h-16 rounded-full bg-[#E8F5E9] dark:bg-[#143628] text-[#2E7D32] dark:text-emerald-400 flex items-center justify-center mx-auto">
            <CheckCircle2 className="w-9 h-9" />
          </div>
          <h1 className="text-2xl font-extrabold">
            Pagamento confirmado! Pedido #{mpSession?.pedidoId}
          </h1>
          <p className="text-sm text-[#5F6368] dark:text-[#94A3B8]">
            Sua assinatura está <strong>ATIVA</strong>, seu pedido já foi encaminhado para a cozinha e a <strong>Mila</strong> liberou seu cardápio semanal personalizado!
          </p>
          <div className="flex flex-col sm:flex-row gap-3 pt-2">
            <button type="button" onClick={() => navigate('/plano')} className="mymita-btn-green flex-1">
              Ver Meu Plano Alimentar
            </button>
            <button type="button" onClick={() => navigate('/mais')} className="mymita-btn-secondary flex-1">
              Acompanhar entrega
            </button>
          </div>
        </div>
      </div>
    );
  }

  // === TELA DE PAGAMENTO MERCADO PAGO (PIX QR CODE ou CHECKOUT PRO) ===
  if (step === 'PAGAMENTO_MP' && mpSession) {
    return (
      <div className="max-w-xl mx-auto space-y-5">
        <div className="mymita-card p-6 sm:p-8 space-y-5 text-center">
          <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-bold bg-[#009EE3]/15 text-[#009EE3]">
            Mercado Pago • Pedido #{mpSession.pedidoId}
          </span>
          <h1 className="text-2xl font-extrabold">
            {mpSession.formaPagamento === 'PIX' ? 'Pague com PIX para ativar' : 'Concluir no Mercado Pago'}
          </h1>
          <p className="text-sm text-[#5F6368] dark:text-[#94A3B8]">
            Valor total: <strong className="text-[#202124] dark:text-white">R$ {Number(mpSession.valorTotal).toFixed(2).replace('.', ',')}</strong> • Status: <strong className="text-amber-600 dark:text-amber-400">Aguardando pagamento</strong>
          </p>

          {error && (
            <div role="alert" className="p-3.5 rounded-xl bg-red-50 dark:bg-red-950/40 text-red-700 dark:text-red-300 text-xs text-left flex items-start gap-2">
              <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
              <span>{error}</span>
            </div>
          )}

          {/* PIX REAL DO MERCADO PAGO */}
          {mpSession.pixQrCodeBase64 && (
            <div className="space-y-4">
              <div className="bg-white p-4 rounded-2xl inline-block border border-[#E8ECEF] shadow-sm">
                <img
                  src={`data:image/png;base64,${mpSession.pixQrCodeBase64}`}
                  alt="QR Code PIX oficial do Mercado Pago"
                  className="w-56 h-56 mx-auto"
                />
              </div>
              {mpSession.pixQrCode && (
                <div className="space-y-2 text-left">
                  <label htmlFor="pix-copia" className="block text-xs font-bold text-[#5F6368] dark:text-[#94A3B8]">
                    PIX Copia e Cola
                  </label>
                  <div className="flex gap-2">
                    <input
                      id="pix-copia"
                      type="text"
                      readOnly
                      value={mpSession.pixQrCode}
                      className="mymita-input text-xs font-mono flex-1"
                    />
                    <button type="button" onClick={handleCopiarPix} className="mymita-btn-secondary text-xs">
                      <Copy className="w-4 h-4" /> {copied ? 'Copiado!' : 'Copiar'}
                    </button>
                  </div>
                </div>
              )}
              <button
                type="button"
                onClick={handleVerificarAgora}
                disabled={checkingMp}
                className="mymita-btn-green w-full"
              >
                <RefreshCw className={`w-4 h-4 ${checkingMp ? 'animate-spin' : ''}`} />
                {checkingMp ? 'Verificando no Mercado Pago...' : 'Já paguei — Verificar agora'}
              </button>
            </div>
          )}

          {/* CHECKOUT PRO (CARTÃO / SALDO MP) */}
          {mpSession.initPoint && !mpSession.pixQrCodeBase64 && (
            <div className="space-y-3">
              <p className="text-xs text-[#5F6368] dark:text-[#94A3B8]">
                Você será levado ao ambiente seguro do <strong>Mercado Pago</strong> para concluir com Cartão de Crédito, Débito ou PIX.
              </p>
              <a
                href={mpSession.initPoint}
                target="_blank"
                rel="noopener noreferrer"
                className="mymita-btn-primary w-full !bg-[#009EE3] hover:!bg-[#0082BC]"
              >
                <ExternalLink className="w-4 h-4" /> Abrir pagamento no Mercado Pago
              </a>
              <button
                type="button"
                onClick={handleVerificarAgora}
                disabled={checkingMp}
                className="mymita-btn-secondary w-full"
              >
                <RefreshCw className={`w-4 h-4 ${checkingMp ? 'animate-spin' : ''}`} />
                {checkingMp ? 'Consultando Mercado Pago...' : 'Já concluí o pagamento — Verificar'}
              </button>
            </div>
          )}

          {/* AVISO CASO O TOKEN AINDA NÃO TENHA SIDO CADASTRADO NA VERCEL */}
          {(mpSession.needsSecret || mpSession.mode === 'TEST') && (
            <div className="p-4 rounded-2xl bg-amber-50 dark:bg-amber-950/40 border border-amber-300 dark:border-amber-800 text-left space-y-3">
              <p className="text-xs text-amber-900 dark:text-amber-200 leading-relaxed">
                <strong>{mpSession.needsSecret ? 'Configuração pendente:' : 'Modo Teste (TEST-):'}</strong>{' '}
                {mpSession.message || 'Você está usando uma credencial de teste do Mercado Pago.'}
              </p>
              <button
                type="button"
                onClick={handleSimularAprovacaoTeste}
                disabled={checkingMp}
                className="mymita-btn-green w-full text-xs"
              >
                <CheckCircle2 className="w-4 h-4" />
                Simular pagamento aprovado (Modo Teste)
              </button>
            </div>
          )}

          <button
            type="button"
            onClick={() => navigate('/mais')}
            className="text-xs font-semibold text-[#5F6368] dark:text-[#94A3B8] hover:underline"
          >
            Ver pedido em Meus Pedidos
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="max-w-3xl mx-auto space-y-6">
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-2xl sm:text-3xl font-extrabold">
            {step === 'CARRINHO' ? 'Meu Carrinho' : 'Checkout Mercado Pago'}
          </h1>
          <p className="text-xs text-[#5F6368] dark:text-[#94A3B8]">
            {step === 'CARRINHO'
              ? 'Revise seu plano ou marmitas antes de agendar a entrega.'
              : 'Endereço, agendamento e pagamento seguro via Mercado Pago.'}
          </p>
        </div>
        <span className="text-sm font-semibold text-[#5F6368] dark:text-[#94A3B8]">
          {totalItems} {totalItems === 1 ? 'item' : 'itens'}
        </span>
      </div>

      {error && (
        <div role="alert" className="flex items-start gap-2.5 p-4 rounded-xl bg-red-50 dark:bg-red-950/40 border border-red-200 dark:border-red-900 text-sm text-red-700 dark:text-red-300">
          <AlertCircle className="w-5 h-5 shrink-0 mt-0.5" />
          <span>{error}</span>
        </div>
      )}

      {totalItems === 0 ? (
        <div className="mymita-card p-10 text-center space-y-4">
          <ShoppingCart className="w-12 h-12 mx-auto text-[#94A3B8]" />
          <h2 className="text-lg font-bold">Seu carrinho está vazio</h2>
          <p className="text-sm text-[#5F6368] dark:text-[#94A3B8]">
            Escolha um plano semanal/mensal ou adicione marmitas avulsas do nosso catálogo fitness.
          </p>
          <div className="flex justify-center gap-3">
            <Link to="/catalogo" className="mymita-btn-primary">
              Ver Catálogo & Planos
            </Link>
            <Link to="/" className="mymita-btn-secondary">
              Ver Planos Recomendados
            </Link>
          </div>
        </div>
      ) : step === 'CARRINHO' ? (
        <>
          {selectedPlan && (
            <div className="mymita-card p-4 border-l-4 border-l-[#2E7D32] flex items-center justify-between gap-4">
              <div>
                <span className="text-[11px] font-bold uppercase text-[#2E7D32] dark:text-emerald-400">
                  Assinatura {selectedPlan.frequencia} • Frete Grátis
                </span>
                <h2 className="font-bold text-base">{selectedPlan.nomePlano}</h2>
                <p className="text-xs text-[#5F6368] dark:text-[#94A3B8]">
                  {selectedPlan.qtdMarmitas} marmitas • R$ {Number(selectedPlan.preco).toFixed(2).replace('.', ',')}
                </p>
              </div>
              <button
                type="button"
                onClick={() => selectPlan(null)}
                aria-label="Remover plano do carrinho"
                className="w-11 h-11 rounded-xl flex items-center justify-center text-[#E53935] hover:bg-[#E53935]/10"
              >
                <Trash2 className="w-5 h-5" />
              </button>
            </div>
          )}

          <div className="space-y-3">
            {items.map(({ marmita, quantidade }) => (
              <article key={marmita.id} className="mymita-card p-3.5 sm:p-4 flex items-center justify-between gap-3">
                <div className="flex items-center gap-3.5 min-w-0">
                  <img src={marmita.imagemUrl} alt={marmita.altText} className="w-16 h-16 rounded-full object-cover shrink-0 shadow-sm" />
                  <div className="min-w-0">
                    <h2 className="font-bold text-sm sm:text-base truncate">{marmita.nome}</h2>
                    <p className="text-xs text-[#5F6368] dark:text-[#94A3B8]">
                      {marmita.pesoGramas} g • {marmita.kcal} kcal
                    </p>
                    <p className="text-sm font-extrabold mt-0.5">
                      R$ {Number(marmita.precoAvulso).toFixed(2).replace('.', ',')}
                    </p>
                  </div>
                </div>

                <div className="flex items-center gap-2 shrink-0">
                  <div className="inline-flex items-center gap-2 px-2 py-1 rounded-full bg-[#F5F5F5] dark:bg-[#171D23] border border-[#E0E4E8] dark:border-[#26323D]">
                    <button type="button" onClick={() => updateQty(marmita.id, -1)} aria-label={`Diminuir ${marmita.nome}`} className="w-8 h-8 rounded-full flex items-center justify-center">
                      <Minus className="w-3.5 h-3.5" />
                    </button>
                    <span className="w-5 text-center text-sm font-bold">{quantidade}</span>
                    <button type="button" onClick={() => updateQty(marmita.id, 1)} aria-label={`Aumentar ${marmita.nome}`} className="w-8 h-8 rounded-full flex items-center justify-center">
                      <Plus className="w-3.5 h-3.5" />
                    </button>
                  </div>
                  <button type="button" onClick={() => removeMarmita(marmita.id)} aria-label={`Remover ${marmita.nome}`} className="w-10 h-10 rounded-xl flex items-center justify-center text-[#E53935] hover:bg-[#E53935]/10">
                    <Trash2 className="w-4 h-4" />
                  </button>
                </div>
              </article>
            ))}
          </div>

          <div className="mymita-card p-4 space-y-3">
            <label htmlFor="cep-check" className="flex items-center gap-2 text-sm font-bold">
              <MapPin className="w-4 h-4 text-[#E53935]" /> Calcular frete e área de entrega
            </label>
            <div className="flex gap-2">
              <input id="cep-check" type="text" value={cepCheck} onChange={(e) => setCepCheck(e.target.value)} placeholder="Ex: 72445-020" className="mymita-input flex-1" />
              <button type="button" onClick={handleValidarCep} className="mymita-btn-secondary">Validar CEP</button>
            </div>
            {cobertura && (
              <p className={`text-xs font-semibold ${cobertura.atendido ? 'text-[#2E7D32] dark:text-emerald-400' : 'text-[#E53935]'}`}>
                {cobertura.mensagem}
              </p>
            )}
          </div>

          <div className="mymita-card p-5 space-y-3">
            <h2 className="font-bold text-base">Resumo da compra</h2>
            <div className="space-y-2 text-sm">
              <div className="flex justify-between text-[#5F6368] dark:text-[#94A3B8]">
                <span>Subtotal</span>
                <span>R$ {subtotal.toFixed(2).replace('.', ',')}</span>
              </div>
              <div className="flex justify-between text-[#5F6368] dark:text-[#94A3B8]">
                <span>Frete (estimado)</span>
                <span>R$ {freteEstimado.toFixed(2).replace('.', ',')}</span>
              </div>
              <div className="pt-3 border-t border-[#E8ECEF] dark:border-[#26323D] flex justify-between text-base font-extrabold">
                <span>Total</span>
                <span>R$ {total.toFixed(2).replace('.', ',')}</span>
              </div>
            </div>
            <button type="button" onClick={() => setStep('CHECKOUT')} className="mymita-btn-primary w-full mt-2">
              <Lock className="w-4 h-4" />
              Finalizar compra
            </button>
          </div>
        </>
      ) : (
        <form onSubmit={handleIniciarPagamentoMp} className="space-y-5">
          <div className="mymita-card p-5 space-y-4">
            <div className="flex items-center justify-between">
              <h2 className="font-bold text-base">1. Endereço de entrega</h2>
              <button type="button" onClick={() => setShowNovoEndereco((s) => !s)} className="text-xs font-bold text-[#E53935] hover:underline">
                {showNovoEndereco ? 'Fechar formulário' : '+ Novo endereço'}
              </button>
            </div>

            <div className="space-y-2">
              {enderecos.map((end) => (
                <label key={end.id} className={`flex items-center gap-3 p-3.5 rounded-xl border cursor-pointer ${enderecoId === end.id ? 'border-[#E53935] bg-[#E53935]/5' : 'border-[#E8ECEF] dark:border-[#26323D]'}`}>
                  <input type="radio" name="endereco" checked={enderecoId === end.id} onChange={() => setEnderecoId(end.id)} className="accent-[#E53935]" />
                  <div className="text-sm">
                    <p className="font-bold">{end.apelido || 'Endereço'} — CEP {end.cep}</p>
                    <p className="text-xs text-[#5F6368] dark:text-[#94A3B8]">
                      {end.logradouro}, {end.numero} — {end.bairro}, {end.cidade}/{end.uf}
                    </p>
                  </div>
                </label>
              ))}
            </div>

            {showNovoEndereco && (
              <div className="p-4 rounded-xl bg-[#F8F9FA] dark:bg-[#171D23] space-y-3 border border-[#E8ECEF] dark:border-[#26323D]">
                <p className="text-xs text-[#5F6368] dark:text-[#94A3B8]">
                  CEPs atendidos: DF (`70000-000` a `73699-999`), SP, RJ e GO.
                </p>
                <div className="grid sm:grid-cols-3 gap-3">
                  <input type="text" placeholder="CEP (ex: 72445020)" value={novoEnd.cep} onChange={(e) => setNovoEnd({ ...novoEnd, cep: e.target.value })} className="mymita-input" />
                  <input type="text" placeholder="Logradouro / Rua" value={novoEnd.logradouro} onChange={(e) => setNovoEnd({ ...novoEnd, logradouro: e.target.value })} className="mymita-input sm:col-span-2" />
                </div>
                <div className="grid sm:grid-cols-4 gap-3">
                  <input type="text" placeholder="Número" value={novoEnd.numero} onChange={(e) => setNovoEnd({ ...novoEnd, numero: e.target.value })} className="mymita-input" />
                  <input type="text" placeholder="Bairro" value={novoEnd.bairro} onChange={(e) => setNovoEnd({ ...novoEnd, bairro: e.target.value })} className="mymita-input" />
                  <input type="text" placeholder="Cidade" value={novoEnd.cidade} onChange={(e) => setNovoEnd({ ...novoEnd, cidade: e.target.value })} className="mymita-input" />
                  <input type="text" maxLength={2} placeholder="UF" value={novoEnd.uf} onChange={(e) => setNovoEnd({ ...novoEnd, uf: e.target.value })} className="mymita-input" />
                </div>
                <button type="button" onClick={handleCriarEndereco} className="mymita-btn-green text-sm">
                  Salvar endereço
                </button>
              </div>
            )}
          </div>

          <div className="mymita-card p-5 space-y-4">
            <h2 className="font-bold text-base">2. Agendamento da entrega</h2>
            <div className="grid sm:grid-cols-2 gap-4">
              <div>
                <label htmlFor="chk-data" className="block text-sm font-semibold mb-1">Data de entrega</label>
                <input id="chk-data" type="date" min={minDate} value={dataEntrega} onChange={(e) => setDataEntrega(e.target.value)} className="mymita-input" required />
              </div>
              <div>
                <label htmlFor="chk-janela" className="block text-sm font-semibold mb-1">Janela de horário</label>
                <select id="chk-janela" value={janelaHorario} onChange={(e) => setJanelaHorario(e.target.value)} className="mymita-input">
                  <option value="09:00 - 12:00">Manhã (09:00 - 12:00)</option>
                  <option value="14:00 - 17:00">Tarde (14:00 - 17:00)</option>
                  <option value="18:00 - 20:00">Noite (18:00 - 20:00)</option>
                </select>
              </div>
            </div>
            <div>
              <label htmlFor="chk-obs" className="block text-sm font-semibold mb-1">Observações (opcional)</label>
              <input id="chk-obs" type="text" value={observacoes} onChange={(e) => setObservacoes(e.target.value)} placeholder="Ex: Deixar na portaria" className="mymita-input" />
            </div>
          </div>

          <div className="mymita-card p-5 space-y-4">
            <h2 className="font-bold text-base">3. Forma de pagamento — Mercado Pago</h2>
            <div className="grid sm:grid-cols-2 gap-3">
              <button
                type="button"
                onClick={() => setFormaPagamento('PIX')}
                aria-pressed={formaPagamento === 'PIX'}
                className={`min-h-[56px] p-3 rounded-xl border flex items-center justify-center gap-2 text-sm font-semibold transition ${
                  formaPagamento === 'PIX'
                    ? 'border-[#2E7D32] bg-[#2E7D32]/10 text-[#2E7D32] dark:text-emerald-300'
                    : 'border-[#DCE1E7] dark:border-[#26323D]'
                }`}
              >
                <QrCode className="w-5 h-5" /> PIX Instantâneo (QR Code)
              </button>
              <button
                type="button"
                onClick={() => setFormaPagamento('CARTAO_CREDITO')}
                aria-pressed={formaPagamento === 'CARTAO_CREDITO'}
                className={`min-h-[56px] p-3 rounded-xl border flex items-center justify-center gap-2 text-sm font-semibold transition ${
                  formaPagamento === 'CARTAO_CREDITO'
                    ? 'border-[#009EE3] bg-[#009EE3]/10 text-[#009EE3]'
                    : 'border-[#DCE1E7] dark:border-[#26323D]'
                }`}
              >
                <CreditCard className="w-5 h-5" /> Cartão (Checkout Pro MP)
              </button>
            </div>
            <p className="text-xs text-[#5F6368] dark:text-[#94A3B8]">
              Pagamento processado com segurança pelo <strong>Mercado Pago</strong>. Seus dados de cartão nunca são armazenados no MYMita.
            </p>
          </div>

          <div className="flex gap-3">
            <button type="button" onClick={() => setStep('CARRINHO')} className="mymita-btn-secondary">Voltar</button>
            <button type="submit" disabled={loading} className="mymita-btn-primary flex-1">
              <Lock className="w-4 h-4" />
              {loading ? 'Conectando ao Mercado Pago...' : `Pagar R$ ${total.toFixed(2).replace('.', ',')} com Mercado Pago`}
            </button>
          </div>
        </form>
      )}
    </div>
  );
};
